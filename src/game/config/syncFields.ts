import type { PlayerState } from '../types';

/** Which save fields the server is the source of truth for, and which it only sanity-checks.
 * Shared by netlify/functions/_shared/saves.ts (what /api/sync ignores or validates in a client
 * push) and the client store (what it adopts from every server response), so the two sides can
 * never disagree about who owns a field.
 *
 * SERVER_OWNED: never taken from a client push. Only server endpoints change these (economy,
 * smugglers-run, matchmaking, night-siege, referrals, syndicates, verify-channel and the Stars
 * webhook), and the client copies them from each response. Anything with real-world value
 * lives here: $NEON (airdrop/TGE), racesWon (TON leaderboard), carTier, referral counters,
 * claim cooldowns and paid boosts. */
export const SERVER_OWNED_KEYS = [
  'neon',
  'neonHistory',
  'carTier',
  'car',
  'racesWon',
  'claimedQuests',
  'dailyRewardStreak',
  'lastDailyRewardClaim',
  'lastNeonSyphonTime',
  'boostEndsAt',
  'megaBoostEndsAt',
  'unclaimedNeon',
  'unclaimedScrap',
  'validReferralsCount',
  'totalReferralsCount',
  'lastClaimedBossId',
  'hasJoinedChannel',
  'hasReceivedAdminScrapGrant',
] as const satisfies readonly (keyof PlayerState)[];

/** VALIDATED: the idle economy still runs on the client (every tap, merge and tick would
 * otherwise be a round trip), so the client proposes these and the server clamps them: Scrap
 * can't exceed what passive income, taps and server grants allow since the last save, purchases
 * must be paid for out of that Scrap, and stats can't exceed what the owned upgrades and
 * installs could produce. A clamped field is reported back so the client adopts the server's
 * number. */
export const VALIDATED_KEYS = [
  'scrap',
  'partsPurchased',
  'upgrades',
  'installedUpgrades',
  'scrapPerSecond',
  'scrapPerClick',
  'critChance',
  'critMultiplier',
  'maxEnergy',
  'energy',
] as const satisfies readonly (keyof PlayerState)[];

/** CLIENT: taken from the push as-is. None of these can be turned into $NEON, Scrap or rank on
 * their own: inventory parts only count once installed (which spends the server-side part
 * budget), and the wallet address only unlocks a one-time quest. */
export const CLIENT_KEYS = [
  'inventory',
  'lastEnergyRegenAt',
  'pendingCalibrationPart',
  'walletAddress',
  'syndicateId',
  'lastBossAttackTime',
  'hasCompletedTutorial',
  'telegramUsername',
  'lastSaved',
] as const satisfies readonly (keyof PlayerState)[];

export type ServerOwnedKey = (typeof SERVER_OWNED_KEYS)[number];
export type ValidatedKey = (typeof VALIDATED_KEYS)[number];

/** What every server endpoint that touches a save returns as `player`: the save as the server now
 * holds it, its revision (so an older response arriving late can't roll the client back), and
 * which validated fields the server last had to clamp. */
export interface ServerPlayerPayload {
  state: PlayerState;
  rev: number;
  corrected: ValidatedKey[];
  correctedRev: number;
}

/** The single admin account (support/testing grants). Checked server-side by
 * netlify/functions/economy.mts; the client uses it only to show the Admin Panel. */
export const ADMIN_TELEGRAM_ID = '8280101176';
