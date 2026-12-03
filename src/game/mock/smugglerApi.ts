import { postWithPlayer } from '../api/serverApi';

/** Smuggler's Run is decided entirely by netlify/functions/smugglers-run.mts: it takes the entry
 * fee, rolls every sector and pays out from its own record of the run. Each response's save
 * payload (the new $NEON balance) is applied by postWithPlayer. */
const ENDPOINT = '/api/smugglers-run';

export async function startConvoy(): Promise<{ runId: string }> {
  return postWithPlayer<{ runId: string }>(ENDPOINT, { action: 'start' });
}

export async function resolveSector(sectorNumber: number, runId: string): Promise<{ success: boolean }> {
  return postWithPlayer<{ success: boolean }>(ENDPOINT, { action: 'resolve-sector', runId, sectorNumber });
}

export async function cashOutConvoy(runId: string): Promise<{ finalMultiplier: number; payout: number }> {
  return postWithPlayer<{ finalMultiplier: number; payout: number }>(ENDPOINT, { action: 'cash-out', runId });
}
