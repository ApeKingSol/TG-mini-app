import { create } from 'zustand';
import { createJSONStorage } from 'zustand/middleware';
import { persist } from 'zustand/middleware';
import {
  ECONOMY,
  UPGRADE_BLUEPRINTS,
  getPartBuyCost,
  type DailyRewardTier,
  getBoostedScrapEarned,
  REFERRAL,
  getEffectiveMaxOfflineSeconds,
} from '../config/economy';
import { getPartTier, rollPartPerk, type PartPerk } from '../config/parts';
import { getCarTier } from '../config/carTiers';
import type { CarState, Part, PlayerState, Upgrade } from '../types';
import {
  trackWalletConnected,
  trackCarUpgraded,
  trackRacePlayed,
} from '../../utils/analytics';
import { notifyReferralMilestone } from '../mock/referralsApi';
import {
  ADMIN_TELEGRAM_ID,
  SERVER_OWNED_KEYS,
  type ServerPlayerPayload,
} from '../config/syncFields';
import { callEconomy, registerPlayerHandler } from '../api/serverApi';

const LEGACY_STORAGE_KEY = 'cyber_garage_state_v2';

/** Reads the Telegram user id directly from `window`, defensively — this runs at module
 * load time, before React (and the `useTelegram` hook) ever mounts. Exported so other
 * modules needing the same per-account identity (e.g. src/game/mock/syndicateApi.ts) derive
 * it the same way this save file does, rather than re-implementing their own reader that could
 * drift out of sync with it. */
export function getTelegramUser() {
  try {
    const user = (
      window as unknown as {
        Telegram?: { WebApp?: { initDataUnsafe?: { user?: { id?: number; first_name?: string; username?: string } } } };
      }
    ).Telegram?.WebApp?.initDataUnsafe?.user;
    return user || null;
  } catch {
    return null;
  }
}

export function getTelegramUserId(): string | null {
  try {
    const id = (
      window as unknown as {
        Telegram?: { WebApp?: { initDataUnsafe?: { user?: { id?: number } } } };
      }
    ).Telegram?.WebApp?.initDataUnsafe?.user?.id;
    return typeof id === 'number' ? String(id) : null;
  } catch {
    return null;
  }
}

/** Falls back to a shared 'guest' slot outside Telegram (local dev in a plain browser tab). */
function getStorageKey(): string {
  const telegramUserId = getTelegramUserId();
  return telegramUserId ? `${LEGACY_STORAGE_KEY}-${telegramUserId}` : `${LEGACY_STORAGE_KEY}-guest`;
}

/** One-time copy from the old shared-across-everyone save key, so switching to
 * per-account saves doesn't wipe progress that already exists on this device. */
function migrateLegacySave(storageKey: string) {
  try {
    if (localStorage.getItem(storageKey)) return;
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacy) localStorage.setItem(storageKey, legacy);
  } catch {
    // localStorage can throw in privacy modes / disabled storage — safe to skip.
  }
}

const STORAGE_KEY = getStorageKey();
migrateLegacySave(STORAGE_KEY);

/** Whether this device already had *something* persisted for this account before this
 * session's store hydration ran — read directly off localStorage, before `persist`'s own
 * hydrate call has a chance to touch it. False on a genuinely fresh install, but also false
 * whenever Telegram has wiped the WebView's storage overnight, which is exactly the scenario
 * that caused a real data-wipe incident: a wiped-storage load falls back to
 * createInitialPlayerState()'s all-default state, whose `lastSaved: Date.now()` gets stamped
 * to "now" — making a completely empty local state look *newer* than a perfectly legitimate
 * but older cloud save under a naive last-write-wins timestamp comparison. useCloudSync reads
 * this flag to know its very first pull can't trust that comparison: there is nothing genuine
 * in local state yet for a timestamp to protect, so the cloud save must win outright. */
let _hadLocalSaveAtLoad: boolean | null = null;
export function getHadLocalSaveAtLoad(): boolean {
  if (_hadLocalSaveAtLoad === null) {
    try {
      _hadLocalSaveAtLoad = localStorage.getItem(getStorageKey()) !== null;
    } catch {
      _hadLocalSaveAtLoad = true;
    }
  }
  return _hadLocalSaveAtLoad;
}

/** This device's persisted `lastSaved`, captured the moment it's rehydrated — *before*
 * applyOfflineProgress() re-stamps `lastSaved` to "now" on every single app open. useCloudSync
 * compares this frozen value (not the live store's `lastSaved`, which is now effectively
 * "right now" by the time the comparison happens) against the remote save's timestamp: since
 * local `lastSaved` gets touched on every load regardless of whether anything meaningful
 * happened, comparing it directly would make the local device win nearly every time and the
 * remote pull silently never apply. */
export let localLastSavedAtLoad = Date.now();

export { ADMIN_TELEGRAM_ID };

/** True only for the admin account — shows ProfileScreen.tsx's Admin Panel. The grants it offers
 * are checked again server-side (netlify/functions/economy.mts 'admin'), so this is display only. */
export function isAdminAccount(): boolean {
  return getTelegramUserId() === ADMIN_TELEGRAM_ID;
}

/** Highest server revision / correction this session has applied — see applyServerPlayer. */
let lastAppliedRev = -1;
let lastAppliedCorrectionRev = 0;

