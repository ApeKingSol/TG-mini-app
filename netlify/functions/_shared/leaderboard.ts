import { getStore } from '../../../server/mock-blobs';
import { getSavesStore } from './saves';

/** The racesWon leaderboard, kept as one ready-made record so reading it never depends on how
 * many players exist. It's updated where a win is counted (matchmaking.mts) and when a ranked
 * player changes wallet (sync.mts).
 *
 * - top: the TOP_SIZE players with the most wins (ties keep whoever got there first).
 * - counts: how many players have exactly N wins (N >= 1). A player's rank is 1 + the number of
 *   players with more wins, so any rank, inside the top or not, is one read of this record. */
export interface LeaderboardEntry {
  id: string;
  name: string;
  racesWon: number;
  walletAddress: string | null;
}

interface LeaderboardState {
  top: LeaderboardEntry[];
  counts: Record<string, number>;
  updatedAt: number;
}

const TOP_SIZE = 100;
const KEY = 'state';
const MAX_WRITE_RETRIES = 8;

function getLeaderboardStore() {
  return getStore({ name: 'leaderboard', consistency: 'strong' });
}

function sortTop(entries: LeaderboardEntry[]): LeaderboardEntry[] {
  // Array.prototype.sort is stable, so equal win counts keep their existing order.
  return [...entries].sort((a, b) => b.racesWon - a.racesWon).slice(0, TOP_SIZE);
}

/** One-time build from every save, for when the record doesn't exist yet (the first request
 * after this shipped). After that, nothing ever scans the saves again. */
async function rebuild(): Promise<LeaderboardState> {
  const saves = getSavesStore();
  const { blobs } = await saves.list();
  const entries: LeaderboardEntry[] = [];
  const counts: Record<string, number> = {};
  for (let i = 0; i < blobs.length; i += 100) {
    const batch = await Promise.all(
      blobs.slice(i, i + 100).map(async (blob) => ({ key: blob.key, data: await saves.get(blob.key, { type: 'json' }) })),
    );
    for (const { key, data } of batch) {
      const save = data as Record<string, any> | null;
      const wins = typeof save?.racesWon === 'number' ? Math.floor(save.racesWon) : 0;
      if (!save || wins <= 0) continue;
      counts[wins] = (counts[wins] ?? 0) + 1;
      entries.push({
        id: key,
        name: save.telegramFirstName || save.telegramUsername || `Runner #${key.slice(-4)}`,
        racesWon: wins,
        walletAddress: typeof save.walletAddress === 'string' && save.walletAddress ? save.walletAddress : null,
      });
    }
  }
  const state: LeaderboardState = { top: sortTop(entries), counts, updatedAt: Date.now() };
  // onlyIfNew: if two requests rebuild at once, the first write wins and the other is dropped.
  await getLeaderboardStore().setJSON(KEY, state, { onlyIfNew: true });
  return state;
}

export async function readLeaderboard(): Promise<LeaderboardState> {
  const state = (await getLeaderboardStore().get(KEY, { type: 'json' })) as LeaderboardState | null;
  return state ?? rebuild();
}

/** 1 + players with more wins; null for a player with no wins (not ranked). */
export function rankFor(state: LeaderboardState, wins: number): number | null {
  if (!Number.isFinite(wins) || wins <= 0) return null;
  let ahead = 0;
  for (const [count, players] of Object.entries(state.counts)) {
    if (Number(count) > wins) ahead += players;
  }
  return ahead + 1;
}

async function update(mutate: (state: LeaderboardState) => LeaderboardState | null): Promise<void> {
  const store = getLeaderboardStore();
  for (let attempt = 0; attempt < MAX_WRITE_RETRIES; attempt++) {
    let existing = await store.getWithMetadata(KEY, { type: 'json' });
    if (!existing) {
      await rebuild();
      existing = await store.getWithMetadata(KEY, { type: 'json' });
      if (!existing) continue;
    }
    const next = mutate(structuredClone(existing.data as LeaderboardState));
    if (!next) return;
    const result = await store.setJSON(KEY, { ...next, updatedAt: Date.now() }, { onlyIfMatch: existing.etag });
    if (result.modified) return;
    await new Promise((resolve) => setTimeout(resolve, 30 + Math.random() * 120));
  }
  console.warn('[leaderboard] update gave up after retries');
}

/** Call once after a win has been written to the winner's save, with their new total. */
export async function recordWin(entry: Omit<LeaderboardEntry, 'racesWon'>, newWins: number): Promise<void> {
  await update((state) => {
    const previous = newWins - 1;
    if (previous > 0) {
      state.counts[previous] = Math.max(0, (state.counts[previous] ?? 0) - 1);
      if (state.counts[previous] === 0) delete state.counts[previous];
    }
    state.counts[newWins] = (state.counts[newWins] ?? 0) + 1;
    const others = state.top.filter((e) => e.id !== entry.id);
    // Inserted after everyone already at this count, so earlier arrivals stay ahead on ties.
    const insertAt = others.findIndex((e) => e.racesWon < newWins);
    const row = { ...entry, racesWon: newWins };
    if (insertAt === -1) others.push(row);
    else others.splice(insertAt, 0, row);
    state.top = others.slice(0, TOP_SIZE);
    return state;
  });
}

/** Keeps a ranked player's wallet current (TON drops go to it). No-op for unranked players. */
export async function updateWallet(id: string, walletAddress: string | null): Promise<void> {
  await update((state) => {
    const entry = state.top.find((e) => e.id === id);
    if (!entry || entry.walletAddress === walletAddress) return null;
    entry.walletAddress = walletAddress;
    return state;
  });
}
