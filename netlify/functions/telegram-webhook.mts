import { getStore } from '../../server/mock-blobs';
import { answerPreCheckoutQuery, sendMessage } from './_shared/telegramBotApi';
import { applyNeon, createFreshRecord, updateSave } from './_shared/saves';
import { OVERCLOCK, MEGA_OVERCLOCK, NEON_PACKS } from '../../src/game/config/economy';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
/** Set this to the same value passed as `secret_token` when registering the webhook with
 * Telegram's `setWebhook` (see this file's own doc comment below for the exact call — this
 * project intentionally never calls setWebhook itself, only the account owner does). */
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;

const ITEM_PRICES_STARS: Record<string, number> = {
  ...Object.fromEntries(NEON_PACKS.map((pack) => [pack.id, pack.starsPrice])),
  overclock_24h: OVERCLOCK.STARS_PRICE,
  mega_overclock_72h: MEGA_OVERCLOCK.STARS_PRICE,
};

/** What each Stars item actually grants once paid — both tiers extend the same shared
 * `boostEndsAt` scrap-multiplier clock (see getBoostedScrapEarned in economy.ts), by however
 * many hours that specific tier is worth; only the Mega tier *additionally* extends
 * `megaBoostEndsAt`, which is what raises the AFK/offline cap while it's running (see
 * getEffectiveMaxOfflineSeconds in economy.ts) — a privilege the plain 24h tier never grants. */
const ITEM_GRANTS: Record<string, { boostHours?: number; alsoExtendsMegaOfflineCap?: boolean; neon?: number }> = {
  ...Object.fromEntries(NEON_PACKS.map((pack) => [pack.id, { neon: pack.neon }])),
  overclock_24h: { boostHours: OVERCLOCK.DURATION_HOURS, alsoExtendsMegaOfflineCap: false },
  mega_overclock_72h: {
    boostHours: MEGA_OVERCLOCK.DURATION_HOURS,
    alsoExtendsMegaOfflineCap: true,
  },
};

interface PreCheckoutQuery {
  id: string;
  currency: string;
  total_amount: number;
  invoice_payload: string;
}

interface SuccessfulPayment {
  currency: string;
  total_amount: number;
  invoice_payload: string;
  /** Telegram's own unique id for this specific charge — the idempotency key that stops a
   * redelivered webhook from granting the same purchase twice. */
  telegram_payment_charge_id: string;
}

interface TelegramUpdate {
  pre_checkout_query?: PreCheckoutQuery;
  message?: {
    from?: { id: number };
    text?: string;
    successful_payment?: SuccessfulPayment;
  };
}

interface InvoicePayload {
  item?: string;
  userId?: string;
}

function parsePayload(raw: string): InvoicePayload | null {
  try {
    return JSON.parse(raw) as InvoicePayload;
  } catch {
    return null;
  }
}

/** Telegram will not release the payment without an `ok` answer here, within 10 seconds of the
 * query arriving — this is the last chance to reject a charge before it actually happens (e.g.
 * a stale/tampered payload, or a price mismatch), not just a formality. */
async function handlePreCheckoutQuery(query: PreCheckoutQuery): Promise<void> {
  const payload = parsePayload(query.invoice_payload);
  const expectedPrice = payload?.item ? ITEM_PRICES_STARS[payload.item] : undefined;
  const valid =
    payload?.item !== undefined &&
    expectedPrice !== undefined &&
    expectedPrice === query.total_amount &&
    query.currency === 'XTR';

  await answerPreCheckoutQuery(
    BOT_TOKEN!,
    query.id,
    valid,
    valid ? undefined : 'This item is no longer available.',
  );
}

/** The only place in this entire project that actually grants an Overclock boost (either tier)
 * — everything upstream of this (create-invoice.mts, ShopScreen.tsx's openInvoice callback)
 * either sets up the purchase or just observes it; this function runs only once Telegram itself
 * has told us, via an authenticated webhook call, that a specific charge really happened. */
async function handleSuccessfulPayment(payment: SuccessfulPayment, payerId: number): Promise<void> {
  const payload = parsePayload(payment.invoice_payload);
  const grant = payload?.item ? ITEM_GRANTS[payload.item] : undefined;
  if (!grant) return; // unrecognized item, nothing to grant

  // Idempotency: Telegram redelivers an update if this endpoint doesn't ack fast enough, and a
  // naive "just extend boostEndsAt" would double- (or triple-, ...) grant on every redelivery of
  // the *same* charge. Reserving this charge id first, and bailing out if it was already
  // reserved, makes the grant below run at most once per real payment.
  const processedPayments = getStore({ name: 'processed-payments', consistency: 'strong' });
  const reserved = await processedPayments.set(
    payment.telegram_payment_charge_id,
    String(payerId),
    { onlyIfNew: true },
  );
  if (!reserved.modified) return; // this exact charge was already handled

  // Same compare-and-swap write (with retries) every other endpoint uses, so a sync push landing
  // at the same moment can't overwrite the purchase.
  const outcome = await updateSave(String(payerId), (current, now) => {
    // No save yet (paid before the first sync landed): start one, so the purchase isn't lost.
    // Its lastSaved stays 0 so the client's first push is accepted and merged into it — the
    // client keeps its own inventory etc., the server keeps the NEON and boosts granted here.
    const isNew = current === null;
    const record = current ?? createFreshRecord();
    const durationMs = (grant.boostHours ?? 0) * 60 * 60 * 1000;
    if (grant.boostHours) record.boostEndsAt = Math.max(now, record.boostEndsAt ?? 0) + durationMs;
    if (grant.alsoExtendsMegaOfflineCap) {
      record.megaBoostEndsAt = Math.max(now, record.megaBoostEndsAt ?? 0) + durationMs;
    }
    if (grant.neon) applyNeon(record, grant.neon, 'Purchased with Telegram Stars', now);
    // An existing save is stamped 10s ahead, so an open client's next push gets a 409 and adopts
    // the purchase instead of overwriting it.
    if (!isNew) record.lastSaved = now + 10_000;
    return { record, result: null };
  });

  if (!outcome.ok) {
    // Couldn't write (save kept changing under us). Release the charge id and fail the request:
    // Telegram redelivers an update that didn't get a 2xx, and the retry can then grant it.
    await processedPayments.delete(payment.telegram_payment_charge_id);
    throw new Error(`could not credit charge ${payment.telegram_payment_charge_id}: ${outcome.error}`);
  }
}

