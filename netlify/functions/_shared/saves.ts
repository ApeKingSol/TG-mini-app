import { randomUUID } from 'node:crypto';
import { getStore } from '../../../server/mock-blobs';
import {
  ECONOMY,
  UPGRADE_BLUEPRINTS,
  getBoostedScrapEarned,
  getEffectiveMaxOfflineSeconds,
  getPartBuyCost,
} from '../../../src/game/config/economy';
import { getCarTier, getUpgradeRequirement } from '../../../src/game/config/carTiers';
import {
  CLIENT_KEYS,
  SERVER_OWNED_KEYS,
  VALIDATED_KEYS,
  type ServerPlayerPayload,
  type ValidatedKey,
} from '../../../src/game/config/syncFields';
import type { VerifiedTelegramUser } from './verifyInitData';

/** A save as stored in the `game-saves` Blobs store: the client's PlayerState fields plus a few
 * server-only ones (`_srv`, `activeSmugglersRun`, `activeHostedRace`) that are stripped before
 * anything is sent back to a client. */
export type SaveRecord = Record<string, any> & { _srv?: ServerLedger };

/** Server-only bookkeeping that makes client-proposed numbers checkable.
 * - rev: bumped on every write through updateSave; the client ignores server fields from a
 *   response older than the newest one it has applied.
 * - savedAt: server clock time of the last accepted write. Scrap income is measured from here,
 *   never from the client's own clock.
 * - totalInstalls / qiInstalls / neuroInstalls: lifetime perk installs, which bound
 *   scrapPerSecond and critChance.
 * - partBudget: Lv.1-part equivalents bought (and paid for) but not yet consumed by an install.
 *   An install needs a Lv.4 part, at least 4 Lv.1 parts even with lucky merge crits.
 * - spsFloor: scrapPerSecond trusted once, when a save from before this ledger existed was first
 *   seen, so no existing player gets clamped below what they already had.
 * - corrected / correctedRev: validated fields the last merge had to clamp. */
export interface ServerLedger {
  rev: number;
  savedAt: number;
  totalInstalls: number;
  qiInstalls: number;
  neuroInstalls: number;
  partBudget: number;
  spsFloor: number;
  corrected: ValidatedKey[];
  correctedRev: number;
}

const SERVER_ONLY_KEYS = ['_srv', 'activeSmugglersRun', 'activeHostedRace'] as const;

const MAX_WRITE_RETRIES = 6;
/** Taps per second a fast human (or a modest auto-clicker) can sustain. */
const MAX_TAPS_PER_SECOND = 15;
/** Taps only happen with the app open, and an open app pushes every ~10s, so a long gap between
 * saves is mostly closed-app time. Tap allowance is capped at this many seconds per save. */
const TAP_WINDOW_SECONDS = 120;
/** Head room for clock drift between the client's ticks and the server's clock. */
const PASSIVE_INCOME_SLACK = 1.1;
const FLAT_SCRAP_SLACK = 1000;
/** A brand-new player's first push arrives a few seconds to minutes after launch. */
const FIRST_SAVE_GRACE_MS = 10 * 60 * 1000;
/** Lv.1 parts needed for one Lv.4 part when every merge crits (+2 levels): 2 → Lv.3, 2× → Lv.4. */
const MIN_PARTS_PER_INSTALL = 4;
/** One sync can't claim more purchases than this; keeps the cost loops bounded. */
const MAX_PURCHASES_PER_SYNC = 5000;
const PERKS = ['Neuro-Optimizer', 'Quantum Injector', 'Syndicate Transponder'] as const;

export function getSavesStore() {
  return getStore({ name: 'game-saves', consistency: 'strong' });
}

const num = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** Server-side twin of GameStore's createInitialPlayerState, limited to the fields the server
 * owns or validates; the client-owned rest (inventory, ...) comes from the first push. */
