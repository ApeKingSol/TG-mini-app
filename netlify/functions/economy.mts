import { extractInitData, verifyInitData, type VerifiedTelegramUser } from './_shared/verifyInitData';
import {
  applyNeon,
  jsonResponse,
  toPlayerPayload,
  updateSave,
  withClientState,
  type Mutation,
  type SaveRecord,
} from './_shared/saves';
import { getStore } from '../../server/mock-blobs';
import {
  AUTO_DRAG,
  getRacePayout,
  DAILY_REWARD_STREAK_RESET_HOURS,
  ECONOMY,
  NEON_TO_SCRAP_RATE,
  QUESTS,
  getCarStats,
  getDailyRewardForStreak,
  getNeonSyphonReward,
  isDailyRewardClaimable,
  isNeonSyphonClaimable,
  isQuestComplete,
} from '../../src/game/config/economy';
import { CAR_TIERS, getCarTier, getUpgradeRequirement } from '../../src/game/config/carTiers';
import { ADMIN_TELEGRAM_ID } from '../../src/game/config/syncFields';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

/** Every action that creates or spends something of value and used to be decided on the client.
 * Each one: verifies initData, folds the client's current state in first (so Scrap earned since
 * the last sync counts), checks its own conditions against the server's copy of the save, and
 * applies the result in a single CAS write. The response's `player` is the save as the server
 * now holds it; `result` is what the UI needs to show. */
type ActionBody = { action?: unknown; state?: unknown; initData?: unknown; [key: string]: unknown };
type Action = (record: SaveRecord, body: ActionBody, now: number, ctx: ActionContext) => Mutation<unknown>;

interface ActionContext {
  user: VerifiedTelegramUser;
  inSyndicate: boolean;
}

const fail = (error: string, status = 400) => ({ error, status });
const num = (value: unknown, fallback = 0) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const dailyReward: Action = (record, _body, now) => {
  const lastClaim = record.lastDailyRewardClaim ?? null;
  if (!isDailyRewardClaimable(lastClaim, now)) return fail('Daily reward is not ready yet.', 409);
  const streakBroken =
    lastClaim !== null && now - lastClaim > DAILY_REWARD_STREAK_RESET_HOURS * 60 * 60 * 1000;
  const streak = lastClaim === null || streakBroken ? 1 : num(record.dailyRewardStreak) + 1;
  const reward = getDailyRewardForStreak(streak);
  record.dailyRewardStreak = streak;
  record.lastDailyRewardClaim = now;
  if (reward.scrap) record.scrap = num(record.scrap) + reward.scrap;
  if (reward.neon) applyNeon(record, reward.neon, `Daily Reward — Day ${reward.day}`, now);
  return { record, result: { reward } };
};

const neonSyphon: Action = (record, _body, now) => {
  if (!isNeonSyphonClaimable(record.lastNeonSyphonTime ?? null, now)) {
    return fail('Neon Syphon is still on cooldown.', 409);
  }
  const amount = getNeonSyphonReward(num(record.carTier, 1));
  record.lastNeonSyphonTime = now;
  applyNeon(record, amount, 'Neon Syphon — Passive Extraction', now);
  return { record, result: { amount } };
};

const exchange: Action = (record, body, now) => {
  const neonAmount = num(body.neonAmount, NaN);
  if (!Number.isInteger(neonAmount) || neonAmount <= 0) return fail('neonAmount must be a positive integer.');
  if (num(record.neon) < neonAmount) return fail('Not enough NEON.', 402);
  const scrap = neonAmount * NEON_TO_SCRAP_RATE;
  applyNeon(record, -neonAmount, `Exchange — ${neonAmount} NEON → Scrap`, now);
  record.scrap = num(record.scrap) + scrap;
  return { record, result: { neonAmount, scrap } };
};

