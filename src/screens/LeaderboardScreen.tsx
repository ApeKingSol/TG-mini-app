import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Trophy, Medal, ArrowLeft, Loader2 } from 'lucide-react';
import { getTelegramUserId, useGameStore } from '../game/store/GameStore';

interface LeaderboardEntry {
  id: string;
  name: string;
  racesWon: number;
  walletAddress: string | null;
}

/** Rewards are snapshotted on this day of every month. */
const SNAPSHOT_DAY_OF_MONTH = 25;

/** The upcoming snapshot: this month's SNAPSHOT_DAY_OF_MONTH while it hasn't passed yet
 * (the snapshot day itself still counts as upcoming), otherwise next month's — so the label
 * rolls over to the next month automatically the day after each snapshot. */
function getNextSnapshotDate(now: Date = new Date()): Date {
  const thisMonths = new Date(now.getFullYear(), now.getMonth(), SNAPSHOT_DAY_OF_MONTH);
  if (now.getDate() <= SNAPSHOT_DAY_OF_MONTH) return thisMonths;
  return new Date(now.getFullYear(), now.getMonth() + 1, SNAPSHOT_DAY_OF_MONTH);
}

function formatSnapshotDate(date: Date): string {
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function LeaderboardScreen({ onBack }: { onBack: () => void }) {
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const myId = getTelegramUserId();
  const myRacesWon = useGameStore(state => state.racesWon);

  const [myRank, setMyRank] = useState<number | null>(null);

  useEffect(() => {
    // racesWon is server-owned, so the rank for it comes straight from the stored leaderboard.
    fetch(`/api/leaderboard?wins=${encodeURIComponent(myRacesWon)}`)
      .then(res => { if (!res.ok) throw new Error("Network error"); return res.json(); })
      .then(data => {
        if (data.leaderboard) {
          setLeaderboard(data.leaderboard);
        }
        setMyRank(typeof data.myRank === 'number' ? data.myRank : null);
      })
      .catch(console.error)
      .finally(() => setIsLoading(false));
  }, []);

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.2 }}
      className="flex flex-col gap-4"
    >
      <div className="flex items-center">
        <button
          type="button"
          onClick={onBack}
          className="flex w-16 items-center gap-1 text-xs font-bold text-neutral-300"
        >
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={2.5} />
          Back
        </button>
        <p className="flex-1 text-center font-display text-sm font-bold uppercase tracking-wide text-neon-cyan flex items-center justify-center gap-1.5">
          <Trophy className="h-4 w-4" />
          Leaderboard
        </p>
        <span className="w-16" aria-hidden="true" />
      </div>

      <div className="panel-cut border border-neon-cyan/40 bg-neon-cyan/[0.06] p-4">
        <div className="flex items-baseline justify-between gap-3">
          <p className="font-display text-sm font-semibold uppercase tracking-wide text-neon-cyan">
            Top 10 win TON drops
          </p>
          <span className="shrink-0 font-mono text-xs text-amber">
            Snapshot {formatSnapshotDate(getNextSnapshotDate())}
          </span>
        </div>
        <p className="mt-1 text-sm text-neutral-500">Rewards go to the wallet connected in your profile</p>
        <div className="mt-3 flex items-baseline justify-between border-t border-white/[0.06] pt-3">
          <span className="text-sm text-neutral-500">Your wins</span>
          <span className="font-mono text-sm tabular-nums text-neon-cyan">{myRacesWon}</span>
        </div>
        <div className="mt-2 flex items-baseline justify-between">
          <span className="text-sm text-neutral-500">Your rank</span>
          <span className="font-mono text-sm tabular-nums text-neon-cyan">
            {myRank === null ? '—' : `#${myRank.toLocaleString()}`}
          </span>
        </div>
      </div>

      {isLoading ? (
        <div className="flex flex-col items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-neon-cyan/50" />
          <p className="mt-4 animate-pulse font-mono text-xs uppercase tracking-wider text-neon-cyan/50">
            Fetching Rankings...
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2 pb-10">
          {leaderboard.map((entry, index) => {
            const isTop10 = index < 10;
            const isMe = String(entry.id) === String(myId);

            return (
              <motion.div
                key={entry.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: index * 0.05 }}
                className={`flex min-h-14 items-center gap-3 rounded-lg border px-3 ${
                  isMe
                    ? 'border-neon-cyan/60 bg-neon-cyan/[0.12]'
                    : isTop10
                      ? 'border-neon-cyan/30 bg-neon-cyan/[0.05]'
                      : 'border-neutral-800 bg-bg-panel/90'
                }`}
              >
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/40 font-display font-bold">
                  {index === 0 ? (
                    <Medal className="h-5 w-5 text-amber" />
                  ) : index === 1 ? (
                    <Medal className="h-5 w-5 text-neutral-300" />
                  ) : index === 2 ? (
                    <Medal className="h-5 w-5 text-amber-700" />
                  ) : (
                    <span className="font-mono text-xs tabular-nums text-neutral-500">{index + 1}</span>
                  )}
                </div>
                
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-neutral-100">
                    {entry.name} {isMe && <span className="text-neon-cyan">(You)</span>}
                  </p>
                  <p className="mt-0.5 font-mono text-xs tabular-nums text-neutral-500">
                    {entry.racesWon.toLocaleString()} wins
                  </p>
                </div>

                {isTop10 && entry.walletAddress && (
                   <div className="flex flex-col items-end justify-center">
                      <span className="font-mono text-xs text-neon-magenta">Eligible</span>
                   </div>
                )}
              </motion.div>
            );
          })}
          
          {leaderboard.length === 0 && (
            <div className="py-10 text-center text-xs text-neutral-500">
              No races won yet
            </div>
          )}
        </div>
      )}
    </motion.div>
  );
}
