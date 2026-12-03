import { jsonResponse } from './_shared/saves';
import { rankFor, readLeaderboard } from './_shared/leaderboard';

/** GET — the top 100 by racesWon, read from one stored record (see _shared/leaderboard.ts), so
 * the cost doesn't grow with the number of players. `?wins=N` also returns the rank a player
 * with N wins holds (pass your own server-owned racesWon), inside the top or not. */
export default async (req: Request) => {
  if (req.method !== 'GET') return new Response('Method Not Allowed', { status: 405 });
  try {
    const state = await readLeaderboard();
    const winsParam = new URL(req.url).searchParams.get('wins');
    const rankedPlayers = Object.values(state.counts).reduce((sum, n) => sum + n, 0);
    return jsonResponse({
      leaderboard: state.top,
      rankedPlayers,
      myRank: winsParam === null ? null : rankFor(state, Number(winsParam)),
      updatedAt: state.updatedAt,
    });
  } catch (err) {
    console.error('Error fetching leaderboard:', err);
    return jsonResponse({ error: 'Failed to load leaderboard' }, 500);
  }
};

export const config = {
  path: '/api/leaderboard',
};