export function createFreshRecord(): SaveRecord {
  return {
    scrap: ECONOMY.STARTING_SCRAP,
    neon: ECONOMY.STARTING_NEON,
    car: { id: 'starter-rustbucket', name: getCarTier(1).name },
    carTier: 1,
    partsPurchased: 0,
    energy: ECONOMY.STARTING_MAX_ENERGY,
    maxEnergy: ECONOMY.STARTING_MAX_ENERGY,
    installedUpgrades: [],
    upgrades: buildUpgrades({}),
    neonHistory: [],
    hasReceivedAdminScrapGrant: false,
    scrapPerClick: ECONOMY.STARTING_SCRAP_PER_CLICK,
    scrapPerSecond: ECONOMY.STARTING_SCRAP_PER_SECOND,
    critChance: ECONOMY.STARTING_CRIT_CHANCE,
    critMultiplier: ECONOMY.STARTING_CRIT_MULTIPLIER,
    dailyRewardStreak: 0,
    lastDailyRewardClaim: null,
    boostEndsAt: null,
    megaBoostEndsAt: null,
    lastNeonSyphonTime: null,
    racesWon: 0,
    claimedQuests: [],
    lastClaimedBossId: null,
    unclaimedNeon: 0,
    unclaimedScrap: 0,
    validReferralsCount: 0,
    totalReferralsCount: 0,
    hasJoinedChannel: false,
    lastSaved: 0,
  };
}

function ownedCounts(record: SaveRecord): Record<string, number> {
  const counts: Record<string, number> = {};
  const upgrades = Array.isArray(record.upgrades) ? record.upgrades : [];
  for (const blueprint of UPGRADE_BLUEPRINTS) {
    const found = upgrades.find((u: { id?: unknown }) => u?.id === blueprint.id);
    const owned = num(found?.owned, 0);
    counts[blueprint.id] = Math.max(0, Math.floor(owned));
  }
  return counts;
}

/** The upgrades list rebuilt from owned counts, priced the way GameStore's reconcileUpgrades
 * prices it on every load. */
function buildUpgrades(owned: Record<string, number>) {
  return UPGRADE_BLUEPRINTS.map((blueprint) => {
    const count = owned[blueprint.id] ?? 0;
    return {
      id: blueprint.id,
      name: blueprint.name,
      effect: blueprint.effect,
      boost: blueprint.boost,
      owned: count,
      cost: Math.round(blueprint.baseCost * ECONOMY.UPGRADE_COST_MULTIPLIER ** count),
    };
  });
}

function sanitizeInstalls(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((perk): perk is string => (PERKS as readonly string[]).includes(perk));
}

function partEquivalents(part: unknown): number {
  const level = num((part as { level?: unknown } | null)?.level, 0);
  if (level < 1) return 0;
  return 2 ** (Math.min(level, ECONOMY.MAX_PART_LEVEL) - 1);
}

function isValidInventory(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== ECONOMY.INVENTORY_SIZE) return false;
  return value.every(
    (slot) =>
      slot === null ||
      (typeof slot === 'object' &&
        typeof slot.id === 'string' &&
        Number.isInteger(slot.level) &&
        slot.level >= 1 &&
        slot.level <= ECONOMY.MAX_PART_LEVEL),
  );
}

/** Returns the record's ledger, creating one for a save written before the ledger existed. Such
 * a save is trusted once as-is (it's what the player has today), with generous estimates so an
 * honest player is never clamped. */
