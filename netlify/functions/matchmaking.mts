import { getStore } from '../../server/mock-blobs';
import { extractInitData, verifyInitData } from './_shared/verifyInitData';
import { getLeagueForTier, type LeagueId } from '../../src/game/config/carTiers';
import { AUTO_DRAG, getCarStats, getRacePayout } from '../../src/game/config/economy';
import { randomUUID } from 'node:crypto';
import { applyNeon, readSave, toPlayerPayload, updateSave } from './_shared/saves';
import { recordWin } from './_shared/leaderboard';

function getStatPower(stats: { topSpeed: number; acceleration: number; handling: number }): number {
  return stats.topSpeed + stats.acceleration + stats.handling;
}

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
/** An open race nobody accepted within this window is treated as abandoned (the host closed the
 * app without cancelling): the next browse of its league (or the host's own status poll) closes
 * it and refunds the bet, so there's no background cleanup job to run. */
const RACE_STALE_MS = 10 * 60 * 1000;
const MAX_WRITE_RETRIES = 5;

type RaceStatus = 'open' | 'matched' | 'cancelled';

/** The full record as actually stored, keyed by its own id. */
interface StoredRace {
  id: string;
  league: LeagueId;
  status: RaceStatus;
  hostId: string;
  hostName: string;
  hostCarTier: number;
  betAmount: number;
  createdAt: number;
  accepterId?: string;
  accepterName?: string;
  accepterCarTier?: number;
  winnerId?: string;
}

/** The shape src/game/mock/matchmaking.ts's OpenChallenge already expects — describes "the other
 * side" of a race from whichever perspective it's being read. Browsing shows the host as the
 * opponent; the host's own status poll shows the accepter as the opponent. */
interface OpenChallenge {
  id: string;
  opponentName: string;
  opponentCarTier: number;
  betAmount: number;
  winnerId?: string;
}

function toOpenChallengeFromHost(record: StoredRace): OpenChallenge {
  return {
    id: record.id,
    opponentName: record.hostName,
    opponentCarTier: record.hostCarTier,
    betAmount: record.betAmount,
    winnerId: record.winnerId,
  };
}

function toOpenChallengeFromAccepter(record: StoredRace): OpenChallenge | null {
  if (!record.accepterId || record.accepterCarTier === undefined || !record.accepterName) return null;
  return {
    id: record.id,
    opponentName: record.accepterName,
    opponentCarTier: record.accepterCarTier,
    betAmount: record.betAmount,
    winnerId: record.winnerId,
  };
}

/** Every response goes through here specifically so no-cache headers can never be forgotten on a
 * new branch — a WebView/CDN that caches an empty "no open races" GET would look identical to the
 * real Netlify Blobs eventual-consistency lag this file also fixes below (see the getStore() call
 * in the default export), so both are worth closing at once. */
const NO_CACHE_HEADERS = {
  'content-type': 'application/json',
  'cache-control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  pragma: 'no-cache',
  expires: '0',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: NO_CACHE_HEADERS,
  });
}

/** GET ?league=street — every still-open, non-stale race in that league hosted by someone other
 * than the caller (you can't race yourself). Requires initData so "someone other than the
 * caller" is actually meaningful, not just a client-supplied id. */
async function handleGet(req: Request, races: ReturnType<typeof getStore>): Promise<Response> {
  const user = verifyInitData(req.headers.get('x-telegram-init-data') ?? '', BOT_TOKEN);
  if (!user) return jsonResponse({ error: 'invalid or missing Telegram initData' }, 401);

  const league = new URL(req.url).searchParams.get('league');
  if (!league) return jsonResponse({ error: 'league query param is required' }, 400);

  // Only open races live under the league prefix: a matched race moves to `done:<id>` and a
  // cancelled one is deleted, so this list is bounded by how many players are hosting right now
  // (one open race per host), not by how many races were ever played.
  const { blobs } = await races.list({ prefix: `${league}:` });
  const records = await Promise.all(
    blobs.map(async (blob) => ({ key: blob.key, record: (await races.get(blob.key, { type: 'json' })) as StoredRace | null })),
  );

  const now = Date.now();
  // Abandoned listings (host closed the app) are closed and refunded here, which also keeps the
  // prefix from filling up with them.
  const stale = records.filter(({ record }) => record?.status === 'open' && now - record.createdAt > RACE_STALE_MS);
  await Promise.all(stale.slice(0, 20).map(({ key }) => closeOpenRaceAndRefund(races, key)));

  const challenges = records
    .map(({ record }) => record)
    .filter((record): record is StoredRace => record !== null)
    .filter((record) => record.status === 'open')
    .filter((record) => now - record.createdAt <= RACE_STALE_MS)
    .filter((record) => record.hostId !== user.id)
    .map(toOpenChallengeFromHost);

  return jsonResponse({ challenges });
}

