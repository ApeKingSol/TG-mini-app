import { beforeEach, describe, expect, it, vi } from 'vitest';
import { peek, resetBlobs, seed } from './helpers/memoryBlobs';
import { signInitData } from './helpers/initData';

vi.hoisted(() => {
  process.env.TELEGRAM_BOT_TOKEN = '123456:TEST-bot-token';
});
vi.mock('../server/mock-blobs', async () => (await import('./helpers/memoryBlobs')).blobsModule);

const { default: syndicates } = await import('../netlify/functions/syndicates.mts');
const { SYNDICATE_CREATE_COST_NEON } = await import('../src/game/config/economy');

const ID = '42';

function create() {
  return syndicates(
    new Request('http://x/api/syndicates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        initData: signInitData('123456:TEST-bot-token', { id: 42, first_name: 'Ada' }),
        action: 'create',
        name: 'Night Crew',
        tag: 'NC',
      }),
    }),
  );
}

beforeEach(() => resetBlobs());

describe('creating a syndicate', () => {
  it('costs 10 000 NEON', () => {
    expect(SYNDICATE_CREATE_COST_NEON).toBe(10_000);
  });

  it('is refused with 9 999 NEON and charges nothing', async () => {
    seed('game-saves', ID, { neon: 9_999, lastSaved: 1 });
    const res = await create();
    expect(res.status).toBe(402);
    expect(peek('game-saves', ID).neon).toBe(9_999);
  });

  it('with enough NEON charges exactly 10 000 and logs it', async () => {
    seed('game-saves', ID, { neon: 12_000, neonHistory: [], lastSaved: 1 });
    const res = await create();
    expect(res.status).toBe(200);
    const saved = peek('game-saves', ID);
    expect(saved.neon).toBe(2_000);
    expect(saved.neonHistory[0]).toMatchObject({ amount: -10_000, label: 'Syndicate Charter' });
  });
});