/** Bump to wipe every existing save back to a fresh start on next load — see the `migrate`
 * option below for what "wipe" means for the admin account specifically.
 *
 * v2: the car roster grew from 10 tiers to 20, and several tiers in the middle got a newly
 * inserted car — that shifts what car tier N even means (a saved carTier is just a number,
 * so an existing save's Tier 2 would silently become a different car than the one it was
 * actually trading in for). The Tier cost curve was also re-tuned for the new 20-tier length
 * (see BUY_PART_COST_TIER_MULTIPLIER in economy.ts), which existing accumulated-scrap saves
 * would otherwise blow straight through.
 *
 * v3: PART_BUY_COST_MULTIPLIER was corrected from 1.13 to 1.062 — the old value's documented
 * "~105 days to clear all 20 tiers" turned out to be wrong when actually simulated (it's really
 * ~2197 days), so every save made under it is sitting on a curve that was never the intended
 * one. Existing Scrap/partsPurchased/scrapPerSecond progress doesn't translate cleanly onto the
 * corrected curve, same reasoning as v2. (dailyRewardStreak/lastDailyRewardClaim are also new
 * in this version, but those default safely via createInitialPlayerState() on their own and
 * aren't why this bumped.)
 *
 * Since the server became the source of truth for $NEON, carTier, racesWon and the other
 * SERVER_OWNED_KEYS (src/game/config/syncFields.ts), bumping this only resets this device's
 * local copy: the next pull brings the server's values back, and /api/sync refuses to lower
 * partsPurchased. A real progress wipe now has to be done on the server's `game-saves` store. */
const SAVE_VERSION = 4;