/** Every race is stored under `${league}:${id}` so browsing one league can `list({ prefix })`
 * instead of scanning every race that has ever been hosted across all four leagues. */
function raceKey(league: LeagueId, id: string): string {
  return `${league}:${id}`;
}

/** Where a matched race moves to, outside every league prefix: the host still reads it by id
 * (status poll), but browsing never lists it again. */
function doneKey(id: string): string {
  return `done:${id}`;
}

interface HostBody {
  action: 'host';
  initData?: unknown;
  betAmount?: unknown;
  carTier?: unknown;
}
interface StatusBody {
  action: 'status';
  initData?: unknown;
  matchId?: unknown;
}
interface AcceptBody {
  action: 'accept';
  initData?: unknown;
  matchId?: unknown;
  carTier?: unknown;
}
interface CancelBody {
  action: 'cancel';
  initData?: unknown;
  matchId?: unknown;
}
type PostBody = HostBody | StatusBody | AcceptBody | CancelBody;

/** Escrow for a hosted race: the host's bet is taken when the race is listed, the accepter's
 * when they accept, and the winner is paid in the same request that decides the race — so a
 * bet can never be skipped and a payout or racesWon can never be self-reported. */
const betLabel = (opponentName: string) => `Auto-Drag — Bet (vs ${opponentName})`;


/** Returns a still-open race's bet to its host and closes the race. Only succeeds (and only
 * refunds) if the race was still 'open' at the moment of the CAS write, so it can never refund a
 * race that was just matched. */
async function closeOpenRaceAndRefund(races: ReturnType<typeof getStore>, key: string): Promise<boolean> {
  for (let attempt = 0; attempt < MAX_WRITE_RETRIES; attempt++) {
    const existing = await races.getWithMetadata(key, { type: 'json' });
    if (!existing) return false;
    const record = existing.data as StoredRace;
    if (record.status !== 'open') return false;
    const result = await races.setJSON(key, { ...record, status: 'cancelled' }, { onlyIfMatch: existing.etag });
    if (!result.modified) continue;
    // Closed for good — drop it so the league listing doesn't keep reading it.
    await races.delete(key);
    await updateSave(record.hostId, (save, now) => {
      if (!save) return { error: 'no save', status: 404 };
      applyNeon(save, record.betAmount, 'Auto-Drag — Bet Refund', now);
      if (save.activeHostedRace?.key === key) save.activeHostedRace = null;
      return { record: save, result: null };
    });
    return true;
  }
  return false;
}

async function handleHost(
  user: { id: string; firstName: string },
  body: HostBody,
  races: ReturnType<typeof getStore>,
): Promise<Response> {
  const betAmount = typeof body.betAmount === 'number' ? body.betAmount : NaN;
  if (!(AUTO_DRAG.BET_TIERS as readonly number[]).includes(betAmount)) {
    return jsonResponse({ error: 'Invalid bet.' }, 400);
  }

  // One open race per host: hosting again closes (and refunds) the previous listing.
  const before = await readSave(user.id);
  if (before?.activeHostedRace?.key) await closeOpenRaceAndRefund(races, before.activeHostedRace.key);

  const id = randomUUID();
  let league: LeagueId = 'street';
  let key = '';
  const debit = await updateSave(user.id, (save, now) => {
    if (!save) return { error: 'No save on file yet — try again in a moment.', status: 404 };
    if ((save.neon ?? 0) < betAmount) return { error: 'Not enough NEON.', status: 402 };
    league = getLeagueForTier(save.carTier ?? 1).id;
    key = raceKey(league, id);
    applyNeon(save, -betAmount, 'Auto-Drag — Bet (hosted race)', now);
    save.activeHostedRace = { key, betAmount };
    return { record: save, result: save.carTier ?? 1 };
  });
  if (!debit.ok) return jsonResponse({ error: debit.error }, debit.status);

  const record: StoredRace = {
    id,
    league,
    status: 'open',
    hostId: user.id,
    hostName: user.firstName,
    hostCarTier: debit.result,
    betAmount,
    createdAt: Date.now(),
  };
  await races.setJSON(key, record);
  return jsonResponse({ matchId: record.id, player: toPlayerPayload(debit.record) });
}

