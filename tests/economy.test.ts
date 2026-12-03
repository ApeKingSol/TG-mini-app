import { describe, expect, it } from 'vitest';
import {
  AUTO_DRAG,
  DAILY_REWARDS,
  ECONOMY,
  MAX_OFFLINE_HOURS,
  MEGA_OVERCLOCK,
  NEON_PACKS,
  OVERCLOCK,
  REFERRAL,
  SMUGGLERS_RUN,
  UPGRADE_BLUEPRINTS,
  getBoostedScrapEarned,
  getDailyRewardForStreak,
  getEffectiveMaxOfflineSeconds,
  getMaxAfkCapacityScrap,
  getNeonSyphonReward,
  getNightSiegeReward,
  getPartBasePrice,
  getPartBuyCost,
  getRacePayout,
  isDailyRewardClaimable,
  isNeonSyphonClaimable,
} from '../src/game/config/economy';

const HOUR = 60 * 60 * 1000;

describe('part prices', () => {
  it('Tier 1 starts at the base price and each tier multiplies it', () => {
    expect(getPartBasePrice(1)).toBe(ECONOMY.BUY_PART_COST_SCRAP);
    expect(getPartBasePrice(2)).toBeCloseTo(ECONOMY.BUY_PART_COST_SCRAP * ECONOMY.BUY_PART_COST_TIER_MULTIPLIER);
    expect(getPartBasePrice(5)).toBeCloseTo(
      ECONOMY.BUY_PART_COST_SCRAP * ECONOMY.BUY_PART_COST_TIER_MULTIPLIER ** 4,
    );
  });

  it('each purchase on the same car compounds the next price, floored', () => {
    expect(getPartBuyCost(1, 0)).toBe(15);
    expect(getPartBuyCost(1, 1)).toBe(Math.floor(15 * ECONOMY.PART_BUY_COST_MULTIPLIER));
    expect(getPartBuyCost(3, 10)).toBe(
      Math.floor(getPartBasePrice(3) * ECONOMY.PART_BUY_COST_MULTIPLIER ** 10),
    );
  });

  it('prices never go down as purchases or tiers grow', () => {
    for (let tier = 1; tier <= 20; tier++) {
      for (let n = 1; n < 64; n++) {
        expect(getPartBuyCost(tier, n)).toBeGreaterThanOrEqual(getPartBuyCost(tier, n - 1));
      }
      if (tier > 1) expect(getPartBuyCost(tier, 0)).toBeGreaterThan(getPartBuyCost(tier - 1, 0));
    }
  });
});

describe('Junkyard upgrades', () => {
  it('blueprint costs grow by UPGRADE_COST_MULTIPLIER per purchase', () => {
    // The server prices each purchase as round(baseCost * 1.15^k) — see saves.ts buildUpgrades.
    for (const blueprint of UPGRADE_BLUEPRINTS) {
      const first = Math.round(blueprint.baseCost * ECONOMY.UPGRADE_COST_MULTIPLIER ** 0);
      const tenth = Math.round(blueprint.baseCost * ECONOMY.UPGRADE_COST_MULTIPLIER ** 9);
      expect(first).toBe(blueprint.baseCost);
      expect(tenth).toBeGreaterThan(first * 3);
    }
  });
});

describe('NEON packs for Stars', () => {
  it('sells 50 / 200 / 1000 NEON for 15 / 49 / 199 Stars', () => {
    expect(NEON_PACKS.map((p) => [p.neon, p.starsPrice])).toEqual([
      [50, 15],
      [200, 49],
      [1000, 199],
    ]);
  });

  it('a bigger pack is always cheaper per NEON', () => {
    for (let i = 1; i < NEON_PACKS.length; i++) {
      const prev = NEON_PACKS[i - 1].starsPrice / NEON_PACKS[i - 1].neon;
      const curr = NEON_PACKS[i].starsPrice / NEON_PACKS[i].neon;
      expect(curr).toBeLessThan(prev);
    }
  });
});

describe('daily reward', () => {
  it('pays the table in order and cycles after Day 7', () => {
    expect(getDailyRewardForStreak(1)).toEqual({ day: 1, scrap: 500 });
    expect(getDailyRewardForStreak(7)).toEqual({ day: 7, neon: 25 });
    expect(getDailyRewardForStreak(8)).toEqual(DAILY_REWARDS[0]);
    expect(getDailyRewardForStreak(14)).toEqual(DAILY_REWARDS[6]);
    // A 0 or negative streak is treated as Day 1, never an out-of-range index.
    expect(getDailyRewardForStreak(0)).toEqual(DAILY_REWARDS[0]);
  });

  it('every day pays exactly one currency', () => {
    for (const tier of DAILY_REWARDS) {
      expect(Boolean(tier.scrap) !== Boolean(tier.neon)).toBe(true);
    }
  });

  it('opens 24h after the last claim', () => {
    const last = 1_000_000;
    expect(isDailyRewardClaimable(null, last)).toBe(true);
    expect(isDailyRewardClaimable(last, last + 24 * HOUR - 1)).toBe(false);
    expect(isDailyRewardClaimable(last, last + 24 * HOUR)).toBe(true);
  });
});

