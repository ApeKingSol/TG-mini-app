/**
 * Mixpanel analytics for the game.
 *
 * - Events are queued and sent in batches (every few seconds, and with `sendBeacon` when the app
 *   is backgrounded — Telegram's WebView can suspend JS the moment the player leaves, so a
 *   plain timer alone would lose the tail of every session).
 * - Every event carries the player's Telegram id as `distinct_id`, a `$insert_id` so Mixpanel
 *   drops duplicates if a batch is retried, and the super properties below (build, platform,
 *   car tier, …) so any event can be broken down by them.
 * - `identifyPlayer` keeps a Mixpanel People profile per player (name, username, first seen,
 *   current car tier) so funnels and retention can be read per player.
 * - Nothing is sent without `VITE_ANALYTICS_TOKEN`, or outside Telegram (no Telegram user —
 *   local dev, or the page opened in a normal browser): those events would all land on one
 *   shared "anonymous" profile and pollute the real player data. They're logged to the console
 *   instead. Analytics never throws and never blocks gameplay.
 *
 * The full list of events, with what each one means, is `AnalyticsEvent` below. Endpoints
 * default to Mixpanel's EU residency (the project this game reports to); override with
 * `VITE_ANALYTICS_ENDPOINT` / `VITE_ANALYTICS_ENGAGE_ENDPOINT` if that ever changes.
 */

/** Every event the game sends. Grouped by what question it answers. */
export type AnalyticsEvent =
  // Session & onboarding — are players arriving, coming back, getting through the tutorial?
  | 'app_opened' // { is_new_player, start_param, offline_scrap }
  | 'screen_viewed' // { screen }
  | 'tutorial_completed' // { replay, skipped }
  | 'offline_earnings_collected' // { scrap, hit_cap }
  // Core loop — is the idle/merge loop being played?
  | 'scrap_tapped' // batched summary: { taps, crits, scrap }
  | 'upgrade_purchased' // { upgrade_id, owned, cost }
  | 'part_bought' // { cost }
  | 'parts_merged' // { level, crit }
  | 'part_installed' // { success }
  | 'car_upgraded' // { newTier }
  // Economy — where premium currency comes from and goes
  | 'neon_earned' // { amount, source }
  | 'neon_spent' // { amount, sink }
  | 'neon_exchanged' // { neon, scrap }
  // Retention hooks
  | 'daily_reward_claimed' // { day, scrap, neon }
  | 'syphon_claimed' // { neon }
  // Monetization — Telegram Stars funnel
  | 'shop_opened'
  | 'purchase_started' // { item }
  | 'purchase_completed' // { item }
  | 'purchase_failed' // { item, reason }
  | 'purchase_cancelled' // { item }
  // Game modes
  | 'race_started' // { bet, mode, win_chance }
  | 'race_played' // { result }
  | 'smugglers_started' // { fee }
  | 'smugglers_sector_cleared' // { sector }
  | 'smugglers_cashed_out' // { sector, payout }
  | 'smugglers_busted' // { sector }
  // Social & airdrop
  | 'referral_link_shared'
  | 'referral_link_copied'
  | 'referral_rewards_claimed' // { neon, scrap }
  | 'syndicate_created'
  | 'syndicate_joined'
  | 'syndicate_left'
  | 'siege_raid_started'
  | 'siege_reward_claimed'
  | 'quest_claimed' // { quest_id }
  | 'channel_subscription_checked' // { verified }
  | 'wallet_connected'; // { walletAddress }

type PropValue = string | number | boolean | null | undefined;
type Props = Record<string, PropValue>;

const TOKEN: string | undefined = import.meta.env.VITE_ANALYTICS_TOKEN;
const TRACK_ENDPOINT: string =
  (import.meta.env.VITE_ANALYTICS_ENDPOINT as string | undefined) ?? 'https://api-eu.mixpanel.com/track';
const ENGAGE_ENDPOINT: string =
  (import.meta.env.VITE_ANALYTICS_ENGAGE_ENDPOINT as string | undefined) ??
  'https://api-eu.mixpanel.com/engage';

const FLUSH_INTERVAL_MS = 5_000;
const MAX_BATCH = 50; // Mixpanel's /track batch limit

interface TelegramUser {
  id?: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
}

function telegram() {
  return (window as unknown as {
    Telegram?: {
      WebApp?: {
        platform?: string;
        version?: string;
        initDataUnsafe?: { user?: TelegramUser; start_param?: string };
      };
    };
  }).Telegram?.WebApp;
}

