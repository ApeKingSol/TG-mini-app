import { useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useGameStore } from '../game/store/GameStore';

const AUTO_DISMISS_MS = 4000;

export function OfflineEarningsToast() {
  const offlineEarnings = useGameStore((state) => state.offlineEarnings);
  // Whether the time away actually hit the AFK cap (ECONOMY.MAX_OFFLINE_SECONDS) — a snapshot
  // computed once by applyOfflineProgress() at the exact moment offlineEarnings was set, so
  // reading it here (while this toast is showing) reflects that same offline period, not
  // anything that's happened since. See PlayerState.lastOfflineCapacityRatio's doc comment.
  const lastOfflineCapacityRatio = useGameStore((state) => state.lastOfflineCapacityRatio);
  const dismiss = useGameStore((state) => state.dismissOfflineEarnings);

  useEffect(() => {
    if (offlineEarnings === null) return;
    const timer = window.setTimeout(dismiss, AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [offlineEarnings, dismiss]);

  return (
    <AnimatePresence>
      {offlineEarnings !== null && (
        <motion.div
          initial={{ opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -16 }}
          onClick={dismiss}
          className="panel-cut-sm fixed inset-x-4 top-4 z-50 cursor-pointer border border-neutral-700 bg-bg-panel px-4 py-3 text-center shadow-lg"
        >
          <p className="font-mono text-xs text-neutral-500">Earned while away</p>
          <p className="mt-1 font-display text-base font-semibold tabular-nums text-scrap">
            +{Math.floor(offlineEarnings).toLocaleString()} Scrap
          </p>
          {lastOfflineCapacityRatio >= 1 && (
            <p className="mt-1 text-xs font-medium text-amber">
              AFK cap reached — check in sooner to earn more
            </p>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
