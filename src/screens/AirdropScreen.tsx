import { applyPlayerPayload } from '../game/api/serverApi';
import { useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowLeft, BadgeCheck, Check, ExternalLink, Lock, Rocket } from 'lucide-react';
import { useGameStore } from '../game/store/GameStore';
import { WebApp } from '../lib/telegram';
import {
  QUESTS,
  isQuestComplete,
  getQuestProgressValue,
  type QuestDefinition,
  type QuestProgress,
} from '../game/config/economy';
import { track } from '../utils/analytics';

interface AirdropScreenProps {
  onBack: () => void;
}

/** The $NEON Airdrop hub — a TGE announcement banner and the Airdrop quests (including the
 * Referral System's own "Join or Create a Syndicate" / "Invite 3 Friends" milestones — see the
 * dedicated REF tab, reached from its own header button, for the actual invite link/Vault/claim
 * flow those two quests track). Reached from the header (see App.tsx's AirdropEntryButton), same
 * pattern as ProfileScreen/ReferralsScreen: outside the bottom-nav tab system entirely, not one
 * of BottomNav's ScreenId values. */
export function AirdropScreen({ onBack }: AirdropScreenProps) {
  const walletAddress = useGameStore((state) => state.walletAddress);
  const carTier = useGameStore((state) => state.carTier);
  const racesWon = useGameStore((state) => state.racesWon);
  const syndicateId = useGameStore((state) => state.syndicateId);
  const validReferralsCount = useGameStore((state) => state.validReferralsCount);
  const hasJoinedChannel = useGameStore((state) => state.hasJoinedChannel);
  const claimedQuests = useGameStore((state) => state.claimedQuests);
  const claimQuest = useGameStore((state) => state.claimQuest);

  const progress: QuestProgress = { walletAddress, carTier, racesWon, syndicateId, validReferralsCount, hasJoinedChannel };
  // "Complete" means the on-chain/in-game milestone is met, not that its small NEON bonus has
  // been clicked-and-claimed yet — qualifying for the airdrop allocation is about having done
  // the thing, independent of whether the player remembered to collect the reward for it.
  const completedCount = claimedQuests.length;
  const totalCount = QUESTS.length;
  const allQuestsComplete = completedCount === totalCount;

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
          className="flex items-center gap-1 text-xs font-bold text-neutral-300"
        >
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={2.5} />
          Back
        </button>
        <p className="flex-1 text-center font-display text-sm font-bold uppercase tracking-wide text-neon-magenta">
          Airdrop &amp; Quests
        </p>
        <span className="w-10" aria-hidden="true" />
      </div>

      <div className="panel-cut flex items-center gap-4 border border-neon-magenta/40 bg-neon-magenta/[0.08] p-4">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-neon-magenta/30 bg-black/20 text-neon-magenta">
          <Rocket className="h-5 w-5" strokeWidth={1.75} />
        </span>
        <div className="min-w-0">
          <p className="font-display text-sm font-semibold uppercase tracking-wide text-neon-magenta">
            $NEON TGE coming soon
          </p>
          <p className="mt-0.5 text-sm text-neutral-500">Complete every quest to qualify for the airdrop</p>
        </div>
      </div>

      <div className="panel-cut relative overflow-hidden border border-neon-cyan/40 bg-bg-panel p-4">
        <div className="flex items-center justify-between">
          <p className="font-mono text-xs text-neutral-400">Quests completed</p>
          <p className="font-display text-xl font-semibold tabular-nums text-neon-cyan">
            {completedCount} / {totalCount}
          </p>
        </div>
        <div className="mt-3 h-2 w-full overflow-hidden border border-neutral-800 bg-neutral-900">
          <motion.div
            className="h-full bg-neon-cyan"
            animate={{ width: `${(completedCount / totalCount) * 100}%` }}
            transition={{ duration: 0.4, ease: 'easeOut' }}
          />
        </div>
      </div>

      <div className="flex flex-col gap-3">
        {allQuestsComplete && (
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.3, ease: 'easeOut' }}
            className="panel-cut border border-toxic-green/50 bg-toxic-green/10 p-6 text-center"
          >
            <BadgeCheck className="mx-auto h-8 w-8 text-toxic-green" strokeWidth={1.5} />
            <p className="mt-2 font-display text-lg font-semibold text-toxic-green">
              Status: qualified
            </p>
            <p className="mt-1 text-xs font-medium text-toxic-green/80">
              You are participating in the $NEON Airdrop.
            </p>
          </motion.div>
        )}
        {QUESTS.map((quest) => (
          <QuestCard
            key={quest.id}
            quest={quest}
            isComplete={isQuestComplete(quest.id, progress)}
            isClaimed={claimedQuests.includes(quest.id)}
            progressValue={getQuestProgressValue(quest.id, progress)}
            onClaim={() => {
              void claimQuest(quest.id);
            }}
          />
        ))}
      </div>
    </motion.div>
  );
}

interface QuestCardProps {
  quest: QuestDefinition;
  isComplete: boolean;
  isClaimed: boolean;
  progressValue: { current: number; target: number };
  onClaim: () => void;
}

