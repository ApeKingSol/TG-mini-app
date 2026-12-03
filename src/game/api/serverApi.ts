import { WebApp } from '../../lib/telegram';
import type { ServerPlayerPayload } from '../config/syncFields';

/** Every endpoint that changes something of value (see netlify/functions/economy.mts and
 * friends) answers with `player`: the save as the server now holds it. This module posts to
 * those endpoints and hands that payload to the game store, so no screen ever credits or debits
 * $NEON (or racesWon, carTier, ...) on its own.
 *
 * The store registers itself here (instead of being imported) to keep GameStore.ts and this
 * module free of a circular import. */
type PlayerHandler = (payload: ServerPlayerPayload | null | undefined, source: 'action' | 'pull') => void;
let playerHandler: PlayerHandler = () => {};

export function registerPlayerHandler(handler: PlayerHandler) {
  playerHandler = handler;
}

export function applyPlayerPayload(payload: ServerPlayerPayload | null | undefined, source: 'action' | 'pull' = 'action') {
  playerHandler(payload, source);
}

type WithPlayer<T> = T & { player?: ServerPlayerPayload | null };

/** POSTs JSON with initData in the body, applies any `player` payload in the response (success
 * or failure — a refused action still returns the server's current numbers), and throws the
 * server's error message on a non-2xx status. */
export async function postWithPlayer<T>(
  url: string,
  body: Record<string, unknown>,
  options: { deferApply?: boolean } = {},
): Promise<WithPlayer<T>> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ initData: WebApp.initData, ...body }),
    cache: 'no-store',
  });
  let parsed: WithPlayer<T> & { error?: string } = {} as WithPlayer<T> & { error?: string };
  try {
    parsed = (await response.json()) as WithPlayer<T> & { error?: string };
  } catch {
    // Non-JSON error page — handled by the status check below.
  }
  // deferApply: the caller applies the payload itself later (a race result is shown only once
  // the race animation finishes) — but a refused request is applied right away.
  if (parsed?.player && (!options.deferApply || !response.ok)) applyPlayerPayload(parsed.player);
  if (!response.ok) throw new Error(parsed?.error || `Request failed (${response.status})`);
  return parsed;
}

export interface EconomyResponse<R> {
  result: R;
}

/** Calls one action of netlify/functions/economy.mts. `state` is the client's current save, so
 * Scrap earned and parts bought since the last sync count before the action runs. */
export function callEconomy<R>(
  action: string,
  state: unknown,
  extra: Record<string, unknown> = {},
  options: { deferApply?: boolean } = {},
) {
  return postWithPlayer<EconomyResponse<R>>('/api/economy', { action, state, ...extra }, options);
}