interface GameActions {
  /** Advances passive Scrap generation and Energy regen based on real elapsed time since the last save. */
  tick: () => void;
  addScrap: (amount: number) => void;
  /** Returns false without charging if the player can't afford it. */
  spendScrap: (amount: number) => boolean;
  /** Adopts a save payload returned by a server endpoint (see ServerPlayerPayload): every
   * server-owned field ($NEON, carTier, racesWon, ...) is copied unless an older response
   * arrives after a newer one; validated fields (Scrap, stats, purchases) are copied only when
   * that very write had to clamp them, and only from action/push responses — a pull never
   * overwrites Scrap this device earned since its last push. */
  applyServerPlayer: (payload: ServerPlayerPayload | null | undefined, source: 'action' | 'pull') => void;
  /** Buys a new Lv.1 part into the first empty inventory slot, at the current exponential price. Returns false without charging if there's no empty slot or the player can't afford it. */
  buyPart: () => boolean;
  /** Moves (or swaps, if the target is occupied) a part between two inventory slots. */
  movePart: (fromIndex: number, toIndex: number) => void;
  /** Merges two identical-level parts into one of level + 1 (or +2 on a crit) at the target slot, clearing the dragged slot and spending Energy. Returns the new part and whether it crit on success, or null if the pair/energy is invalid (caller should snap the dragged part back). */
  mergeParts: (draggedIndex: number, targetIndex: number) => { part: Part; isCrit: boolean } | null;
  /** Pulls a Lv.4 part out of inventory and onto the car for Anti-Stall calibration. No-op if the slot isn't a maxed part or a calibration is already pending. */
  startCalibration: (partIndex: number) => void;
  /** Resolves the pending calibration: on success the part is consumed to permanently unlock its perk's effect and record it in `installedUpgrades`; otherwise it's returned to inventory. */
  completeCalibration: (success: boolean) => void;
  /** Awards Scrap for a tap (possibly a critical hit). Taps are free — no resource is spent. */
  handleTap: () => { isCrit: boolean; amount: number };
  /** Returns false without charging if the player can't afford this upgrade's current cost. */
  buyUpgrade: (id: string) => boolean;
  /** Asks the server to trade the car in (economy.mts 'trade-in'): it checks the installs and
   * applies the new tier. Resolves false if the server refused. */
  tradeInCar: () => Promise<boolean>;
  /** Admin-only grants, checked server-side (economy.mts 'admin'). */
  adminGrantNeon: (amount: number) => Promise<void>;
  adminGrantScrap: (amount: number) => Promise<void>;
  /** Admin-only: credits $NEON to another player by Telegram ID (economy.mts 'admin-send-neon'). */
  adminSendNeon: (targetId: string, amount: number) => Promise<{ newBalance: number }>;
  /** Admin-only: jumps to the next/previous car tier's art/name without touching the economy. */
  adminNextCar: () => Promise<void>;
  adminPrevCar: () => Promise<void>;
  /** Fast-forwards Scrap/Energy for time elapsed since lastSaved, run once after the persisted save is rehydrated. */
  applyOfflineProgress: () => void;
  dismissOfflineEarnings: () => void;
  /** Overwrites state with a snapshot pulled from the cross-device sync backend (see
   * useCloudSync), then re-runs the same offline-progress catch-up applied on local
   * rehydration — the remote snapshot's own `lastSaved` may be stale by however long it's
   * been since that other device last pushed it. */
  hydrateFromRemote: (remoteState: PlayerState) => void;
  /** Claims today's Daily Reward on the server (economy.mts 'daily-reward'), which checks the
   * 24h window and streak. Resolves to the tier granted, or null if the server refused. */
  claimDailyReward: () => Promise<DailyRewardTier | null>;
  /** Converts $NEON into Scrap on the server (economy.mts 'exchange'). Resolves false if the
   * server refused (not enough $NEON). */
  exchangeNeonForScrap: (neonAmount: number) => Promise<boolean>;
  /** Claims Neon Syphon on the server (economy.mts 'neon-syphon'). Resolves to the $NEON
   * granted, or null if it's still on cooldown. */
  claimNeonSyphon: () => Promise<number | null>;
  /** Runs one Auto-Drag race against the AI Racer on the server (economy.mts 'race-bot'): bet,
   * roll and payout all happen there. Resolves null if the bet was refused. */
  raceBot: (bet: number) => Promise<{ won: boolean; payout: number; player: ServerPlayerPayload | null } | null>;
  /** Mirrors the connected TON wallet's address (from ProfileScreen.tsx's useTonAddress), or
   * clears it back to null on disconnect. Fires trackWalletConnected on every non-null address
   * change (including switching wallets) — never on disconnect or on re-runs with the same
   * address, so this can safely be called from a plain effect without its own debouncing. */
  setWalletAddress: (address: string | null) => void;
  /** Reports one race's outcome to analytics. The win itself (and racesWon) is recorded by the
   * server that decided the race (matchmaking.mts). */
  recordRaceResult: (result: 'win' | 'loss') => void;
  /** Claims one Airdrop quest on the server (economy.mts 'claim-quest'), which checks the
   * milestone against its own copy of the save. Resolves false if the server refused. */
  claimQuest: (questId: string) => Promise<boolean>;
  /** Records `timestamp` into lastBossAttackTime, driving the local 8h cooldown countdown.
   * Call this only *after* netlify/functions/night-siege.mts's 'submit-damage' action has
   * already accepted the attack — a fast local mirror: the
   * server's own cooldown record is what actually enforces the gate. */
  recordBossAttack: (timestamp: number) => void;
  /** Mirrors this account's current Syndicate id (or null once solo again) — call from
   * SyndicateHub.tsx whenever its own create/join/leave/restore-on-load flow settles, so the
   * "Join or Create a Syndicate" Airdrop quest has a synchronous field to check without this
   * store needing to know anything else about Syndicates. */
  setSyndicateId: (syndicateId: string | null) => void;
  /** Adds `neonCredited`/`scrapCredited` to the Referral System's unclaimed pools — call only
   * with the amounts netlify/functions/referrals.mts's milestone-reached action actually
   * reports back after tradeInCar reaches REFERRAL.MILESTONE_CAR_TIER, never optimistically:
   * whether this account gets anything at all (and how much) depends entirely on whether it was
   * actually invited by someone, which only the backend's referral-links record knows. Both
   * amounts are 0 for an organic, unreferred Tier-5 crossing, in which case this is a safe no-op. */
  creditReferralMilestoneReward: (neonCredited: number, scrapCredited: number) => void;
  /** Adds the Scrap that netlify/functions/referrals.mts's claim-rewards action reports as
   * claimed (the server already added it to its copy). $NEON and the zeroed pools arrive with
   * that response's player payload. */
  claimReferralRewards: (scrapClaimed: number) => void;
  /** Force-refreshes just the Referral System's Vault numbers from
   * netlify/functions/referrals.mts's get-referrals-data action — used by ReferralsScreen.tsx
   * on mount so the REF tab doesn't have to wait for useCloudSync's next scheduled ~2s poll to
   * show numbers another device's activity (or this account's own inviter crediting) may have
   * just changed. */
  refreshReferralsData: (data: {
    unclaimedNeon: number;
    unclaimedScrap: number;
    validReferralsCount: number;
    totalReferralsCount: number;
  }) => void;
  completeTutorial: () => void;
}

type GameStore = PlayerState & GameActions;

function createStartingCar(): CarState {
  return {
    id: 'starter-rustbucket',
    name: getCarTier(1).name,
  };
}

function createPart(level: number, excludePerks: PartPerk[] = []): Part {
  const perk = level >= ECONOMY.MAX_PART_LEVEL ? rollPartPerk(excludePerks) : undefined;
  return { id: crypto.randomUUID(), level, name: getPartTier(level).name, perk };
}

/** An 8-slot grid, the first STARTING_PARTS_COUNT filled with a Lv.1 part, the rest empty. */
function createStartingInventory(): (Part | null)[] {
  return Array.from({ length: ECONOMY.INVENTORY_SIZE }, (_, index) =>
    index < ECONOMY.STARTING_PARTS_COUNT ? createPart(1) : null,
  );
}

function createStartingUpgrades(): Upgrade[] {
  return UPGRADE_BLUEPRINTS.map((blueprint) => ({
    id: blueprint.id,
    name: blueprint.name,
    cost: blueprint.baseCost,
    effect: blueprint.effect,
    boost: blueprint.boost,
    owned: 0,
  }));
}

/** The plain-data half of a fresh save — shared by the store's own initial state and by
 * migrate() below, so a brand-new player and a wiped-on-migrate one can never drift apart. */