describe('Neon Syphon', () => {
  it('pays floor(1 + tier/2)', () => {
    expect(getNeonSyphonReward(1)).toBe(1);
    expect(getNeonSyphonReward(2)).toBe(2);
    expect(getNeonSyphonReward(20)).toBe(11);
  });

  it('has a 24h cooldown', () => {
    const last = 5_000_000;
    expect(isNeonSyphonClaimable(null, last)).toBe(true);
    expect(isNeonSyphonClaimable(last, last + 24 * HOUR - 1)).toBe(false);
    expect(isNeonSyphonClaimable(last, last + 24 * HOUR)).toBe(true);
  });
});

describe('races: no fee', () => {
  it('Race vs Player pays the whole pot (both bets)', () => {
    for (const bet of AUTO_DRAG.BET_TIERS) {
      expect(getRacePayout(bet, 'player')).toBe(bet * 2);
    }
  });

  it('AI Racer pays bet × 2.6 with nothing taken off', () => {
    expect(getRacePayout(10, 'bot')).toBe(26);
    expect(getRacePayout(25, 'bot')).toBe(65);
    expect(getRacePayout(50, 'bot')).toBe(130);
  });

  it('there is no fee or tax setting left in the race config', () => {
    const keys = Object.keys(AUTO_DRAG).join(' ').toUpperCase();
    expect(keys).not.toMatch(/TAX|FEE|RAKE|COMMISSION/);
  });
});

describe("Smuggler's Run", () => {
  it('cash-out pays entry × the sector multiplier', () => {
    const payouts = SMUGGLERS_RUN.SECTORS.map((s) => Math.round(SMUGGLERS_RUN.ENTRY_FEE_NEON * s.rewardMultiplier));
    expect(payouts).toEqual([23, 45, 75, 150]);
  });

  it('each deeper sector is riskier and pays more', () => {
    const sectors = SMUGGLERS_RUN.SECTORS;
    for (let i = 1; i < sectors.length; i++) {
      expect(sectors[i].successChance).toBeLessThan(sectors[i - 1].successChance);
      expect(sectors[i].rewardMultiplier).toBeGreaterThan(sectors[i - 1].rewardMultiplier);
    }
  });
});

describe('referrals and Night Siege', () => {
  it('referral milestone pays both sides the configured amounts at Tier 5', () => {
    expect(REFERRAL.MILESTONE_CAR_TIER).toBe(5);
    expect(REFERRAL.MILESTONE_NEON_REWARD).toBe(10);
    expect(REFERRAL.MILESTONE_SCRAP_REWARD).toBe(25_000);
    expect(REFERRAL.QUEST_REQUIRED_VALID_REFERRALS).toBe(3);
  });

  it('boss kill reward is tiered by role', () => {
    expect(getNightSiegeReward('leader')).toBe(250);
    expect(getNightSiegeReward('co-leader')).toBe(150);
    expect(getNightSiegeReward('member')).toBe(75);
  });
});

describe('offline income', () => {
  const now = 100 * HOUR;

  it('earns scrapPerSecond × seconds without a boost', () => {
    expect(getBoostedScrapEarned(2, now - HOUR, now, null)).toBeCloseTo(2 * 3600);
    expect(getBoostedScrapEarned(2, now, now, null)).toBe(0);
    expect(getBoostedScrapEarned(2, now + 1000, now, null)).toBe(0);
  });

  it('applies the Overclock multiplier only for the boosted part of the window', () => {
    const boostEndsAt = now - HOUR; // boost ran out an hour ago
    const earned = getBoostedScrapEarned(1, now - 2 * HOUR, now, boostEndsAt);
    expect(earned).toBeCloseTo(3600 * OVERCLOCK.SCRAP_PER_SECOND_MULTIPLIER + 3600);
  });

  it('caps time away at 12h, or 72h if Mega Overclock was running when the player left', () => {
    const lastSaved = now;
    expect(getEffectiveMaxOfflineSeconds(null, lastSaved)).toBe(MAX_OFFLINE_HOURS * 3600);
    expect(getEffectiveMaxOfflineSeconds(lastSaved - 1, lastSaved)).toBe(MAX_OFFLINE_HOURS * 3600);
    expect(getEffectiveMaxOfflineSeconds(lastSaved + 1, lastSaved)).toBe(
      MEGA_OVERCLOCK.EXTENDED_OFFLINE_HOURS * 3600,
    );
  });

  it('AFK storage capacity is 12h of income', () => {
    expect(getMaxAfkCapacityScrap(1)).toBe(12 * 3600);
    expect(getMaxAfkCapacityScrap(0.5)).toBe(6 * 3600);
  });
});