const claimQuest: Action = (record, body, now, ctx) => {
  const questId = typeof body.questId === 'string' ? body.questId : '';
  const quest = QUESTS.find((q) => q.id === questId);
  if (!quest) return fail('Unknown quest.');
  const claimed: string[] = Array.isArray(record.claimedQuests) ? record.claimedQuests : [];
  if (claimed.includes(questId)) return fail('Quest already claimed.', 409);
  const complete = isQuestComplete(questId, {
    walletAddress: typeof record.walletAddress === 'string' && record.walletAddress ? record.walletAddress : null,
    carTier: num(record.carTier, 1),
    racesWon: num(record.racesWon),
    // Membership comes from the Syndicates backend, not from the save's syndicateId field.
    syndicateId: ctx.inSyndicate ? 'member' : null,
    validReferralsCount: num(record.validReferralsCount),
    hasJoinedChannel: record.hasJoinedChannel === true,
  });
  if (!complete) return fail('Quest is not complete yet.', 409);
  record.claimedQuests = [...claimed, questId];
  const neonReward = quest.neonReward ?? 0;
  const scrapReward = quest.scrapReward ?? 0;
  if (neonReward > 0) applyNeon(record, neonReward, `Airdrop Quest — ${quest.title}`, now);
  if (scrapReward > 0) record.scrap = num(record.scrap) + scrapReward;
  return { record, result: { questId, neonReward, scrapReward } };
};

function getStatPower(stats: { topSpeed: number; acceleration: number; handling: number }): number {
  return stats.topSpeed + stats.acceleration + stats.handling;
}

/** Auto-Drag against the AI Racer: the bet, the roll and the payout all happen here. Same roll
 * the client used to make (power + up to 100 of luck on each side). Bot wins don't count toward
 * racesWon — only Race vs Player does (see matchmaking.mts). */
const raceBot: Action = (record, body, now) => {
  const bet = num(body.bet, NaN);
  if (!(AUTO_DRAG.BET_TIERS as readonly number[]).includes(bet)) return fail('Invalid bet.');
  if (num(record.neon) < bet) return fail('Not enough NEON.', 402);
  applyNeon(record, -bet, 'Auto-Drag — Bet (bot)', now);

  const installs = Array.isArray(record.installedUpgrades) ? record.installedUpgrades : [];
  const playerPower = getStatPower(getCarStats(num(record.carTier, 1), installs));
  const botPower = AUTO_DRAG.BOT_RIVAL_BASE_STAT * 3 * AUTO_DRAG.BOT_RIVAL_STAT_MULTIPLIER;
  let playerScore = playerPower + Math.random() * 100;
  const botScore = botPower + Math.random() * 100;
  if (playerScore === botScore) playerScore += 1;
  const won = playerScore > botScore;

  let payout = 0;
  if (won) {
    payout = getRacePayout(bet, 'bot');
    applyNeon(record, payout, 'Auto-Drag — Win (bot)', now);
  }
  return { record, result: { won, payout, bet } };
};

/** Trade-in: the car must have the required installs (which the server only accepts when they
 * were paid for, see mergeClientState). */
const tradeIn: Action = (record) => {
  const carTier = num(record.carTier, 1);
  const installs = Array.isArray(record.installedUpgrades) ? record.installedUpgrades : [];
  if (installs.length < getUpgradeRequirement(carTier)) return fail('Car is not mastered yet.', 409);
  if (carTier >= CAR_TIERS.length) return fail('Already at the top tier.', 409);
  const newTier = carTier + 1;
  record.carTier = newTier;
  record.car = { ...(record.car ?? { id: 'starter-rustbucket' }), name: getCarTier(newTier).name };
  record.installedUpgrades = [];
  record.partsPurchased = 0;
  record.scrapPerSecond = num(record.scrapPerSecond, ECONOMY.STARTING_SCRAP_PER_SECOND) * (1 + ECONOMY.TRADE_IN_SCRAP_PER_SECOND_GROWTH);
  return { record, result: { newTier } };
};