function QuestCard({ quest, isComplete, isClaimed, progressValue, onClaim }: QuestCardProps) {
  const canClaim = isComplete && !isClaimed;
  const action = quest.action;
  const hasActionLink = action?.type === 'telegram-link';
  const rewardLabel = [
    quest.neonReward ? `${quest.neonReward.toLocaleString()} NEON` : null,
    quest.scrapReward ? `${quest.scrapReward.toLocaleString()} Scrap` : null,
  ]
    .filter(Boolean)
    .join(' + ');
  const barColorClass = isClaimed
    ? 'bg-toxic-green'
    : isComplete
      ? 'bg-neon-magenta'
      : 'bg-neutral-600';
  const fillPercent =
    progressValue.target > 0 ? Math.min(100, (progressValue.current / progressValue.target) * 100) : 0;

  const openQuestLink = () => {
    if (!hasActionLink) return;

    const telegramWebApp = (
      window as unknown as {
        Telegram?: { WebApp?: { openTelegramLink?: (url: string) => void } };
      }
    ).Telegram?.WebApp;

    if (telegramWebApp?.openTelegramLink) {
      telegramWebApp.openTelegramLink(action.url);
      return;
    }

    window.open(action.url, '_blank', 'noopener,noreferrer');
  };

  const [isVerifying, setIsVerifying] = useState(false);

  const canInteract = canClaim || (!isComplete && hasActionLink);

  const [hasSubscribed, setHasSubscribed] = useState(false);
  const handleQuestAction = async () => {
    if (!canInteract || isVerifying) return;
    
    if (quest.id === 'subscribe_telegram_channel') {
      if (!isComplete) {
        if (!hasSubscribed) {
          openQuestLink();
          setHasSubscribed(true);
        } else {
          setIsVerifying(true);
          try {
            const res = await fetch('/api/verify-channel', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-telegram-init-data': WebApp.initData,
              },
              body: '{}',
            });
            const data = await res.json();
            track('channel_subscription_checked', { verified: Boolean(data.verified) });
            if (data.verified) {
                // The server recorded the subscription; adopt the save it returned.
                applyPlayerPayload(data.player);
            } else {
                alert("Subscription not found. Make sure you joined the channel.");
                // Reset so they can try subscribing again if they want
                setHasSubscribed(false); 
            }
          } catch(err) {
             console.error(err);
             alert("Error verifying subscription.");
          }
          setIsVerifying(false);
        }
      } else {
        onClaim();
      }
    } else {
      openQuestLink();
      onClaim();
    }
  };

  return (
    <div
      className={`panel-cut border p-4 ${
        isClaimed
          ? 'border-toxic-green/40 bg-toxic-green/[0.06]'
          : isComplete
            ? 'border-neon-magenta/50 bg-neon-magenta/[0.08]'
            : 'border-neutral-800 bg-bg-panel/90'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p
            className={`font-display text-sm font-semibold uppercase tracking-wide ${
              isClaimed ? 'text-toxic-green' : isComplete ? 'text-neon-magenta' : 'text-neutral-100'
            }`}
          >
            {quest.title}
          </p>
          <p className="mt-1 text-sm text-neutral-500">{quest.description}</p>
        </div>
        <span
          className={`shrink-0 text-right font-mono text-sm tabular-nums ${
            isClaimed ? 'text-toxic-green/70' : 'text-neon-magenta'
          }`}
        >
          +{rewardLabel}
        </span>
      </div>

      {/* Progress: a thin bar for every quest, plus current/target for the multi-step ones. */}
      <div className="mt-3 flex items-center gap-3">
        <div className="h-1 flex-1 overflow-hidden rounded-full bg-neutral-800">
          <motion.div
            className={`h-full rounded-full ${barColorClass}`}
            animate={{ width: `${fillPercent}%` }}
            transition={{ duration: 0.4, ease: 'easeOut' }}
          />
        </div>
        {progressValue.target > 1 && (
          <span className="shrink-0 font-mono text-xs tabular-nums text-neutral-500">
            {progressValue.current}/{progressValue.target}
          </span>
        )}
      </div>

      {isClaimed ? (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-toxic-green/80">
          <Check className="h-3.5 w-3.5" strokeWidth={2} />
          Reward claimed
        </p>
      ) : canInteract ? (
        <motion.button
          type="button"
          onClick={handleQuestAction}
          whileTap={{ scale: 0.98 }}
          className={`mt-4 flex h-10 w-full items-center justify-center gap-2 rounded-lg text-sm font-semibold transition-colors ${
            isComplete
              ? 'bg-neon-magenta text-black active:bg-neon-magenta/85'
              : 'border border-amber/60 text-amber active:bg-amber/10'
          }`}
        >
          {isVerifying ? (
            'Verifying…'
          ) : isComplete ? (
            'Claim reward'
          ) : (
            <>
              <ExternalLink className="h-4 w-4" strokeWidth={1.75} />
              {hasSubscribed ? 'Check subscription' : 'Open'}
            </>
          )}
        </motion.button>
      ) : (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-neutral-600">
          <Lock className="h-3.5 w-3.5" strokeWidth={1.75} />
          Unlocks when complete
        </p>
      )}
    </div>
  );
}
