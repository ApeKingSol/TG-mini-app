import { beforeEach, describe, expect, it, vi } from 'vitest';
import { peek, resetBlobs, seed } from './helpers/memoryBlobs';
import { signInitData } from './helpers/initData';
import { ADMIN_TELEGRAM_ID } from '../src/game/config/syncFields';

vi.hoisted(() => {
  process.env.TELEGRAM_BOT_TOKEN = '123456:TEST-bot-token';
});
vi.mock('../server/mock-blobs', async () => (await import('./helpers/memoryBlobs')).blobsModule);

const { default: economy } = await import('../netlify/functions/economy.mts');

const TOKEN = '123456:TEST-bot-token';
const ID = '42';

function call(action: string, extra: Record<string, unknown> = {}) {
  return economy(
    new Request('http://x/api/economy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ initData: signInitData(TOKEN, { id: 42, first_name: 'Ada' }), action, ...extra }),
    }),
  );
}

beforeEach(() => resetBlobs());

describe('/api/economy', () => {
  it('daily reward: Day 1 pays 500 Scrap, a second claim the same day is refused', async () => {
    seed('game-saves', ID, { scrap: 0, neon: 0, lastSaved: 1 });
    const first = await call('daily-reward');
    expect(first.status).toBe(200);
    expect((await first.json()).result.reward).toEqual({ day: 1, scrap: 500 });
    expect(peek('game-saves', ID).scrap).toBe(500);

    const second = await call('daily-reward');
    expect(second.status).toBe(409);
    expect(peek('game-saves', ID).scrap).toBe(500);
  });

  it('Neon Syphon pays by car tier once per 24h', async () => {
    seed('game-saves', ID, { neon: 0, carTier: 4, lastSaved: 1 });
    const res = await call('neon-syphon');
    expect((await res.json()).result.amount).toBe(3);
    expect(peek('game-saves', ID).neon).toBe(3);
    expect((await call('neon-syphon')).status).toBe(409);
  });

  it('AI Racer win pays the full bet × 2.6, no fee', async () => {
    // A Tier 20 car always outscores the AI Racer, so the roll is deterministic here.
    seed('game-saves', ID, { neon: 100, carTier: 20, installedUpgrades: [], lastSaved: 1 });
    const res = await call('race-bot', { bet: 50 });
    const body = await res.json();
    expect(body.result).toMatchObject({ won: true, payout: 130, bet: 50 });
    expect(peek('game-saves', ID).neon).toBe(100 - 50 + 130);
  });

  it('refuses bets outside the tiers and bets the player cannot afford', async () => {
    seed('game-saves', ID, { neon: 20, carTier: 1, lastSaved: 1 });
    expect((await call('race-bot', { bet: 11 })).status).toBe(400);
    expect((await call('race-bot', { bet: 25 })).status).toBe(402);
    expect(peek('game-saves', ID).neon).toBe(20);
  });

  it('admin grants are refused for anyone but the admin account', async () => {
    seed('game-saves', ID, { neon: 0, lastSaved: 1 });
    const res = await call('admin', { op: 'grant-neon', amount: 1000 });
    expect(res.status).toBe(403);
    expect(peek('game-saves', ID).neon).toBe(0);
  });

  it('admin NEON transfers are refused for anyone but the admin account', async () => {
    seed('game-saves', '777', { neon: 5, lastSaved: 1 });
    const res = await call('admin-send-neon', { targetId: '777', amount: 1000 });
    expect(res.status).toBe(403);
    expect(peek('game-saves', '777').neon).toBe(5);
  });

  it('the admin can send NEON to another player by Telegram ID', async () => {
    const asAdmin = (extra: Record<string, unknown>) =>
      economy(
        new Request('http://x/api/economy', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            initData: signInitData(TOKEN, { id: Number(ADMIN_TELEGRAM_ID), first_name: 'Admin' }),
            action: 'admin-send-neon',
            ...extra,
          }),
        }),
      );
    seed('game-saves', '777', { neon: 5, lastSaved: 1 });
    const res = await asAdmin({ targetId: '777', amount: 250 });
    expect(res.status).toBe(200);
    expect((await res.json()).result).toMatchObject({ targetId: '777', amount: 250, newBalance: 255 });
    expect(peek('game-saves', '777').neon).toBe(255);
    expect(peek('game-saves', '777').neonHistory[0]).toMatchObject({ label: 'Gift from Admin', amount: 250 });

    expect((await asAdmin({ targetId: '999', amount: 10 })).status).toBe(404);
    expect((await asAdmin({ targetId: 'abc', amount: 10 })).status).toBe(400);
    expect((await asAdmin({ targetId: '777', amount: -5 })).status).toBe(400);
  });
});
