import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forceConflicts, peek, resetBlobs, seed } from './helpers/memoryBlobs';

vi.hoisted(() => {
  process.env.TELEGRAM_BOT_TOKEN = '123456:TEST-bot-token';
  process.env.TELEGRAM_WEBHOOK_SECRET = 'test-webhook-secret';
});
vi.mock('../server/mock-blobs', async () => (await import('./helpers/memoryBlobs')).blobsModule);
const botApi = vi.hoisted(() => ({
  answerPreCheckoutQuery: vi.fn(async () => undefined),
  sendMessage: vi.fn(async () => undefined),
}));
vi.mock('../netlify/functions/_shared/telegramBotApi', () => botApi);
vi.mock('../server/supabase', () => ({ supabase: null }));

const { default: webhook } = await import('../netlify/functions/telegram-webhook.mts');
const { default: sync } = await import('../netlify/functions/sync.mts');
const { signInitData } = await import('./helpers/initData');
const { OVERCLOCK, MEGA_OVERCLOCK } = await import('../src/game/config/economy');

const SECRET = 'test-webhook-secret';
const PAYER = 42;
const HOUR = 60 * 60 * 1000;

function send(update: unknown, secret: string | null = SECRET) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (secret !== null) headers['x-telegram-bot-api-secret-token'] = secret;
  return webhook(
    new Request('https://example.test/api/telegram-webhook', {
      method: 'POST',
      headers,
      body: JSON.stringify(update),
    }),
  );
}

function payment(item: string, chargeId: string, totalAmount = 0) {
  return {
    message: {
      from: { id: PAYER },
      successful_payment: {
        currency: 'XTR',
        total_amount: totalAmount,
        invoice_payload: JSON.stringify({ item, userId: String(PAYER) }),
        telegram_payment_charge_id: chargeId,
      },
    },
  };
}

function preCheckout(item: string, totalAmount: number, currency = 'XTR') {
  return {
    pre_checkout_query: {
      id: 'pcq-1',
      currency,
      total_amount: totalAmount,
      invoice_payload: JSON.stringify({ item, userId: String(PAYER) }),
    },
  };
}

beforeEach(() => {
  resetBlobs();
  botApi.answerPreCheckoutQuery.mockClear();
  botApi.sendMessage.mockClear();
});

describe('webhook authentication', () => {
  it('rejects calls without the secret header', async () => {
    seed('game-saves', String(PAYER), { neon: 0, lastSaved: 1 });
    const res = await send(payment('buy_neon_1000', 'ch-x'), null);
    expect(res.status).toBe(401);
    expect(peek('game-saves', String(PAYER)).neon).toBe(0);
  });

  it('rejects calls with a wrong secret', async () => {
    const res = await send(payment('buy_neon_1000', 'ch-x'), 'guess');
    expect(res.status).toBe(401);
  });

  it('only accepts POST', async () => {
    const res = await webhook(new Request('https://example.test/api/telegram-webhook'));
    expect(res.status).toBe(405);
  });

  it('acks malformed JSON with 400, not a crash', async () => {
    const res = await webhook(
      new Request('https://example.test/api/telegram-webhook', {
        method: 'POST',
        headers: { 'x-telegram-bot-api-secret-token': SECRET },
        body: '{not json',
      }),
    );
    expect(res.status).toBe(400);
  });
});

describe('pre-checkout', () => {
  it('approves a known item at its exact price in Stars', async () => {
    await send(preCheckout('buy_neon_200', 49));
    expect(botApi.answerPreCheckoutQuery).toHaveBeenCalledWith(expect.any(String), 'pcq-1', true, undefined);
  });

  it('the 1000 NEON pack is checked at 199 Stars, and the old 499 is declined', async () => {
    await send(preCheckout('buy_neon_1000', 199));
    await send(preCheckout('buy_neon_1000', 499));
    const answers = (botApi.answerPreCheckoutQuery.mock.calls as unknown[][]).map((call) => call[2]);
    expect(answers).toEqual([true, false]);
  });

  it('declines a price mismatch, a non-Stars currency and an unknown item', async () => {
    await send(preCheckout('buy_neon_1000', 1));
    await send(preCheckout('overclock_24h', OVERCLOCK.STARS_PRICE, 'USD'));
    await send(preCheckout('free_money', 1));
    for (const call of botApi.answerPreCheckoutQuery.mock.calls as unknown[][]) {
      expect(call[2]).toBe(false);
    }
    expect(botApi.answerPreCheckoutQuery).toHaveBeenCalledTimes(3);
  });
});