/** matchId alone doesn't say which league prefix a race was stored under, so every lookup by id
 * (status/accept/cancel) has to check all four leagues rather than one direct `get`. */
async function findRaceById(
  races: ReturnType<typeof getStore>,
  matchId: string,
): Promise<{ key: string; record: StoredRace } | null> {
  const keys = [...(['street', 'pro', 'elite', 'legend'] as LeagueId[]).map((league) => raceKey(league, matchId)), doneKey(matchId)];
  for (const key of keys) {
    const record = (await races.get(key, { type: 'json' })) as StoredRace | null;
    if (record) return { key, record };
  }
  return null;
}

async function handleStatus(
  user: { id: string },
  body: StatusBody,
  races: ReturnType<typeof getStore>,
): Promise<Response> {
  const matchId = typeof body.matchId === 'string' ? body.matchId : '';
  if (!matchId) return jsonResponse({ error: 'matchId is required' }, 400);

  const found = await findRaceById(races, matchId);
  if (!found) return jsonResponse({ status: 'not_found' });
  if (found.record.hostId !== user.id) {
    return jsonResponse({ error: 'Only the host can poll this race.' }, 403);
  }

  if (found.record.status === 'open' && Date.now() - found.record.createdAt > RACE_STALE_MS) {
    await closeOpenRaceAndRefund(races, found.key);
    const save = await readSave(user.id);
    return jsonResponse({ status: 'cancelled', player: save ? toPlayerPayload(save) : null });
  }
  if (found.record.status === 'matched') {
    const save = await readSave(user.id);
    return jsonResponse({
      status: 'matched',
      opponent: toOpenChallengeFromAccepter(found.record),
      player: save ? toPlayerPayload(save) : null,
    });
  }
  return jsonResponse({ status: found.record.status });
}

async function handleAccept(
  user: { id: string; firstName: string },
  body: AcceptBody,
  races: ReturnType<typeof getStore>,
): Promise<Response> {
  const matchId = typeof body.matchId === 'string' ? body.matchId : '';
  if (!matchId) return jsonResponse({ error: 'matchId is required' }, 400);

  const found = await findRaceById(races, matchId);
  if (!found) return jsonResponse({ error: 'This match is no longer available.' }, 404);
  const race = found.record;
  if (race.hostId === user.id) return jsonResponse({ error: "You can't accept your own race." }, 400);
  if (race.status !== 'open' || Date.now() - race.createdAt > RACE_STALE_MS) {
    return jsonResponse({ error: 'This match is no longer available.' }, 409);
  }

  // Take the accepter's bet first; refunded below if the race slips away.
  let accepterCarTier = 1;
  const debit = await updateSave(user.id, (save, now) => {
    if (!save) return { error: 'No save on file yet — try again in a moment.', status: 404 };
    if ((save.neon ?? 0) < race.betAmount) return { error: 'Not enough NEON.', status: 402 };
    accepterCarTier = save.carTier ?? 1;
    applyNeon(save, -race.betAmount, betLabel(race.hostName), now);
    return { record: save, result: null };
  });
  if (!debit.ok) return jsonResponse({ error: debit.error }, debit.status);

  let matched: StoredRace | null = null;
  for (let attempt = 0; attempt < MAX_WRITE_RETRIES && !matched; attempt++) {
    const existing = await races.getWithMetadata(found.key, { type: 'json' });
    if (!existing) break;
    const current = existing.data as StoredRace;
    if (current.status !== 'open') break;

    const hostPower = getStatPower(getCarStats(current.hostCarTier, []));
    const accepterPower = getStatPower(getCarStats(accepterCarTier, []));
    let hostScore = hostPower + Math.random() * 100;
    const accepterScore = accepterPower + Math.random() * 100;
    if (hostScore === accepterScore) hostScore += 1;
    const winnerId = hostScore > accepterScore ? current.hostId : user.id;

    const updated: StoredRace = {
      ...current,
      status: 'matched',
      accepterId: user.id,
      accepterName: user.firstName,
      accepterCarTier,
      winnerId,
    };
    const result = await races.setJSON(found.key, updated, { onlyIfMatch: existing.etag });
    if (result.modified) matched = updated;
  }

  if (!matched) {
    await updateSave(user.id, (save, now) => {
      if (!save) return { error: 'no save', status: 404 };
      applyNeon(save, race.betAmount, 'Auto-Drag — Bet Refund', now);
      return { record: save, result: null };
    });
    return jsonResponse({ error: 'This match is no longer available.' }, 409);
  }

  // Move the finished race out of the league listing (the host's status poll finds it by id).
  await races.setJSON(doneKey(matched.id), matched);
  await races.delete(found.key);

  const winnerId = matched.winnerId!;
  const payout = getRacePayout(matched.betAmount, 'player');
  const winnerOpponentName = winnerId === matched.hostId ? user.firstName : matched.hostName;
  const winnerName = winnerId === matched.hostId ? matched.hostName : user.firstName;
  const credited = await updateSave<number>(winnerId, (save, now) => {
    if (!save) return { error: 'no save', status: 404 };
    applyNeon(save, payout, `Auto-Drag — Win (vs ${winnerOpponentName})`, now);
    save.racesWon = (typeof save.racesWon === 'number' ? save.racesWon : 0) + 1;
    if (save.activeHostedRace?.key === found.key) save.activeHostedRace = null;
    return { record: save, result: save.racesWon as number };
  });
  // The leaderboard is updated right where the win is counted.
  if (credited.ok) {
    const wallet = credited.record.walletAddress;
    await recordWin(
      { id: winnerId, name: winnerName, walletAddress: typeof wallet === 'string' && wallet ? wallet : null },
      credited.result,
    );
  }
  if (winnerId !== matched.hostId) {
    await updateSave(matched.hostId, (save) => {
      if (!save || save.activeHostedRace?.key !== found.key) return { error: 'nothing to clear', status: 200 };
      save.activeHostedRace = null;
      return { record: save, result: null };
    });
  }

  const save = await readSave(user.id);
  return jsonResponse({
    opponent: toOpenChallengeFromHost(matched),
    player: save ? toPlayerPayload(save) : null,
  });
}

