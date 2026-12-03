import { randomUUID } from 'node:crypto';
import { extractInitData, verifyInitData } from './_shared/verifyInitData';
import { applyNeon, jsonResponse, toPlayerPayload, updateSave, type Mutation, type SaveRecord } from './_shared/saves';
import { SMUGGLERS_RUN } from '../../src/game/config/economy';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

interface ActiveRun {
  runId: string;
  /** Sectors cleared so far; the next resolve must be for sector cleared + 1. */
  cleared: number;
  multiplier: number;
  fee: number;
}

/** Smuggler's Run, entirely server-side: the entry fee is taken here, every sector is rolled
 * here, and the payout is computed from the server's own record of the run. The run lives in the
 * save's server-only `activeSmugglersRun` field. */
export default async (req: Request) => {
  try {
    if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
    let body: any;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: 'invalid JSON' }, 400);
    }
    const user = verifyInitData(extractInitData(req, body), BOT_TOKEN);
    if (!user) return jsonResponse({ error: 'invalid or missing initData' }, 401);

    const action = body?.action;
    const fail = (error: string, status = 400) => ({ error, status });

    const outcome = await updateSave(user.id, (record: SaveRecord | null, now): Mutation<unknown> => {
      if (!record) return fail('Player state not found', 404);
      const run = record.activeSmugglersRun as ActiveRun | null | undefined;

      if (action === 'start') {
        const fee = SMUGGLERS_RUN.ENTRY_FEE_NEON;
        if ((record.neon ?? 0) < fee) return fail('INSUFFICIENT NEON', 402);
        applyNeon(record, -fee, "Smuggler's Run — Entry Fee", now);
        const newRun: ActiveRun = { runId: randomUUID(), cleared: 0, multiplier: 1, fee };
        record.activeSmugglersRun = newRun;
        return { record, result: { runId: newRun.runId } };
      }

      if (action === 'resolve-sector') {
        if (!run || run.runId !== body.runId) return fail('invalid run');
        const sectorNumber = typeof body.sectorNumber === 'number' ? body.sectorNumber : -1;
        if (sectorNumber !== run.cleared + 1) return fail('invalid sector');
        const sector = SMUGGLERS_RUN.SECTORS[sectorNumber - 1];
        if (!sector) return fail('invalid sector');
        const success = Math.random() < sector.successChance;
        record.activeSmugglersRun = success
          ? { ...run, cleared: sectorNumber, multiplier: sector.rewardMultiplier }
          : null;
        return { record, result: { success } };
      }

      if (action === 'cash-out') {
        if (!run || run.runId !== body.runId) return fail('invalid run');
        if (run.cleared < 1) return fail('clear a sector first');
        const payout = Math.round(run.fee * run.multiplier);
        applyNeon(record, payout, "Smuggler's Run — Cash Out", now);
        record.activeSmugglersRun = null;
        return { record, result: { finalMultiplier: run.multiplier, payout } };
      }

      return fail('unknown action');
    });

    if (!outcome.ok) {
      return jsonResponse(
        { error: outcome.error, player: outcome.record ? toPlayerPayload(outcome.record) : null },
        outcome.status,
      );
    }
    return jsonResponse({ ...(outcome.result as object), player: toPlayerPayload(outcome.record) });
  } catch (e: any) {
    console.error('[smugglers-run.mts]', e);
    return jsonResponse({ error: 'internal error' }, 500);
  }
};

export const config = {
  path: '/api/smugglers-run',
};
