import { extractInitData, verifyInitData } from './_shared/verifyInitData';
import {
  isNewerClientState,
  jsonResponse,
  mergeClientState,
  readSave,
  toPlayerPayload,
  updateSave,
} from './_shared/saves';
import { supabase } from '../../server/supabase';
import { updateWallet } from './_shared/leaderboard';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

/** GET returns the caller's own save (or null if they've never synced); POST merges a client push
 * into it. Both are scoped strictly to the Telegram user id proven by initData.
 *
 * POST never takes a server-owned field ($NEON, racesWon, carTier, referral counters, claim
 * cooldowns, boosts — see SERVER_OWNED_KEYS in src/game/config/syncFields.ts) from the client:
 * those keep whatever the server already holds, and only server endpoints change them. Scrap,
 * purchases and stats are accepted only within what the player could have earned and paid for
 * since the last save (see mergeClientState in _shared/saves.ts). The response carries the save
 * as the server now holds it, so the client adopts the server's numbers. */
export default async (req: Request) => {
  try {
    if (req.method === 'GET') {
      const user = verifyInitData(req.headers.get('x-telegram-init-data') ?? '', BOT_TOKEN);
      if (!user) return jsonResponse({ error: 'invalid or missing Telegram initData' }, 401);

      const saved = await readSave(user.id);
      if (saved && (saved.syndicateId === undefined || saved.syndicateId === null) && supabase) {
        try {
          const { data } = await supabase.from('profiles').select('syndicate_id').eq('id', user.id).maybeSingle();
          if (data?.syndicate_id) saved.syndicateId = data.syndicate_id;
        } catch {}
      }
      if (!saved) return jsonResponse({ state: null, player: null });
      const player = toPlayerPayload(saved);
      return jsonResponse({ state: player.state, player });
    }

    if (req.method === 'POST') {
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return jsonResponse({ error: 'invalid JSON body' }, 400);
      }
      // initData travels inside the body (not just the header) because the "push on tab hide"
      // call goes through navigator.sendBeacon, which can't set custom headers.
      const payload = body as { initData?: unknown; state?: unknown } | null;
      const user = verifyInitData(extractInitData(req, payload), BOT_TOKEN);
      if (!user) return jsonResponse({ error: 'invalid or missing Telegram initData' }, 401);

      const state = payload?.state as Record<string, any> | undefined;
      if (!state || typeof state !== 'object' || typeof state.lastSaved !== 'number') {
        return jsonResponse({ error: 'body.state must include a numeric lastSaved' }, 400);
      }

      let walletBefore: string | null = null;
      const outcome = await updateSave(user.id, (current, now) => {
        walletBefore = current?.walletAddress ?? null;
        // Last-write-wins across devices: a push that isn't strictly newer than the stored save
        // is refused, and the caller adopts the stored one from the 409 body.
        if (!isNewerClientState(current, state)) {
          return { error: 'stale write rejected', status: 409 };
        }
        return { record: mergeClientState(current, state, now, user), result: null };
      });

      if (!outcome.ok) {
        const player = outcome.record ? toPlayerPayload(outcome.record) : null;
        return jsonResponse({ error: outcome.error, state: player?.state ?? null, player }, outcome.status);
      }

      // A ranked player who switched wallets: keep the leaderboard's copy current, since TON
      // drops go to that address. Rare, so this costs nothing on ordinary pushes.
      if ((outcome.record.racesWon ?? 0) > 0 && walletBefore !== (outcome.record.walletAddress ?? null)) {
        await updateWallet(user.id, outcome.record.walletAddress ?? null);
      }

      if (supabase) {
        const { error: upsertError } = await supabase.from('profiles').upsert(
          { id: user.id, syndicate_id: outcome.record.syndicateId ?? null, updated_at: new Date().toISOString() },
          { onConflict: 'id' },
        );
        if (upsertError) console.warn('[sync.mts] Supabase profile upsert warning:', upsertError);
      }

      return jsonResponse({ ok: true, player: toPlayerPayload(outcome.record) });
    }

    return new Response('Method Not Allowed', { status: 405 });
  } catch (e: any) {
    console.error('[sync.mts]', e);
    return jsonResponse({ error: 'internal error' }, 500);
  }
};

export const config = {
  path: '/api/sync',
};
