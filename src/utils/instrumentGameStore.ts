import { useGameStore } from '../game/store/GameStore';
import { getPartBuyCost } from '../game/config/economy';
import { identifyPlayer, recordTap, setSuperProperties, track } from './analytics';

type Store = ReturnType<typeof useGameStore.getState>;

/** Wires analytics onto the game store's own actions, once, at startup.
 *
 * Every gameplay action already goes through one store action (buy, merge, claim, …), so
 * tracking lives here — wrapping those actions — instead of being scattered through the
 * screens. GameStore.ts stays free of analytics calls, and this file is the one place that lists
 * what gameplay is measured. Each wrapper calls the original action unchanged and only reads
 * its result (and the state before/after) to describe what happened. */
export function instrumentGameStore(): void {
  const original = useGameStore.getState();
  const patch: Partial<Store> = {};

  patch.handleTap = () => {
    const result = original.handleTap();
    recordTap(result.isCrit, result.amount);
    return result;
  };

  patch.buyUpgrade = (id) => {
    const before = useGameStore.getState().upgrades.find((upgrade) => upgrade.id === id);
    const ok = original.buyUpgrade(id);
    if (ok && before) {
      track('upgrade_purchased', { upgrade_id: id, owned: before.owned + 1, cost: Math.round(before.cost) });
    }
    return ok;
  };

  patch.buyPart = () => {
    const { carTier, partsPurchased } = useGameStore.getState();
    const cost = getPartBuyCost(carTier, partsPurchased);
    const ok = original.buyPart();
    if (ok) track('part_bought', { cost: Math.round(cost) });
    return ok;
  };

  patch.mergeParts = (draggedIndex, targetIndex) => {
    const result = original.mergeParts(draggedIndex, targetIndex);
    if (result) track('parts_merged', { level: result.part.level, crit: result.isCrit });
    return result;
  };

  patch.completeCalibration = (success) => {
    original.completeCalibration(success);
    track('part_installed', { success });
  };

  patch.claimDailyReward = async () => {
    const tier = await original.claimDailyReward();
    if (tier) track('daily_reward_claimed', { day: tier.day, scrap: tier.scrap ?? 0, neon: tier.neon ?? 0 });
    return tier;
  };

  patch.exchangeNeonForScrap = async (neonAmount) => {
    const scrapBefore = useGameStore.getState().scrap;
    const ok = await original.exchangeNeonForScrap(neonAmount);
    if (ok) {
      track('neon_exchanged', { neon: neonAmount, scrap: Math.round(useGameStore.getState().scrap - scrapBefore) });
    }
    return ok;
  };

  patch.claimNeonSyphon = async () => {
    const granted = await original.claimNeonSyphon();
    if (granted !== null) track('syphon_claimed', { neon: granted });
    return granted;
  };

  patch.claimQuest = async (questId) => {
    const ok = await original.claimQuest(questId);
    if (ok) track('quest_claimed', { quest_id: questId });
    return ok;
  };

  patch.dismissOfflineEarnings = () => {
    const state = useGameStore.getState();
    if (state.offlineEarnings !== null) {
      track('offline_earnings_collected', {
        scrap: Math.floor(state.offlineEarnings),
        hit_cap: state.lastOfflineCapacityRatio >= 1,
      });
    }
    original.dismissOfflineEarnings();
  };

  useGameStore.setState(patch);

  // Every NEON movement, labelled by where it came from / went. $NEON only changes on the server
  // now, so movements are read off new neonHistory entries as server responses land (the label is
  // the same one the game shows in the player's NEON history, e.g. "Auto-Drag — Bet (bot)").
  // Entries older than this session are the existing history arriving with the first pull.
  const sessionStart = Date.now() - 5_000;
  const seenNeonEntries = new Set(useGameStore.getState().neonHistory.map((entry) => entry.id));
  useGameStore.subscribe((state, previous) => {
    if (state.neonHistory === previous.neonHistory) return;
    for (const entry of state.neonHistory) {
      if (seenNeonEntries.has(entry.id)) continue;
      seenNeonEntries.add(entry.id);
      if (entry.timestamp < sessionStart || entry.amount === 0) continue;
      if (entry.amount > 0) track('neon_earned', { amount: entry.amount, source: entry.label });
      else track('neon_spent', { amount: -entry.amount, sink: entry.label });
    }
  });

  // Keep the player's progress on every event and on their profile.
  let lastTier = useGameStore.getState().carTier;
  setSuperProperties({ car_tier: lastTier });
  identifyPlayer({ car_tier: lastTier });
  useGameStore.subscribe((state) => {
    if (state.carTier !== lastTier) {
      lastTier = state.carTier;
      setSuperProperties({ car_tier: lastTier });
      identifyPlayer({ car_tier: lastTier });
    }
  });
}