function telegramUserId(): string | null {
  const id = telegram()?.initDataUnsafe?.user?.id;
  return id ? String(id) : null;
}

const superProperties: Props = {
  build_id: typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev',
  platform: telegram()?.platform ?? 'web',
  tg_version: telegram()?.version ?? null,
};

/** Properties attached to every later event (e.g. the player's current car tier). */
export function setSuperProperties(props: Props): void {
  Object.assign(superProperties, props);
}

interface QueuedEvent {
  event: string;
  properties: Record<string, unknown>;
}

let queue: QueuedEvent[] = [];
let flushTimer: number | null = null;

function post(url: string, payload: unknown, useBeacon: boolean): void {
  const body = new URLSearchParams({ data: JSON.stringify(payload) }).toString();
  try {
    if (useBeacon && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/x-www-form-urlencoded' });
      if (navigator.sendBeacon(url, blob)) return;
    }
    void fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // analytics must never break the game
  }
}

/** Sends everything queued so far. `useBeacon` for the app-is-going-away path. */
export function flushAnalytics(useBeacon = false): void {
  if (flushTimer !== null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  flushTapSummary();
  if (!queue.length) return;
  const pending = queue;
  queue = [];
  if (!TOKEN) return;
  for (let i = 0; i < pending.length; i += MAX_BATCH) {
    post(TRACK_ENDPOINT, pending.slice(i, i + MAX_BATCH), useBeacon);
  }
}

function scheduleFlush(): void {
  if (flushTimer === null) flushTimer = window.setTimeout(() => flushAnalytics(false), FLUSH_INTERVAL_MS);
}

/** Records one event. Never throws. */
export function track(event: AnalyticsEvent, props: Props = {}): void {
  try {
    const userId = telegramUserId();
    if (!TOKEN || !userId) {
      console.log('[analytics]', event, props);
      return;
    }
    queue.push({
      event,
      properties: {
        ...superProperties,
        ...props,
        token: TOKEN,
        distinct_id: userId,
        time: Date.now(),
        $insert_id: crypto.randomUUID().replace(/-/g, ''),
      },
    });
    if (queue.length >= MAX_BATCH) flushAnalytics(false);
    else scheduleFlush();
  } catch {
    // analytics must never break the game
  }
}

// Scrap taps happen many times a second — one event per tap would drown everything else, so
// taps are summed and sent as one `scrap_tapped` per flush.
let tapSummary = { taps: 0, crits: 0, scrap: 0 };

export function recordTap(isCrit: boolean, scrap: number): void {
  tapSummary.taps += 1;
  if (isCrit) tapSummary.crits += 1;
  tapSummary.scrap += scrap;
  scheduleFlush();
}

function flushTapSummary(): void {
  if (!tapSummary.taps) return;
  const summary = tapSummary;
  tapSummary = { taps: 0, crits: 0, scrap: 0 };
  track('scrap_tapped', { taps: summary.taps, crits: summary.crits, scrap: Math.round(summary.scrap) });
}

/** Creates/updates this player's Mixpanel People profile. */
export function identifyPlayer(profile: Props = {}): void {
  const user = telegram()?.initDataUnsafe?.user;
  if (!TOKEN || !user?.id) return;
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ');
  post(
    ENGAGE_ENDPOINT,
    [
      {
        $token: TOKEN,
        $distinct_id: String(user.id),
        $set: {
          ...(name ? { $name: name } : {}),
          username: user.username ?? null,
          language: user.language_code ?? null,
          tg_premium: user.is_premium ?? false,
          platform: superProperties.platform,
          last_seen_build: superProperties.build_id,
          ...profile,
        },
      },
      {
        $token: TOKEN,
        $distinct_id: String(user.id),
        $set_once: { first_seen: new Date().toISOString() },
      },
    ],
    false,
  );
}

if (typeof window !== 'undefined') {
  // Telegram's WebView may never run another timer once the player leaves — send now.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushAnalytics(true);
  });
  window.addEventListener('pagehide', () => flushAnalytics(true));
}

// ---- Named helpers kept for existing call sites ----------------------------------------------

export function trackAppOpened(props: Props = {}): void {
  track('app_opened', { start_param: telegram()?.initDataUnsafe?.start_param ?? null, ...props });
}

export function trackWalletConnected(walletAddress: string): void {
  track('wallet_connected', { walletAddress });
}

export function trackCarUpgraded(newTier: number): void {
  track('car_upgraded', { newTier });
}

export function trackRacePlayed(result: 'win' | 'loss'): void {
  track('race_played', { result });
}