async function handleCancel(
  user: { id: string },
  body: CancelBody,
  races: ReturnType<typeof getStore>,
): Promise<Response> {
  const matchId = typeof body.matchId === 'string' ? body.matchId : '';
  if (!matchId) return jsonResponse({ error: 'matchId is required' }, 400);

  const found = await findRaceById(races, matchId);
  if (!found) return jsonResponse({ ok: true }); // already gone — nothing to cancel
  if (found.record.hostId !== user.id) {
    return jsonResponse({ error: 'Only the host can cancel this race.' }, 403);
  }

  await closeOpenRaceAndRefund(races, found.key);
  const save = await readSave(user.id);
  return jsonResponse({ ok: true, player: save ? toPlayerPayload(save) : null });
}

async function handlePost(req: Request, races: ReturnType<typeof getStore>): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'invalid JSON body' }, 400);
  }

  const payload = body as Partial<PostBody> | null;
  const user = verifyInitData(extractInitData(req, payload), BOT_TOKEN);
  if (!user) return jsonResponse({ error: 'invalid or missing Telegram initData' }, 401);

  switch (payload?.action) {
    case 'host':
      return handleHost(user, payload as HostBody, races);
    case 'status':
      return handleStatus(user, payload as StatusBody, races);
    case 'accept':
      return handleAccept(user, payload as AcceptBody, races);
    case 'cancel':
      return handleCancel(user, payload as CancelBody, races);
    default:
      return jsonResponse({ error: 'action must be one of: host, status, accept, cancel' }, 400);
  }
}

export default async (req: Request) => {
  try {
  // 'strong' consistency trades a little latency for always reading the very latest write,
  // regardless of which region/instance served it — required here because a lobby browse is a
  // one-shot read with nothing to retry it (unlike sync.mts's save data, re-polled every 2s):
  // under the default 'eventual' mode, another player's just-hosted race could genuinely be
  // invisible to a GET landing on a different edge/region moments later, which is exactly the
  // "can't find races other players hosted" symptom this fixes.
  const races = getStore({ name: 'matchmaking-races', consistency: 'strong' });

  if (req.method === 'GET') return handleGet(req, races);
  if (req.method === 'POST') return handlePost(req, races);
  return new Response('Method Not Allowed', { status: 405 });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message || String(e), stack: e.stack }), { status: 500 });
  }
};

export const config = {
  path: '/api/matchmaking',
};