/**
 * Receives Telegram Bot API Update objects (https://core.telegram.org/bots/api#update) pushed
 * via webhook — the only place in this project that verifies a Stars payment actually happened
 * and grants what it paid for. Authenticated via the `X-Telegram-Bot-Api-Secret-Token` header
 * Telegram echoes back on every real call, set via `secret_token` when the webhook is
 * registered; without checking it, anyone who found this URL could POST a fake
 * `successful_payment` and grant themselves a free boost.
 *
 * This project's own standing rule is to never call `setWebhook`/`setChatMenuButton` itself —
 * only the account owner registers the bot's webhook. To wire this endpoint up for real, run
 * (with your own bot token and a secret you generate yourself):
 *
 *   curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
 *     -H "content-type: application/json" \
 *     -d '{
 *       "url": "https://<your-site>.netlify.app/api/telegram-webhook",
 *       "secret_token": "<the same value you set as TELEGRAM_WEBHOOK_SECRET in Netlify>",
 *       "allowed_updates": ["pre_checkout_query", "message"]
 *     }'
 *
 * and set `TELEGRAM_WEBHOOK_SECRET` as a Netlify environment variable to that same secret
 * (alongside the existing `TELEGRAM_BOT_TOKEN`) before that call — otherwise every real update
 * Telegram sends will be rejected as unauthorized by the check below.
 */
async function handleMessage(message: NonNullable<TelegramUpdate['message']>, reqUrl: string): Promise<void> {
  if (!message.from) return;

  if (message.successful_payment) {
    await handleSuccessfulPayment(message.successful_payment, message.from.id);
    return;
  }

  if (message.text && message.text.startsWith('/start')) {
    const parts = message.text.trim().split(/\s+/);
    const payload = parts.length > 1 ? parts[1] : '';

    // Register referral directly on the server if payload starts with ref_
    if (payload.startsWith('ref_')) {
      const referrerId = payload.replace('ref_', '');
      const inviteeId = String(message.from.id);
      
      if (referrerId !== inviteeId) {
        const saves = getStore({ name: 'game-saves', consistency: 'strong' });
        const referralLinks = getStore({ name: 'referral-links', consistency: 'strong' });
        
        const referrerSave = await saves.get(referrerId, { type: 'json' });
        if (referrerSave) {
          const link = { inviterId: referrerId, linkedAt: Date.now() };
          const result = await referralLinks.setJSON(inviteeId, link, { onlyIfNew: true });
          
          if (result.modified) {
            // Increment totalReferralsCount
            const existing = await saves.getWithMetadata(referrerId, { type: 'json' });
            if (existing && existing.data) {
              const record = existing.data as any;
              const updated = {
                ...record,
                totalReferralsCount: (record.totalReferralsCount || 0) + 1,
                lastSaved: Date.now() + 10000
              };
              await saves.setJSON(referrerId, updated, { onlyIfMatch: existing.etag });
            }
          }
        }
      }
    }

    const welcomeText = 'Welcome to Cyber-Garage! Build your rig, race The Streets, and stack $NEON before the airdrop.\n\nTap the button below to launch the game:';
    
    // We use web_app button using the exact host from the request
    const origin = new URL(reqUrl).origin;
    const webAppUrl = `${origin}${payload ? '?tgWebAppStartParam=' + payload : ''}`;

    await sendMessage(BOT_TOKEN!, message.from.id, welcomeText, {
      inline_keyboard: [[
        {
          text: "Launch Cyber-Garage 🏁",
          web_app: { url: webAppUrl }
        }
      ]]
    }).catch(err => console.error("Failed to send welcome message:", err));
  }
}

export default async (req: Request) => {
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  if (!BOT_TOKEN || !WEBHOOK_SECRET) {
    return new Response('server misconfigured', { status: 500 });
  }

  const secretHeader = req.headers.get('x-telegram-bot-api-secret-token');
  if (secretHeader !== WEBHOOK_SECRET) {
    return new Response('unauthorized', { status: 401 });
  }

  let update: TelegramUpdate;
  try {
    update = (await req.json()) as TelegramUpdate;
  } catch {
    return new Response('invalid JSON', { status: 400 });
  }

  try {
    if (update.pre_checkout_query) {
      await handlePreCheckoutQuery(update.pre_checkout_query);
    } else if (update.message) {
      await handleMessage(update.message, req.url);
    }
  } catch (err) {
    // A non-2xx makes Telegram deliver this update again later — used when a paid purchase
    // couldn't be credited yet (see handleSuccessfulPayment).
    console.error('[telegram-webhook]', err);
    return new Response('retry later', { status: 500 });
  }

  // Telegram only needs a 200 to consider this update delivered — always ack, even for update
  // types this endpoint doesn't act on, so it's never redelivered forever.
  return new Response('OK', { status: 200 });
};

export const config = {
  path: '/api/telegram-webhook',
};