function createInitialPlayerState(): PlayerState {
  return {
    scrap: ECONOMY.STARTING_SCRAP,
    neon: ECONOMY.STARTING_NEON,
    car: createStartingCar(),
    carTier: 1,
    inventory: createStartingInventory(),
    partsPurchased: 0,
    energy: ECONOMY.STARTING_MAX_ENERGY,
    maxEnergy: ECONOMY.STARTING_MAX_ENERGY,
    lastEnergyRegenAt: Date.now(),
    pendingCalibrationPart: null,
    installedUpgrades: [],
    upgrades: createStartingUpgrades(),
    neonHistory: [],
    hasReceivedAdminScrapGrant: false,
    scrapPerClick: ECONOMY.STARTING_SCRAP_PER_CLICK,
    scrapPerSecond: ECONOMY.STARTING_SCRAP_PER_SECOND,
    critChance: ECONOMY.STARTING_CRIT_CHANCE,
    critMultiplier: ECONOMY.STARTING_CRIT_MULTIPLIER,
    offlineEarnings: null,
    lastOfflineCapacityRatio: 0,
    lastSaved: 0,
    dailyRewardStreak: 0,
    lastDailyRewardClaim: null,
    boostEndsAt: null,
    megaBoostEndsAt: null,
    lastNeonSyphonTime: null,
    walletAddress: null,
    racesWon: 0,
    claimedQuests: [],
    lastClaimedBossId: null,
    lastBossAttackTime: null,
    syndicateId: null,
    unclaimedNeon: 0,
    unclaimedScrap: 0,
    validReferralsCount: 0,
    totalReferralsCount: 0,
    hasCompletedTutorial: false,
    hasJoinedChannel: false,
  };
}

/** Re-syncs a persisted `upgrades` array against the current UPGRADE_BLUEPRINTS list, run on
 * every rehydrate. Without this, a save made before an upgrade was added or retired keeps
 * showing whatever it had at save time forever — `createStartingUpgrades` only ever runs for
 * a brand-new store, never for an existing one. Retiring an id here only drops it from this
 * list; any stat boost it already granted (scrapPerSecond, maxEnergy, ...) stays intact,
 * since that lives directly on the player state, not derived from this array.
 *
 * Also re-derives `cost`/`boost`/`name` for upgrades the save already has, from the *current*
 * blueprint + the persisted `owned` count — a balance pass that changes an existing
 * upgrade's numbers (not just adds a new one) would otherwise never reach a save that already
 * has that upgrade recorded, since it'd keep whatever cost/boost was persisted at purchase
 * time forever. `owned` itself, and whatever stat boost past purchases already granted,
 * aren't touched — only the *next* purchase's price/value catches up. */
function reconcileUpgrades(upgrades: Upgrade[]): Upgrade[] {
  const blueprintById = new Map<string, (typeof UPGRADE_BLUEPRINTS)[number]>(
    UPGRADE_BLUEPRINTS.map((blueprint) => [blueprint.id, blueprint]),
  );
  const kept = upgrades
    .filter((upgrade) => blueprintById.has(upgrade.id))
    .map((upgrade) => {
      const blueprint = blueprintById.get(upgrade.id)!;
      return {
        ...upgrade,
        name: blueprint.name,
        effect: blueprint.effect,
        boost: blueprint.boost,
        cost: Math.round(blueprint.baseCost * ECONOMY.UPGRADE_COST_MULTIPLIER ** upgrade.owned),
      };
    });
  const keptIds = new Set(kept.map((upgrade) => upgrade.id));
  const added = UPGRADE_BLUEPRINTS.filter((blueprint) => !keptIds.has(blueprint.id)).map(
    (blueprint) => ({
      id: blueprint.id,
      name: blueprint.name,
      cost: blueprint.baseCost,
      effect: blueprint.effect,
      boost: blueprint.boost,
      owned: 0,
    }),
  );
  return [...kept, ...added];
}

/** Applies however many whole ENERGY_REGEN_INTERVAL_SECONDS chunks have elapsed since the
 * last regen tick, advancing the regen clock by exactly that much (not to `now`) so the
 * countdown stays phase-aligned instead of drifting. Left untouched while already at
 * `maxEnergy`, so spending energy later starts the countdown fresh from that moment. */
function applyEnergyRegen(
  energy: number,
  maxEnergy: number,
  lastEnergyRegenAt: number,
  now: number,
): { energy: number; lastEnergyRegenAt: number } {
  if (energy >= maxEnergy) return { energy, lastEnergyRegenAt };
  const intervalMs = ECONOMY.ENERGY_REGEN_INTERVAL_SECONDS * 1000;
  const elapsedMs = now - lastEnergyRegenAt;
  const ticks = Math.floor(elapsedMs / intervalMs);
  if (ticks <= 0) return { energy, lastEnergyRegenAt };
  return {
    energy: Math.min(maxEnergy, energy + ticks * ECONOMY.ENERGY_REGEN_AMOUNT),
    lastEnergyRegenAt: lastEnergyRegenAt + ticks * intervalMs,
  };
}