/** Support/testing grants, for the single admin account only. */
const admin: Action = (record, body, now, ctx) => {
  if (ctx.user.id !== ADMIN_TELEGRAM_ID) return fail('Forbidden.', 403);
  const op = body.op;
  const amount = num(body.amount, NaN);
  if (op === 'grant-neon' || op === 'grant-scrap') {
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e12) return fail('Invalid amount.');
    if (op === 'grant-neon') applyNeon(record, amount, 'Admin Grant', now);
    else record.scrap = num(record.scrap) + amount;
    return { record, result: { op, amount } };
  }
  if (op === 'next-car' || op === 'prev-car') {
    const current = num(record.carTier, 1);
    const tier = op === 'next-car' ? Math.min(current + 1, CAR_TIERS.length) : Math.max(current - 1, 1);
    record.carTier = tier;
    record.car = { ...(record.car ?? { id: 'starter-rustbucket' }), name: getCarTier(tier).name };
    return { record, result: { op, tier } };
  }
  return fail('Unknown admin op.');
};

const ACTIONS: Record<string, Action> = {
  'daily-reward': dailyReward,
  'neon-syphon': neonSyphon,
  exchange,
  'claim-quest': claimQuest,
  'race-bot': raceBot,
  'trade-in': tradeIn,
  admin,
};

/** Admin only: credits $NEON straight into another player's save, looked up by their Telegram
 * user id. A grant, not a debit of the admin's own balance — the target's client picks the new
 * balance up on its next pull (useCloudSync), and the gift shows in their NEON history. */
async function adminSendNeon(user: VerifiedTelegramUser, body: ActionBody): Promise<Response> {
  if (user.id !== ADMIN_TELEGRAM_ID) return jsonResponse({ error: 'Forbidden.' }, 403);
  const targetId = typeof body.targetId === 'string' ? body.targetId.trim() : String(body.targetId ?? '').trim();
  if (!/^\d{3,20}$/.test(targetId)) return jsonResponse({ error: 'Enter a numeric Telegram ID.' }, 400);
  const amount = num(body.amount, NaN);
  if (!Number.isInteger(amount) || amount <= 0 || amount > 1e12) {
    return jsonResponse({ error: 'Amount must be a positive whole number.' }, 400);
  }
  const outcome = await updateSave(targetId, (record, now) => {
    if (!record) return fail('No player with that Telegram ID has opened the game yet.', 404);
    applyNeon(record, amount, 'Gift from Admin', now);
    return { record, result: { targetId, amount, newBalance: num(record.neon) } };
  });
  if (!outcome.ok) return jsonResponse({ error: outcome.error }, outcome.status);
  return jsonResponse({ result: outcome.result });
}

async function isInSyndicate(userId: string): Promise<boolean> {
  const membership = getStore({ name: 'syndicate-membership', consistency: 'strong' });
  const syndicateId = await membership.get(userId, { type: 'text' });
  return typeof syndicateId === 'string' && syndicateId.length > 0;
}

export default async (req: Request) => {
  try {
    if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
    let body: ActionBody;
    try {
      body = (await req.json()) as ActionBody;
    } catch {
      return jsonResponse({ error: 'invalid JSON body' }, 400);
    }
    const user = verifyInitData(extractInitData(req, body), BOT_TOKEN);
    if (!user) return jsonResponse({ error: 'invalid or missing Telegram initData' }, 401);

    const actionName = typeof body.action === 'string' ? body.action : '';
    // Writes someone else's save, so it can't go through the caller's own updateSave below.
    if (actionName === 'admin-send-neon') return await adminSendNeon(user, body);
    const action = ACTIONS[actionName];
    if (!action) return jsonResponse({ error: `unknown action: ${actionName}` }, 400);

    const ctx: ActionContext = {
      user,
      inSyndicate: actionName === 'claim-quest' && body.questId === 'join-syndicate' ? await isInSyndicate(user.id) : false,
    };

    const outcome = await updateSave(user.id, (current, now) => {
      const record = withClientState(current, body.state, now, user);
      if (!record) return fail('No save on file yet — try again in a moment.', 404);
      return action(record, body, now, ctx);
    });

    if (!outcome.ok) {
      return jsonResponse(
        { error: outcome.error, player: outcome.record ? toPlayerPayload(outcome.record) : null },
        outcome.status,
      );
    }
    return jsonResponse({ result: outcome.result, player: toPlayerPayload(outcome.record) });
  } catch (e: any) {
    console.error('[economy.mts]', e);
    return jsonResponse({ error: 'internal error' }, 500);
  }
};

export const config = {
  path: '/api/economy',
};