export function ensureLedger(record: SaveRecord, now: number): ServerLedger {
  const existing = record._srv;
  if (existing && typeof existing.rev === 'number' && typeof existing.savedAt === 'number') {
    return existing;
  }
  const carTier = Math.max(1, Math.floor(num(record.carTier, 1)));
  let totalInstalls = sanitizeInstalls(record.installedUpgrades).length;
  for (let tier = 1; tier < carTier; tier++) totalInstalls += getUpgradeRequirement(tier);
  const inventory = Array.isArray(record.inventory) ? record.inventory : [];
  const partBudget =
    inventory.reduce((sum: number, part: unknown) => sum + partEquivalents(part), 0) +
    partEquivalents(record.pendingCalibrationPart);
  const ledger: ServerLedger = {
    rev: 0,
    savedAt: Math.min(now, num(record.lastSaved, now)),
    totalInstalls,
    qiInstalls: totalInstalls,
    neuroInstalls: totalInstalls,
    partBudget,
    spsFloor: num(record.scrapPerSecond, ECONOMY.STARTING_SCRAP_PER_SECOND),
    corrected: [],
    correctedRev: 0,
  };
  record._srv = ledger;
  return ledger;
}

function freshLedger(now: number): ServerLedger {
  return {
    rev: 0,
    savedAt: now - FIRST_SAVE_GRACE_MS,
    totalInstalls: 0,
    qiInstalls: 0,
    neuroInstalls: 0,
    partBudget: ECONOMY.STARTING_PARTS_COUNT,
    spsFloor: 0,
    corrected: [],
    correctedRev: 0,
  };
}

interface StatCeilings {
  scrapPerSecond: number;
  scrapPerClick: number;
  maxEnergy: number;
  critChance: number;
}

/** Upper bounds for the stats a client reports. scrapPerSecond: every flat bonus (base,
 * Auto-Scrapper, Quantum Injector) as if it were bought before every multiplier (calibration
 * +3% each, trade-in +15% each), which can only overestimate the real value. */