export const useGameStore = create<GameStore>()(
  persist(
    (set, get) => ({
      ...createInitialPlayerState(),

      tick: () => {
        const now = Date.now();
        const { lastSaved } = get();
        const deltaTime = now - lastSaved; // ms
        if (deltaTime <= 0) return;

        set((state) => {
          const regen = applyEnergyRegen(state.energy, state.maxEnergy, state.lastEnergyRegenAt, now);
          const earnedScrap = getBoostedScrapEarned(
            state.scrapPerSecond,
            lastSaved,
            now,
            state.boostEndsAt,
          );
          return {
            scrap: state.scrap + earnedScrap,
            energy: regen.energy,
            lastEnergyRegenAt: regen.lastEnergyRegenAt,
            lastSaved: now,
          };
        });
      },

      addScrap: (amount) => set((state) => ({ scrap: state.scrap + amount })),

      spendScrap: (amount) => {
        if (get().scrap < amount) return false;
        set((state) => ({ scrap: state.scrap - amount }));
        return true;
      },

      applyServerPlayer: (payload, source) => {
        if (!payload || typeof payload.rev !== 'number' || !payload.state) return;
        const remote = payload.state as unknown as Record<string, unknown>;
        const updates: Record<string, unknown> = {};
        if (payload.rev >= lastAppliedRev) {
          lastAppliedRev = payload.rev;
          for (const key of SERVER_OWNED_KEYS) {
            if (key in remote) updates[key] = remote[key];
          }
        }
        if (
          source === 'action' &&
          payload.correctedRev === payload.rev &&
          payload.correctedRev > lastAppliedCorrectionRev
        ) {
          lastAppliedCorrectionRev = payload.correctedRev;
          for (const key of payload.corrected) {
            if (key in remote) updates[key] = remote[key];
          }
        }
        if (Object.keys(updates).length > 0) set(updates as Partial<PlayerState>);
      },

      buyPart: () => {
        const { inventory, scrap, carTier, partsPurchased } = get();
        const emptyIndex = inventory.findIndex((slot) => slot === null);
        const cost = getPartBuyCost(carTier, partsPurchased);
        if (emptyIndex === -1 || scrap < cost) return false;

        set((state) => {
          const nextInventory = [...state.inventory];
          nextInventory[emptyIndex] = createPart(1);
          return {
            inventory: nextInventory,
            scrap: state.scrap - cost,
            partsPurchased: state.partsPurchased + 1,
          };
        });
        return true;
      },

      movePart: (fromIndex, toIndex) => {
        if (fromIndex === toIndex) return;
        set((state) => {
          const nextInventory = [...state.inventory];
          const temp = nextInventory[toIndex];
          nextInventory[toIndex] = nextInventory[fromIndex];
          nextInventory[fromIndex] = temp;
          return { inventory: nextInventory };
        });
      },

      mergeParts: (draggedIndex, targetIndex) => {
        if (draggedIndex === targetIndex) return null;
        const { inventory, energy, installedUpgrades, pendingCalibrationPart } = get();
        const dragged = inventory[draggedIndex];
        const target = inventory[targetIndex];
        if (!dragged || !target) return null;
        if (dragged.level !== target.level || dragged.level >= ECONOMY.MAX_PART_LEVEL) {
          return null;
        }
        const now = Date.now();
        const boostActive = get().boostEndsAt !== null && get().boostEndsAt! > now;
        if (!boostActive && energy < ECONOMY.MERGE_ENERGY_COST) return null;

        const critChance = boostActive ? ECONOMY.MERGE_CRIT_CHANCE * 3 : ECONOMY.MERGE_CRIT_CHANCE; // Triple crit chance when boosted
        const isCrit = Math.random() < critChance;
        const newLevel = Math.min(
          ECONOMY.MAX_PART_LEVEL,
          dragged.level + (isCrit ? 2 : 1),
        );

        let merged: Part;
        if (newLevel >= ECONOMY.MAX_PART_LEVEL) {
          // A brand-new Lv.4 part needs a perk that isn't already installed or already
          // sitting on another Lv.4 part in play, so all 3 upgrade slots stay reachable.
          const usedPerks = [
            ...installedUpgrades,
            ...inventory.flatMap((part) => (part?.perk ? [part.perk] : [])),
            ...(pendingCalibrationPart?.perk ? [pendingCalibrationPart.perk] : []),
          ];
          merged = createPart(newLevel, usedPerks);
        } else {
          merged = createPart(newLevel);
        }

        if (isCrit) {
          console.log(
            `[Garage] Merge crit! Jumped straight to Lv.${newLevel} (${merged.name}).`,
          );
        }

        set((state) => {
          const nextInventory = [...state.inventory];
          nextInventory[draggedIndex] = null;
          nextInventory[targetIndex] = merged;
          // Spending energy while at the cap is what starts the 5-minute regen countdown —
          // if it was already ticking down (energy already below cap), leave it alone so
          // repeated merges can't keep resetting the timer and blocking regen forever.
          const wasFull = state.energy >= state.maxEnergy;
          return {
            inventory: nextInventory,
            energy: boostActive ? state.energy : state.energy - ECONOMY.MERGE_ENERGY_COST,
            lastEnergyRegenAt: wasFull ? Date.now() : state.lastEnergyRegenAt,
          };
        });
        return { part: merged, isCrit };
      },

      startCalibration: (partIndex) => {
        const { inventory, pendingCalibrationPart } = get();
        if (pendingCalibrationPart) return;
        const part = inventory[partIndex];
        if (!part || part.level < ECONOMY.MAX_PART_LEVEL) return;

        set((state) => {
          const nextInventory = [...state.inventory];
          nextInventory[partIndex] = null;
          return { inventory: nextInventory, pendingCalibrationPart: part };
        });
      },

      completeCalibration: (success) => {
        const { pendingCalibrationPart } = get();
        if (!pendingCalibrationPart) return;

        if (success) {
          const perk = pendingCalibrationPart.perk;
          set((state) => {
            const installedUpgrades = perk
              ? [...state.installedUpgrades, perk]
              : state.installedUpgrades;
            // Every successful install multiplies scrapPerSecond by this regardless of
            // which perk was rolled, on top of that perk's own specific effect below —
            // multiplicative so income keeps pace with the tier-over-tier part-price growth
            // (see CALIBRATION_SCRAP_PER_SECOND_GROWTH's doc in economy.ts).
            const scrapPerSecond =
              state.scrapPerSecond * (1 + ECONOMY.CALIBRATION_SCRAP_PER_SECOND_GROWTH);

            if (perk === 'Quantum Injector') {
              return {
                pendingCalibrationPart: null,
                installedUpgrades,
                scrapPerSecond: scrapPerSecond + ECONOMY.QUANTUM_INJECTOR_SCRAP_PER_SECOND,
              };
            }
            if (perk === 'Neuro-Optimizer') {
              return {
                pendingCalibrationPart: null,
                installedUpgrades,
                scrapPerSecond,
                critChance: state.critChance + ECONOMY.NEURO_OPTIMIZER_CRIT_CHANCE_BOOST,
              };
            }
            // Syndicate Transponder has no direct stat mutation of its own beyond the flat
            // boost above — its Durability/Handling race-stat boost is derived on demand
            // from installedUpgrades by getCarStats().
            return { pendingCalibrationPart: null, installedUpgrades, scrapPerSecond };
          });
          return;
        }

        set((state) => {
          const emptyIndex = state.inventory.findIndex((slot) => slot === null);
          const nextInventory = [...state.inventory];
          if (emptyIndex !== -1) nextInventory[emptyIndex] = pendingCalibrationPart;
          return { inventory: nextInventory, pendingCalibrationPart: null };
        });
      },

      handleTap: () => {
        const { scrapPerClick, critChance, critMultiplier } = get();
        const isCrit = Math.random() < critChance;
        const amount = isCrit ? scrapPerClick * critMultiplier : scrapPerClick;
        set((state) => ({ scrap: state.scrap + amount }));
        return { isCrit, amount };
      },

      buyUpgrade: (id) => {
        const { upgrades, scrap } = get();
        const upgrade = upgrades.find((u) => u.id === id);
        if (!upgrade || scrap < upgrade.cost) return false;

        set((state) => ({
          scrap: state.scrap - upgrade.cost,
          ...(upgrade.effect === 'scrapPerSecond' && {
            scrapPerSecond: state.scrapPerSecond + upgrade.boost,
          }),
          ...(upgrade.effect === 'scrapPerClick' && {
            scrapPerClick: state.scrapPerClick + upgrade.boost,
          }),
          ...(upgrade.effect === 'maxEnergy' && {
            maxEnergy: state.maxEnergy + upgrade.boost,
          }),
          upgrades: state.upgrades.map((u) =>
            u.id === id
              ? {
                  ...u,
                  owned: u.owned + 1,
                  cost: Math.round(u.cost * ECONOMY.UPGRADE_COST_MULTIPLIER),
                }
              : u,
          ),
        }));
        return true;
      },

      tradeInCar: async () => {
        let newTier: number;
        try {
          const { result, player } = await callEconomy<{ newTier: number }>('trade-in', getSyncableState(get()));
          newTier = result.newTier;
          // The trade-in also resets these validated fields server-side.
          if (player?.state) {
            set({
              installedUpgrades: player.state.installedUpgrades,
              partsPurchased: player.state.partsPurchased,
              scrapPerSecond: player.state.scrapPerSecond,
            });
          }
        } catch (err) {
          console.warn('[GameStore] trade-in refused:', err);
          return false;
        }
        trackCarUpgraded(newTier);
        if (newTier === REFERRAL.MILESTONE_CAR_TIER) {
          // Silently in the background — but no optimistic local credit here: whether this
          // account gets anything at all depends entirely on whether it was actually invited by
          // someone (see referrals.mts's handleMilestoneReached), which only the backend's
          // referral-links record knows. creditReferralMilestoneReward applies exactly whatever
          // the server reports back, including "nothing" for an organic, unreferred Tier-5.
          notifyReferralMilestone(newTier)
            .then((result) => get().creditReferralMilestoneReward(result.neonCredited, result.scrapCredited))
            .catch(() => {});
        }
        return true;
      },

      adminGrantNeon: async (amount) => {
        if (!Number.isFinite(amount) || amount <= 0) return;
        await callEconomy('admin', getSyncableState(get()), { op: 'grant-neon', amount }).catch((err) =>
          console.warn('[GameStore] admin grant refused:', err),
        );
      },

      adminGrantScrap: async (amount) => {
        if (!Number.isFinite(amount) || amount <= 0) return;
        try {
          await callEconomy('admin', getSyncableState(get()), { op: 'grant-scrap', amount });
          set((state) => ({ scrap: state.scrap + amount }));
        } catch (err) {
          console.warn('[GameStore] admin grant refused:', err);
        }
      },

      adminSendNeon: async (targetId, amount) => {
        const { result } = await callEconomy<{ newBalance: number }>('admin-send-neon', null, { targetId, amount });
        return result;
      },

      adminNextCar: async () => {
        await callEconomy('admin', getSyncableState(get()), { op: 'next-car' }).catch(() => {});
      },

      adminPrevCar: async () => {
        await callEconomy('admin', getSyncableState(get()), { op: 'prev-car' }).catch(() => {});
      },

      applyOfflineProgress: () => {
        const now = Date.now();

        // Re-syncs the car's display name to its tier's current name, so a naming/asset
        // update (e.g. adding tier art) applies even to saves made before it existed, and
        // catches up on however many 5-minute Energy ticks passed while away — both run
        // unconditionally, independent of the elapsedSeconds-gated Scrap payout below.
        set((state) => {
          const correctName = getCarTier(state.carTier).name;
          const regen = applyEnergyRegen(state.energy, state.maxEnergy, state.lastEnergyRegenAt, now);
          return {
            ...(correctName !== state.car.name && { car: { ...state.car, name: correctName } }),
            energy: regen.energy,
            lastEnergyRegenAt: regen.lastEnergyRegenAt,
            upgrades: reconcileUpgrades(state.upgrades),
          };
        });

        const { lastSaved, scrapPerSecond, boostEndsAt, megaBoostEndsAt } = get();
        // Uncapped — used only to measure how much of the AFK cap the time away actually used
        // up (see lastOfflineCapacityRatio's doc comment in types/index.ts), never to pay out
        // Scrap directly. `elapsedSeconds` below is the one that's actually capped and paid.
        const rawElapsedSeconds = Math.max(0, (now - lastSaved) / 1000);
        // A Mega Overclock (see MEGA_OVERCLOCK in economy.ts) still active at the moment this
        // device went offline raises the applicable cap for this entire gap from the normal
        // ECONOMY.MAX_OFFLINE_SECONDS to its own longer one.
        const effectiveMaxOfflineSeconds = getEffectiveMaxOfflineSeconds(megaBoostEndsAt, lastSaved);
        const offlineCapacityRatio =
          effectiveMaxOfflineSeconds > 0
            ? Math.min(1, rawElapsedSeconds / effectiveMaxOfflineSeconds)
            : 1;
        const elapsedSeconds = Math.min(rawElapsedSeconds, effectiveMaxOfflineSeconds);
        if (elapsedSeconds <= 0) {
          set({ lastSaved: now, lastOfflineCapacityRatio: offlineCapacityRatio });
          return;
        }

        // Windowed against the *capped* elapsed time (not raw lastSaved) so a save that was
        // closed far longer than MAX_OFFLINE_SECONDS still only ever earns for that capped
        // span — getBoostedScrapEarned then splits *that* span into its boosted/normal portions.
        const cappedWindowStart = now - elapsedSeconds * 1000;
        const earnedScrap = getBoostedScrapEarned(scrapPerSecond, cappedWindowStart, now, boostEndsAt);

        set((state) => ({
          scrap: state.scrap + earnedScrap,
          lastSaved: now,
          lastOfflineCapacityRatio: offlineCapacityRatio,
          offlineEarnings:
            earnedScrap >= ECONOMY.MIN_OFFLINE_EARNINGS_TO_SHOW
              ? earnedScrap
              : null,
        }));
      },

      dismissOfflineEarnings: () => set({ offlineEarnings: null }),

      hydrateFromRemote: (remoteState) => {
        set(remoteState);
        get().applyOfflineProgress();
      },

      claimDailyReward: async () => {
        try {
          const { result } = await callEconomy<{ reward: DailyRewardTier }>('daily-reward', getSyncableState(get()));
          // The server added any Scrap to its copy; Scrap is counted on the client, so add it here.
          if (result.reward.scrap) set((state) => ({ scrap: state.scrap + result.reward.scrap! }));
          return result.reward;
        } catch (err) {
          console.warn('[GameStore] daily reward refused:', err);
          return null;
        }
      },

      exchangeNeonForScrap: async (neonAmount) => {
        if (!Number.isInteger(neonAmount) || neonAmount <= 0) return false;
        try {
          const { result } = await callEconomy<{ scrap: number }>('exchange', getSyncableState(get()), { neonAmount });
          set((state) => ({ scrap: state.scrap + result.scrap }));
          return true;
        } catch (err) {
          console.warn('[GameStore] exchange refused:', err);
          return false;
        }
      },

      claimNeonSyphon: async () => {
        try {
          const { result } = await callEconomy<{ amount: number }>('neon-syphon', getSyncableState(get()));
          return result.amount;
        } catch (err) {
          console.warn('[GameStore] neon syphon refused:', err);
          return null;
        }
      },

      raceBot: async (bet) => {
        try {
          // The returned save is applied by the race screen once the animation ends, so the
          // header balance doesn't give the result away early.
          const { result, player } = await callEconomy<{ won: boolean; payout: number }>(
            'race-bot',
            getSyncableState(get()),
            { bet },
            { deferApply: true },
          );
          return { ...result, player: player ?? null };
        } catch (err) {
          console.warn('[GameStore] bot race refused:', err);
          return null;
        }
      },

      setWalletAddress: (address) => {
        const previous = get().walletAddress;
        set({ walletAddress: address });
        if (address !== null && address !== previous) trackWalletConnected(address);
      },

      recordRaceResult: (result) => {
        trackRacePlayed(result);
      },

      claimQuest: async (questId) => {
        try {
          const { result } = await callEconomy<{ scrapReward: number }>('claim-quest', getSyncableState(get()), { questId });
          if (result.scrapReward > 0) set((state) => ({ scrap: state.scrap + result.scrapReward }));
          return true;
        } catch (err) {
          console.warn('[GameStore] quest claim refused:', err);
          return false;
        }
      },

      recordBossAttack: (timestamp) => set({ lastBossAttackTime: timestamp }),

      setSyndicateId: (syndicateId) => set({ syndicateId, lastSaved: Date.now() }),

      creditReferralMilestoneReward: (neonCredited, scrapCredited) => {
        if (neonCredited <= 0 && scrapCredited <= 0) return;
        set((state) => ({
          unclaimedNeon: state.unclaimedNeon + neonCredited,
          unclaimedScrap: state.unclaimedScrap + scrapCredited,
        }));
      },

      claimReferralRewards: (scrapClaimed) => {
        if (scrapClaimed <= 0) return;
        set((state) => ({ scrap: state.scrap + scrapClaimed }));
      },

      refreshReferralsData: (data) =>
        set({
          unclaimedNeon: data.unclaimedNeon,
          unclaimedScrap: data.unclaimedScrap,
          validReferralsCount: data.validReferralsCount,
          totalReferralsCount: data.totalReferralsCount,
        }),
        
      completeTutorial: () => set({ hasCompletedTutorial: true }),
    }),
    {
      name: 'dynamic-storage',
      storage: createJSONStorage(() => ({
        getItem: () => {
          getHadLocalSaveAtLoad(); // Ensure it's evaluated before first read
          return localStorage.getItem(getStorageKey());
        },
        setItem: (_, value) => localStorage.setItem(getStorageKey(), value),
        removeItem: () => localStorage.removeItem(getStorageKey()),
      })),
      // offlineEarnings is a one-shot UI toast, recomputed fresh each load — persisting
      // it would just make a stale "Welcome back" reappear on the next reload.
      partialize: getSyncableState,
      version: SAVE_VERSION,
      // Every save below the current SAVE_VERSION gets wiped back to a fresh start — bump
      // SAVE_VERSION whenever an economy rebalance is big enough that letting existing saves
      // keep their old-economy progress would be unfair to everyone who starts after it (this
      // one exists because a purchasable Energy Overclock upgrade let a real player reach
      // Tier 7/10 in under 12 hours; see economy.ts). Server-owned fields ($NEON, carTier, ...)
      // come back from the server on the next pull — see SAVE_VERSION. A fresh `lastSaved: Date.now()`
      // here is also what stops the cross-device sync backend from pulling a stale pre-wipe
      // cloud save back down over this: useCloudSync only ever adopts a remote save that's
      // *newer* than local, and nothing pre-wipe can be newer than "now".
      migrate: () => {
        const fresh = createInitialPlayerState();
        fresh.lastSaved = Date.now();
        return fresh;
      },
      onRehydrateStorage: () => (state) => {
        if (state) {
            localLastSavedAtLoad = state.lastSaved;
            const user = getTelegramUser();
            if (user && (!state.telegramFirstName || state.telegramFirstName !== user.first_name)) {
                state.telegramFirstName = user.first_name || null;
                state.telegramUsername = user.username || null;
            }
        }
        if (state) localLastSavedAtLoad = state.lastSaved;
        state?.applyOfflineProgress();
      },
    },
  ),
);

/** Strips the non-persistable parts of a GameStore snapshot (store actions aren't JSON-
 * serializable and get dropped on their own, but `offlineEarnings`/`lastOfflineCapacityRatio`
 * need an explicit exclusion) down to just the plain PlayerState fields — shared by both the
 * localStorage `partialize` above and useCloudSync's push-to-backend payload, so the two
 * storage layers can never drift into syncing different shapes. `lastOfflineCapacityRatio` is
 * reset to 0 same as `offlineEarnings` resets to null: both are recomputed fresh by
 * applyOfflineProgress() on every load/remote-hydrate, so persisting or syncing whatever value
 * happened to be sitting in memory would just be a stale number from one specific device
 * showing up somewhere it means nothing. */
export function getSyncableState(state: GameStore): PlayerState {
  const { offlineEarnings: _offlineEarnings, lastOfflineCapacityRatio: _lastOfflineCapacityRatio, ...persisted } =
    state;
  return { ...persisted, offlineEarnings: null, lastOfflineCapacityRatio: 0 };
}

// Every server response carrying a `player` payload (see src/game/api/serverApi.ts) lands here.
registerPlayerHandler((payload, source) => useGameStore.getState().applyServerPlayer(payload, source));
