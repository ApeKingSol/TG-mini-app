import { applyPlayerPayload } from '../api/serverApi';
import type { ServerPlayerPayload } from '../config/syncFields';
import { WebApp, isRunningInTelegram } from '../../lib/telegram';
import { supabase } from '../../lib/supabase';
import { getTelegramUserId, useGameStore, getSyncableState } from '../store/GameStore';

/**
 * Syndicate API surface — backed by netlify/functions/syndicates.mts (Netlify Blobs, keyed by
 * the Telegram user id proven via initData), the same real cross-device backend pattern as
 * useCloudSync.ts. A created Syndicate genuinely shows up in a later fetchSyndicates() call from
 * *any* device, a joined Syndicate's membersCount genuinely increments for everyone browsing it,
 * and membership genuinely survives switching devices — none of that was true of the old
 * localStorage-backed version this replaces. Function names/parameters/return shapes are
 * unchanged from that version on purpose, so SyndicateHub.tsx didn't need to change at all.
 */

/** One roster entry — `isLeader`/`isCoLeader` are derived server-side (see syndicates.mts's
 * toPublicSyndicate) from the Syndicate's own leaderId/coLeaderIds, never stored per-member, so
 * they can never disagree with those fields. */
export interface SyndicateMember {
  id: string;
  name: string;
  isLeader: boolean;
  isCoLeader: boolean;
}

export interface Syndicate {
  id: string;
  name: string;
  tag: string;
  membersCount: number;
  maxMembers: number;
  leaderId: string;
  /** Deputy leaders — can kick regular members, but not promote anyone or kick the Leader or
   * another Co-Leader. Promoted/demoted via promoteMember below (there's no demote yet). */
  coLeaderIds: string[];
  /** The full named roster, in the order members joined — backs SyndicateHub.tsx's member
   * list and its role badges/Promote/Kick buttons. */
  members: SyndicateMember[];
}

export interface Player {
  id: string;
  name: string;
}

const SYNDICATES_ENDPOINT = '/api/syndicates';

interface ErrorBody {
  error?: string;
}

/** Every real endpoint call funnels through here so the "explain what went wrong" behavior
 * (SyndicateHub.tsx uppercases and displays whatever message these Errors carry) is consistent
 * whether the failure was a validation error, a 401, or a malformed response. */
async function parseJsonOrThrow<T>(response: Response): Promise<T> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(response.ok ? 'Malformed response from server.' : 'Request failed.');
  }
  if (!response.ok) {
    const message = (body as ErrorBody)?.error;
    throw new Error(message || 'Request failed.');
  }
  return body as T;
}

function authHeaders(): HeadersInit {
  return { 'x-telegram-init-data': WebApp.initData };
}

/** Outside an actual Telegram client there's no initData to authenticate with, so — same
 * convention as useCloudSync.ts — writes fail with a clear, explainable error instead of
 * whatever a guaranteed-401 fetch would surface. Returns a *rejected Promise* rather than
 * throwing synchronously: every exported function here is typed as returning a Promise, and a
 * bare `.then()/.catch()` caller (e.g. RaceScreen.tsx's matchmaking calls) would never get the
 * chance to attach that `.catch()` if the call itself threw before returning anything. */
function requireTelegram(): Promise<never> {
  return Promise.reject(new Error('Open this from Telegram to use Syndicates.'));
}

/** Fetches every Syndicate that currently exists — a real, shared server browser, not a
 * per-device list. Outside an actual Telegram client there's no initData to authenticate a
 * request with, so this quietly resolves to `[]` (same convention as useCloudSync.ts) rather
 * than firing a request that can only ever 401. */
export function fetchSyndicates(): Promise<Syndicate[]> {
  if (!isRunningInTelegram()) return Promise.resolve([]);
  // `_t` busts any GET cache a Telegram WebView/mobile Safari/intermediate proxy might apply on
  // its own initiative — belt-and-suspenders alongside the server's own Cache-Control: no-store
  // (see syndicates.mts's NO_CACHE_HEADERS) and, more importantly, the store's 'strong'
  // consistency mode there, which is what actually guarantees a just-created Syndicate is visible
  // here rather than just guarding against caching.
  return fetch(`${SYNDICATES_ENDPOINT}?_t=${Date.now()}`, { headers: authHeaders(), cache: 'no-store' })
    .then((response) => parseJsonOrThrow<{ syndicates: Syndicate[] }>(response))
    .then((body) => body.syndicates);
}

/** Returns the current player's own Syndicate, or null if they aren't in one — this is what
 * SyndicateHub.tsx calls on mount to restore the 'active' dashboard after a reload, since
 * membership is real, server-persisted state (the same account opening the app on a different
 * device now sees the same answer, unlike the old localStorage-backed version). */
export function fetchMySyndicate(): Promise<Syndicate | null> {
  if (!isRunningInTelegram()) return Promise.resolve(null);
  return fetch(`${SYNDICATES_ENDPOINT}?mine=1&_t=${Date.now()}`, {
    headers: authHeaders(),
    cache: 'no-store',
  })
    .then((response) => parseJsonOrThrow<{ syndicate: Syndicate | null }>(response))
    .then((body) => body.syndicate);
}

