import { beforeEach, describe, expect, it, vi } from 'vitest';
import { peek, resetBlobs, seed } from './helpers/memoryBlobs';
import { signInitData } from './helpers/initData';

// sync.mts reads the token when it's imported, so set it before any import below runs.
vi.hoisted(() => {
  process.env.TELEGRAM_BOT_TOKEN = '123456:TEST-bot-token';
});
vi.mock('../server/mock-blobs', async () => (await import('./helpers/memoryBlobs')).blobsModule);
vi.mock('../server/supabase', () => ({ supabase: null }));

const { default: sync } = await import('../netlify/functions/sync.mts');
const { ECONOMY } = await import('../src/game/config/economy');

const TOKEN = '123456:TEST-bot-token';
const PLAYER_ID = 42;
const initData = () => signInitData(TOKEN, { id: PLAYER_ID, first_name: 'Ada' });

function post(state: Record<string, unknown>, data: string = initData()) {
  return sync(
    new Request('http://x/api/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ initData: data, state }),
    }),
  );
}

beforeEach(() => resetBlobs());

describe('/api/sync auth', () => {
  it('refuses a push without valid initData', async () => {
    const res = await post({ lastSaved: Date.now(), neon: 5 }, 'mock');
    expect(res.status).toBe(401);
    expect(peek('game-saves', String(PLAYER_ID))).toBeUndefined();
  });

  it('refuses a GET without valid initData', async () => {
    const res = await sync(new Request('http://x/api/sync'));
    expect(res.status).toBe(401);
  });

  it('writes only the save of the user proven by initData', async () => {
    const res = await post({ lastSaved: Date.now(), id: '777', userId: '777' });
    expect(res.status).toBe(200);
    expect(peek('game-saves', '42')).toBeDefined();
    expect(peek('game-saves', '777')).toBeUndefined();
  });
});

describe('/api/sync refuses self-reported valuables', () => {
  it('a brand-new player cannot start with extra NEON, wins or a higher car', async () => {
    const res = await post({
      lastSaved: Date.now(),
      neon: 1_000_000,
      racesWon: 500,
      carTier: 20,
      validReferralsCount: 99,
      claimedQuests: ['win-10-races'],
      boostEndsAt: Date.now() + 1e9,
    });
    expect(res.status).toBe(200);
    const saved = peek('game-saves', '42');
    expect(saved.neon).toBe(ECONOMY.STARTING_NEON);
    expect(saved.racesWon).toBe(0);
    expect(saved.carTier).toBe(1);
    expect(saved.validReferralsCount).toBe(0);
    expect(saved.claimedQuests).toEqual([]);
    expect(saved.boostEndsAt).toBeNull();
  });

  it('an existing player keeps the server values for NEON and racesWon', async () => {
    const now = Date.now();
    seed('game-saves', '42', {
      neon: 120,
      racesWon: 3,
      carTier: 2,
      scrap: 500,
      lastSaved: now - 60_000,
      neonHistory: [],
    });
    const res = await post({ lastSaved: now, neon: 99_999, racesWon: 1000, carTier: 9, scrap: 500 });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.player.state.neon).toBe(120);
    expect(body.player.state.racesWon).toBe(3);
    expect(body.player.state.carTier).toBe(2);
    const saved = peek('game-saves', '42');
    expect(saved.neon).toBe(120);
    expect(saved.racesWon).toBe(3);
  });

  it('clamps Scrap the player could not have earned and reports the correction', async () => {
    const now = Date.now();
    seed('game-saves', '42', { scrap: 100, scrapPerSecond: 0.5, lastSaved: now - 10_000, neon: 50 });
    const res = await post({ lastSaved: now, scrap: 1e12 });
    const body = await res.json();
    expect(body.player.state.scrap).toBeLessThan(10_000);
    expect(body.player.corrected).toContain('scrap');
  });

  it('accepts honest Scrap within what was earned', async () => {
    const now = Date.now();
    seed('game-saves', '42', { scrap: 100, scrapPerSecond: 0.5, lastSaved: now - 10_000, neon: 50 });
    const res = await post({ lastSaved: now, scrap: 103 });
    const body = await res.json();
    expect(body.player.state.scrap).toBe(103);
    expect(body.player.corrected).not.toContain('scrap');
  });

  it('rejects a stale push (older than the stored save) with 409 and the stored state', async () => {
    const now = Date.now();
    seed('game-saves', '42', { neon: 80, lastSaved: now });
    const res = await post({ lastSaved: now - 1, neon: 5000 });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.player.state.neon).toBe(80);
  });

  it('requires a numeric lastSaved', async () => {
    const res = await post({ neon: 10 });
    expect(res.status).toBe(400);
  });

  it('never returns server-only bookkeeping to the client', async () => {
    const res = await post({ lastSaved: Date.now() });
    const body = await res.json();
    expect(body.player.state._srv).toBeUndefined();
    expect(body.player.state.activeSmugglersRun).toBeUndefined();
  });
});