describe('successful payment', () => {
  it('credits a NEON pack once and logs it in the history', async () => {
    seed('game-saves', String(PAYER), { neon: 10, neonHistory: [], lastSaved: 1 });
    const res = await send(payment('buy_neon_200', 'charge-1'));
    expect(res.status).toBe(200);
    const saved = peek('game-saves', String(PAYER));
    expect(saved.neon).toBe(210);
    expect(saved.neonHistory[0]).toMatchObject({ amount: 200, label: 'Purchased with Telegram Stars' });
  });

  it('does not credit twice when Telegram redelivers the same charge', async () => {
    seed('game-saves', String(PAYER), { neon: 0, lastSaved: 1 });
    await send(payment('buy_neon_50', 'charge-dup'));
    await send(payment('buy_neon_50', 'charge-dup'));
    await send(payment('buy_neon_50', 'charge-dup'));
    expect(peek('game-saves', String(PAYER)).neon).toBe(50);
    expect(peek('processed-payments', 'charge-dup')).toBe(String(PAYER));
  });

  it('two different charges both count', async () => {
    seed('game-saves', String(PAYER), { neon: 0, lastSaved: 1 });
    await send(payment('buy_neon_50', 'charge-a'));
    await send(payment('buy_neon_50', 'charge-b'));
    expect(peek('game-saves', String(PAYER)).neon).toBe(100);
  });

  it('24h Overclock extends boostEndsAt only; the 72h tier also raises the offline cap', async () => {
    seed('game-saves', String(PAYER), { boostEndsAt: null, megaBoostEndsAt: null, lastSaved: 1 });
    const before = Date.now();
    await send(payment('overclock_24h', 'charge-oc'));
    let saved = peek('game-saves', String(PAYER));
    expect(saved.boostEndsAt).toBeGreaterThanOrEqual(before + OVERCLOCK.DURATION_HOURS * HOUR);
    expect(saved.megaBoostEndsAt).toBeNull();

    await send(payment('mega_overclock_72h', 'charge-mega'));
    saved = peek('game-saves', String(PAYER));
    // Stacks on top of the boost already running, not from "now".
    expect(saved.boostEndsAt).toBeGreaterThanOrEqual(
      before + (OVERCLOCK.DURATION_HOURS + MEGA_OVERCLOCK.DURATION_HOURS) * HOUR,
    );
    expect(saved.megaBoostEndsAt).toBeGreaterThanOrEqual(before + MEGA_OVERCLOCK.DURATION_HOURS * HOUR);
  });

  it('ignores an unknown item and does not burn its charge id', async () => {
    seed('game-saves', String(PAYER), { neon: 5, lastSaved: 1 });
    await send(payment('free_money', 'charge-unknown'));
    expect(peek('game-saves', String(PAYER)).neon).toBe(5);
    expect(peek('processed-payments', 'charge-unknown')).toBeUndefined();
  });

  it('a player with no save yet still gets the purchase, on a fresh save the first sync merges into', async () => {
    const res = await send(payment('buy_neon_200', 'charge-nosave'));
    expect(res.status).toBe(200);
    const saved = peek('game-saves', String(PAYER));
    expect(saved.neon).toBe(50 + 200); // starting NEON + the pack
    expect(saved.carTier).toBe(1);
    // lastSaved stays 0, so the client's first push is accepted rather than refused as stale.
    expect(saved.lastSaved).toBe(0);

    // The client's first sync: accepted, its own fields land, the purchased NEON stays.
    const inventory = [{ id: 'p1', level: 1 }, null, null, null, null, null, null, null];
    const pushed = await sync(
      new Request('http://x/api/sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          initData: signInitData('123456:TEST-bot-token', { id: PAYER, first_name: 'Ada' }),
          state: { lastSaved: Date.now(), neon: 50, inventory, hasCompletedTutorial: true },
        }),
      }),
    );
    expect(pushed.status).toBe(200);
    const merged = peek('game-saves', String(PAYER));
    expect(merged.neon).toBe(250);
    expect(merged.inventory).toEqual(inventory);
    expect(merged.hasCompletedTutorial).toBe(true);
  });

  it('if the save cannot be written, answers 500 and releases the charge so the redelivery credits it', async () => {
    seed('game-saves', String(PAYER), { neon: 0, lastSaved: 1 });
    forceConflicts('game-saves', 100); // every write attempt loses the race
    const failed = await send(payment('buy_neon_50', 'charge-busy'));
    expect(failed.status).toBe(500);
    expect(peek('game-saves', String(PAYER)).neon).toBe(0);
    expect(peek('processed-payments', 'charge-busy')).toBeUndefined();

    forceConflicts('game-saves', 0);
    const retried = await send(payment('buy_neon_50', 'charge-busy'));
    expect(retried.status).toBe(200);
    expect(peek('game-saves', String(PAYER)).neon).toBe(50);
  });

  it('pushes lastSaved ahead so an open client adopts the purchase instead of overwriting it', async () => {
    seed('game-saves', String(PAYER), { neon: 0, lastSaved: 1 });
    const before = Date.now();
    await send(payment('buy_neon_50', 'charge-ls'));
    expect(peek('game-saves', String(PAYER)).lastSaved).toBeGreaterThan(before);
  });
});