/** Helper to forcefully save the GameStore to /api/sync and Supabase so the UI blocks until success */
async function forceSyncGameState(newSyndicateId: string | null): Promise<void> {
  const store = useGameStore.getState();
  store.setSyndicateId(newSyndicateId);
  
  const now = Date.now();
  const rawState = getSyncableState(useGameStore.getState());
  const syncPayloadState = {
    ...rawState,
    syndicateId: newSyndicateId,
    lastSaved: now,
  };

  useGameStore.setState({ syndicateId: newSyndicateId, lastSaved: now });

  if (supabase) {
    const userId = getTelegramUserId();
    if (userId) {
      const { error } = await supabase
        .from('profiles')
        .upsert({ id: userId, syndicate_id: newSyndicateId, updated_at: new Date(now).toISOString() }, { onConflict: 'id' });
      if (error) {
        console.warn('Supabase profile upsert warning:', error);
      }
    }
  }

  const response = await fetch('/api/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ initData: WebApp.initData, state: syncPayloadState }),
    cache: 'no-store',
  });
  
  const body = (await response.json().catch(() => ({}))) as { player?: ServerPlayerPayload };
  applyPlayerPayload(body.player);
  if (!response.ok) {
    throw new Error(`Failed to synchronize player save state: ${response.status} ${JSON.stringify(body)}`);
  }
}

/** Charters a brand-new Syndicate with the current player as its leader and sole member. The
 * server derives the leader's identity from validated initData, never from anything this
 * function sends — see netlify/functions/syndicates.mts's handleCreate. */
export async function createSyndicate(name: string, tag: string): Promise<Syndicate> {
  if (!isRunningInTelegram()) return requireTelegram();
  const response = await fetch(SYNDICATES_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ initData: WebApp.initData, action: 'create', name, tag }),
    cache: 'no-store',
  });
  // The server charges the charter fee and returns the updated save alongside the Syndicate.
  const { player, ...syndicate } = await parseJsonOrThrow<Syndicate & { player?: ServerPlayerPayload }>(response);
  applyPlayerPayload(player);
  await forceSyncGameState(syndicate.id);
  return syndicate;
}

/** Adds the current player to an existing Syndicate by id. The server checks capacity/membership
 * atomically (compare-and-swap against the Blobs entry's etag) so two players joining a
 * near-full Syndicate at the same instant can't both succeed past its cap. */
export async function joinSyndicate(syndicateId: string): Promise<Syndicate> {
  if (!isRunningInTelegram()) return requireTelegram();
  const response = await fetch(SYNDICATES_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ initData: WebApp.initData, action: 'join', syndicateId }),
    cache: 'no-store',
  });
  const syndicate = await parseJsonOrThrow<Syndicate>(response);
  await forceSyncGameState(syndicate.id);
  return syndicate;
}

/** Removes the current player from whichever Syndicate they're in. A no-op (not an error) if
 * they aren't in one, same as the previous localStorage-backed version. */
export async function leaveSyndicate(): Promise<void> {
  if (!isRunningInTelegram()) return requireTelegram();
  const response = await fetch(SYNDICATES_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ initData: WebApp.initData, action: 'leave' }),
    cache: 'no-store',
  });
  await parseJsonOrThrow<{ ok: true }>(response);
  await forceSyncGameState(null);
}

/** Promotes a regular member to Co-Leader. Server-enforced: only the Leader can call this
 * successfully — see netlify/functions/syndicates.mts's handlePromote for the exact rule and
 * error messages (which this surfaces as-is, via parseJsonOrThrow, for SyndicateHub.tsx to
 * display). */
export function promoteMember(targetUserId: string): Promise<Syndicate> {
  if (!isRunningInTelegram()) return requireTelegram();
  return fetch(SYNDICATES_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ initData: WebApp.initData, action: 'promote', targetUserId }),
    cache: 'no-store',
  }).then((response) => parseJsonOrThrow<Syndicate>(response));
}

/** Strips a Co-Leader back down to a regular member. Server-enforced: only the Leader can call
 * this successfully — see netlify/functions/syndicates.mts's handleDemote. There is no
 * corresponding action for a Co-Leader to demote themselves; they'd use leaveSyndicate for
 * that instead. */
export function demoteMember(targetUserId: string): Promise<Syndicate> {
  if (!isRunningInTelegram()) return requireTelegram();
  return fetch(SYNDICATES_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ initData: WebApp.initData, action: 'demote', targetUserId }),
    cache: 'no-store',
  }).then((response) => parseJsonOrThrow<Syndicate>(response));
}

/** Kicks another player from the current player's Syndicate. Server-enforced permissions: the
 * Leader can kick anyone but the Leader (i.e. themselves); a Co-Leader can only kick a regular
 * member — see handleKick in syndicates.mts. Resolves to the Syndicate's post-kick state, or
 * `null` in the edge case where kicking somehow emptied it (kicking someone else can never
 * actually do this, since the kicker themselves always remains a member — the null case is
 * only reachable in principle, not in practice). */
export function kickMember(targetUserId: string): Promise<Syndicate | null> {
  if (!isRunningInTelegram()) return requireTelegram();
  return fetch(SYNDICATES_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ initData: WebApp.initData, action: 'kick', targetUserId }),
    cache: 'no-store',
  }).then((response) => parseJsonOrThrow<{ ok: true; syndicate: Syndicate | null }>(response))
    .then((body) => body.syndicate);
}