function computeCeilings(record: SaveRecord, owned: Record<string, number>, ledger: ServerLedger): StatCeilings {
  const boostBy = (effect: string) =>
    UPGRADE_BLUEPRINTS.filter((b) => b.effect === effect).reduce(
      (sum, b) => sum + b.boost * (owned[b.id] ?? 0),
      0,
    );
  const carTier = Math.max(1, Math.floor(num(record.carTier, 1)));
  const flatSps =
    ECONOMY.STARTING_SCRAP_PER_SECOND +
    boostBy('scrapPerSecond') +
    ECONOMY.QUANTUM_INJECTOR_SCRAP_PER_SECOND * ledger.qiInstalls;
  const sps =
    flatSps *
    (1 + ECONOMY.CALIBRATION_SCRAP_PER_SECOND_GROWTH) ** ledger.totalInstalls *
    (1 + ECONOMY.TRADE_IN_SCRAP_PER_SECOND_GROWTH) ** (carTier - 1);
  return {
    scrapPerSecond: Math.max(ledger.spsFloor, sps) * (1 + 1e-9) + 1e-6,
    scrapPerClick: ECONOMY.STARTING_SCRAP_PER_CLICK + boostBy('scrapPerClick'),
    maxEnergy: ECONOMY.STARTING_MAX_ENERGY + boostBy('maxEnergy'),
    critChance: Math.min(1, ECONOMY.STARTING_CRIT_CHANCE + ECONOMY.NEURO_OPTIMIZER_CRIT_CHANCE_BOOST * ledger.neuroInstalls) + 1e-9,
  };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Merges a client push into the stored save: server-owned fields stay as stored, client-owned
 * fields are copied, validated fields are checked against the ledger (see VALIDATED_KEYS in
 * src/game/config/syncFields.ts). `stored` null means a brand-new player. Never mutates its
 * inputs. */
export function mergeClientState(
  stored: SaveRecord | null,
  client: Record<string, any>,
  now: number,
  user: VerifiedTelegramUser,
): SaveRecord {
  const base: SaveRecord = stored ? { ...stored } : createFreshRecord();
  const ledgerIn = stored ? ensureLedger({ ...stored }, now) : freshLedger(now);
  const ledger: ServerLedger = { ...ledgerIn };
  const out: SaveRecord = { ...base };
  const corrected = new Set<ValidatedKey>();

  for (const key of CLIENT_KEYS) {
    if (key in client) out[key] = client[key];
  }
  if (!isValidInventory(out.inventory)) out.inventory = base.inventory ?? null;
  out.syndicateId = client.syndicateId ?? client.syndicate_id ?? base.syndicateId ?? null;
  out.telegramFirstName = user.firstName;

  const carTier = Math.max(1, Math.floor(num(base.carTier, 1)));

  // --- Purchases, each paid for in Scrap ---
  const ownedBefore = ownedCounts(base);
  const ownedClient = ownedCounts({ upgrades: client.upgrades ?? base.upgrades });
  const ownedAfter: Record<string, number> = {};
  let spend = 0;
  for (const blueprint of UPGRADE_BLUEPRINTS) {
    const before = ownedBefore[blueprint.id];
    // Owning fewer than before only lowers the stat ceiling, so a decrease is accepted as-is.
    const after = Math.min(ownedClient[blueprint.id], before + MAX_PURCHASES_PER_SYNC);
    for (let k = before; k < after; k++) {
      // 0.99: the client rounds the cost each purchase, this prices it in one step.
      spend += Math.round(blueprint.baseCost * ECONOMY.UPGRADE_COST_MULTIPLIER ** k) * 0.99;
    }
    ownedAfter[blueprint.id] = after;
  }

  const partsBefore = Math.max(0, Math.floor(num(base.partsPurchased, 0)));
  const partsClient = Math.floor(num(client.partsPurchased, partsBefore));
  // partsPurchased drives the next part's price, so it can never go down within a car.
  const partsAfter = Math.min(Math.max(partsBefore, partsClient), partsBefore + MAX_PURCHASES_PER_SYNC);
  for (let i = partsBefore; i < partsAfter; i++) spend += getPartBuyCost(carTier, i);
  const partsBought = partsAfter - partsBefore;

  const installsBefore = sanitizeInstalls(base.installedUpgrades);
  const installsClient = sanitizeInstalls(client.installedUpgrades ?? base.installedUpgrades);
  const room = Math.max(0, getUpgradeRequirement(carTier) - installsBefore.length);
  const affordableInstalls = Math.floor((ledger.partBudget + partsBought) / MIN_PARTS_PER_INSTALL);
  let added = installsClient.slice(installsBefore.length, installsBefore.length + Math.min(room, affordableInstalls));

  // --- Scrap available since the last accepted save ---
  const elapsedMs = Math.max(0, now - ledger.savedAt);
  const maxOfflineMs =
    getEffectiveMaxOfflineSeconds(base.megaBoostEndsAt ?? null, ledger.savedAt) * 1000;
  const incomeWindowMs = Math.min(elapsedMs, maxOfflineMs);

  const applyPurchases = (ownedNow: Record<string, number>, installs: string[]) => {
    const nextLedger: ServerLedger = {
      ...ledger,
      totalInstalls: ledger.totalInstalls + installs.length,
      qiInstalls: ledger.qiInstalls + installs.filter((p) => p === 'Quantum Injector').length,
      neuroInstalls: ledger.neuroInstalls + installs.filter((p) => p === 'Neuro-Optimizer').length,
    };
    return { nextLedger, ceilings: computeCeilings(base, ownedNow, nextLedger) };
  };

  let { nextLedger, ceilings } = applyPurchases(ownedAfter, added);
  const storedSps = num(base.scrapPerSecond, ECONOMY.STARTING_SCRAP_PER_SECOND);
  const proposedSps = Math.min(num(client.scrapPerSecond, storedSps), ceilings.scrapPerSecond);
  const incomeSps = Math.max(storedSps, proposedSps);
  const passive = getBoostedScrapEarned(incomeSps, now - incomeWindowMs, now, base.boostEndsAt ?? null);
  const tapSeconds = Math.min(elapsedMs / 1000, TAP_WINDOW_SECONDS);
  const taps =
    tapSeconds * MAX_TAPS_PER_SECOND * ceilings.scrapPerClick * ECONOMY.STARTING_CRIT_MULTIPLIER;
  const storedScrap = Math.max(0, num(base.scrap, 0));
  const available = storedScrap + passive * PASSIVE_INCOME_SLACK + taps + FLAT_SCRAP_SLACK;

  let finalOwned = ownedAfter;
  let finalParts = partsAfter;
  if (spend > available) {
    // Claimed purchases the player couldn't have paid for — none of them count.
    finalOwned = ownedBefore;
    finalParts = partsBefore;
    added = [];
    spend = 0;
    ({ nextLedger, ceilings } = applyPurchases(finalOwned, added));
  }

  nextLedger.partBudget = Math.max(
    0,
    ledger.partBudget + (finalParts - partsBefore) - added.length * MIN_PARTS_PER_INSTALL,
  );

  out.upgrades = buildUpgrades(finalOwned);
  if (!sameJson(ownedCounts({ upgrades: client.upgrades }), finalOwned) && client.upgrades !== undefined) {
    corrected.add('upgrades');
  }
  out.partsPurchased = finalParts;
  if (partsClient !== finalParts) corrected.add('partsPurchased');
  out.installedUpgrades = [...installsBefore, ...added];
  if (!sameJson(installsClient, out.installedUpgrades)) corrected.add('installedUpgrades');

  const clampStat = (key: 'scrapPerSecond' | 'scrapPerClick' | 'maxEnergy' | 'critChance') => {
    const proposed = Math.max(0, num(client[key], num(base[key], 0)));
    const ceiling = ceilings[key];
    if (proposed > ceiling) {
      corrected.add(key);
      out[key] = Math.max(0, Math.min(num(base[key], 0), ceiling));
    } else {
      out[key] = proposed;
    }
  };
  clampStat('scrapPerSecond');
  clampStat('scrapPerClick');
  clampStat('maxEnergy');
  clampStat('critChance');
  out.critMultiplier = ECONOMY.STARTING_CRIT_MULTIPLIER;
  if (num(client.critMultiplier, ECONOMY.STARTING_CRIT_MULTIPLIER) !== ECONOMY.STARTING_CRIT_MULTIPLIER) {
    corrected.add('critMultiplier');
  }
  const proposedEnergy = num(client.energy, num(base.energy, 0));
  out.energy = Math.max(0, Math.min(proposedEnergy, out.maxEnergy));
  if (out.energy !== proposedEnergy) corrected.add('energy');

  const scrapCap = Math.max(0, available - spend);
  const proposedScrap = Math.max(0, num(client.scrap, storedScrap));
  if (proposedScrap > scrapCap) {
    out.scrap = scrapCap;
    corrected.add('scrap');
    console.warn(
      `[saves] scrap clamped for ${user.id}: proposed ${Math.round(proposedScrap)}, cap ${Math.round(scrapCap)}`,
    );
  } else {
    out.scrap = proposedScrap;
  }

  nextLedger.savedAt = now;
  nextLedger.corrected = [...corrected];
  if (corrected.size > 0) nextLedger.correctedRev = ledger.rev + 1;
  out._srv = nextLedger;
  return out;
}

/** Whether a pushed state is newer than what's stored (last-write-wins across devices). */
export function isNewerClientState(stored: SaveRecord | null, client: unknown): client is Record<string, any> {
  if (!client || typeof client !== 'object') return false;
  const lastSaved = (client as { lastSaved?: unknown }).lastSaved;
  if (typeof lastSaved !== 'number') return false;
  if (!stored) return true;
  return !(typeof stored.lastSaved === 'number' && stored.lastSaved >= lastSaved);
}

/** For action endpoints: folds the client's current state in first (so Scrap earned and parts
 * bought since the last sync count), then hands back the record the action should apply to. */
export function withClientState(
  current: SaveRecord | null,
  clientState: unknown,
  now: number,
  user: VerifiedTelegramUser,
): SaveRecord | null {
  if (isNewerClientState(current, clientState)) {
    return mergeClientState(current, clientState, now, user);
  }
  return current;
}

/** Credits (positive) or debits (negative) $NEON and logs it to neonHistory. */
export function applyNeon(record: SaveRecord, amount: number, label: string, now: number): void {
  record.neon = num(record.neon, 0) + amount;
  const history = Array.isArray(record.neonHistory) ? record.neonHistory : [];
  record.neonHistory = [{ id: randomUUID(), label, amount, timestamp: now }, ...history].slice(
    0,
    ECONOMY.NEON_HISTORY_MAX_ENTRIES,
  );
}

export function toPlayerPayload(record: SaveRecord): ServerPlayerPayload {
  const ledger = record._srv;
  const state: Record<string, unknown> = { ...record };
  for (const key of SERVER_ONLY_KEYS) delete state[key];
  return {
    state: state as unknown as ServerPlayerPayload['state'],
    rev: ledger?.rev ?? 0,
    corrected: ledger?.corrected ?? [],
    correctedRev: ledger?.correctedRev ?? 0,
  };
}

export type Mutation<T> =
  | { record: SaveRecord; result: T }
  | { error: string; status: number; extra?: Record<string, unknown> };

export type UpdateOutcome<T> =
  | { ok: true; record: SaveRecord; result: T }
  | { ok: false; error: string; status: number; record: SaveRecord | null; extra?: Record<string, unknown> };

/** The one way to write a save: read with etag, let `mutate` build the next record, write only if
 * nobody else wrote in between (retrying otherwise), and bump the revision. Every endpoint that
 * changes a save goes through here, so a sync push and a server grant landing at the same moment
 * can't overwrite each other. `mutate` gets a fresh copy each attempt and must be synchronous and
 * free of side effects. */
export async function updateSave<T>(
  userId: string,
  mutate: (current: SaveRecord | null, now: number) => Mutation<T>,
): Promise<UpdateOutcome<T>> {
  const saves = getSavesStore();
  let lastSeen: SaveRecord | null = null;
  for (let attempt = 0; attempt < MAX_WRITE_RETRIES; attempt++) {
    const existing = await saves.getWithMetadata(userId, { type: 'json' });
    const now = Date.now();
    const current: SaveRecord | null = existing
      ? structuredClone(existing.data as SaveRecord)
      : null;
    if (current) ensureLedger(current, now);
    lastSeen = current;

    const mutation = mutate(current ? structuredClone(current) : null, now);
    if ('error' in mutation) {
      return { ok: false, error: mutation.error, status: mutation.status, record: current, extra: mutation.extra };
    }
    const record = mutation.record;
    const ledger = record._srv ?? (current ? current._srv! : freshLedger(now));
    record._srv = { ...ledger, rev: (current?._srv?.rev ?? 0) + 1 };

    const write = existing
      ? await saves.setJSON(userId, record, { onlyIfMatch: existing.etag })
      : await saves.setJSON(userId, record, { onlyIfNew: true });
    if (write.modified) return { ok: true, record, result: mutation.result };
    await new Promise((resolve) => setTimeout(resolve, 50 + Math.random() * 150));
  }
  return { ok: false, error: 'Save is busy — please try again.', status: 409, record: lastSeen };
}

/** Reads a save without writing (GET endpoints). */
export async function readSave(userId: string): Promise<SaveRecord | null> {
  const record = (await getSavesStore().get(userId, { type: 'json' })) as SaveRecord | null;
  if (record) ensureLedger(record, Date.now());
  return record;
}

export const NO_CACHE_HEADERS = {
  'content-type': 'application/json',
  'cache-control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  pragma: 'no-cache',
  expires: '0',
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: NO_CACHE_HEADERS });
}

/** Keys the client must never be able to write — exported for tests/diagnostics. */
export const NEVER_FROM_CLIENT = [...SERVER_OWNED_KEYS, ...SERVER_ONLY_KEYS];
export { VALIDATED_KEYS };
