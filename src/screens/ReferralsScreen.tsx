import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowLeft, Check, Copy, Loader2, Gift, Send } from 'lucide-react';
import { useGameStore, getTelegramUserId } from '../game/store/GameStore';
import { REFERRAL } from '../game/config/economy';
import { fetchReferralsData, submitReferralClaim } from '../game/mock/referralsApi';
import { WebApp } from '../lib/telegram';
import { track } from '../utils/analytics';

/** The bot this Mini App is served from — no leading @, no https://t.me/ prefix. */
const BOT_USERNAME = 'garage_mechanic_bot';

function buildReferralLink(userId: string): string {
  // Use standard t.me/botname?startapp= syntax so Telegram parses it correctly
  // and displays the bot's custom thumbnail image/title in the chat preview.
  return `https://t.me/${BOT_USERNAME}?start=ref_${userId}`;
}

const REFERRAL_SHARE_TEXT =
  'Join me in Cyber-Garage — build your rig, race The Streets, and stack $NEON before the airdrop.';

interface ReferralsScreenProps {
  onBack: () => void;
}

/** The dedicated "REF" tab — rules banner, the Vault (accumulated, manually-claimed rewards),
 * pending/valid invite counts, and the actual share/copy surface. Reached from its own header
 * button (see App.tsx's ReferralsEntryButton), same outside-the-bottom-nav pattern as
 * ProfileScreen/AirdropScreen. */
export function ReferralsScreen({ onBack }: ReferralsScreenProps) {
  const unclaimedNeon = useGameStore((state) => state.unclaimedNeon);
  const unclaimedScrap = useGameStore((state) => state.unclaimedScrap);
  const validReferralsCount = useGameStore((state) => state.validReferralsCount);
  const totalReferralsCount = useGameStore((state) => state.totalReferralsCount);
  const claimReferralRewards = useGameStore((state) => state.claimReferralRewards);
  const refreshReferralsData = useGameStore((state) => state.refreshReferralsData);

  const [isClaiming, setIsClaiming] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Force-refreshes the Vault numbers the instant this tab opens, rather than waiting for
  // useCloudSync's next scheduled ~2s poll — best-effort: a failure here just leaves whatever
  // the last regular sync already put in the store, a real (if possibly a few seconds stale)
  // number, never a blank or broken screen.
  useEffect(() => {
    fetchReferralsData()
      .then((data) => {
        refreshReferralsData({
          unclaimedNeon: data.unclaimedNeon,
          unclaimedScrap: data.unclaimedScrap,
          validReferralsCount: data.validReferralsCount,
          totalReferralsCount: data.totalReferralsCount,
        });
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const userId = getTelegramUserId();
  const canClaim = (unclaimedNeon > 0 || unclaimedScrap > 0) && !isClaiming;
  // Invitees who joined via this account's link but haven't (yet) reached Tier 5 — invites
  // themselves have no cap, only the "Invite 3 Friends" Airdrop quest cares about a fixed count,
  // so this is a plain, uncapped pending tally.
  // Allow negative visual math just in case valid > total during an async fetch gap, but cap visual display at 0
  const pendingReferrals = Math.max(0, (totalReferralsCount || 0) - (validReferralsCount || 0));

  const handleClaim = async () => {
    if (!canClaim) return;
    setIsClaiming(true);
    setClaimError(null);
    try {
      const { neonClaimed, scrapClaimed } = await submitReferralClaim();
      claimReferralRewards(neonClaimed, scrapClaimed);
      track('referral_rewards_claimed', { neon: neonClaimed, scrap: scrapClaimed });
    } catch (err) {
      setClaimError(err instanceof Error ? err.message : 'Claim failed — try again.');
    } finally {
      setIsClaiming(false);
    }
  };

  const referralLink = userId ? buildReferralLink(userId) : null;

  const handleShare = () => {
    if (!referralLink) return;
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(referralLink)}&text=${encodeURIComponent(REFERRAL_SHARE_TEXT)}`;
    WebApp.openTelegramLink(shareUrl);
    track('referral_link_shared');
  };

  const handleCopy = async () => {
    if (!referralLink) return;
    try {
      await navigator.clipboard.writeText(referralLink);
      track('referral_link_copied');
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be blocked (permissions, insecure context) — Share is still a
      // fully working fallback, so this fails silently rather than surfacing an error.
    }
  };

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
        <p className="flex-1 text-center font-display text-sm font-bold uppercase tracking-wide text-amber">
          Referrals
        </p>
        <span className="w-10" aria-hidden="true" />
      </div>

      {/* What an invite is worth — the two figures are the one rich moment on this screen. */}
      <div className="panel-cut border border-amber/50 bg-amber/[0.07] p-4">
        <p className="font-mono text-xs uppercase tracking-wider text-amber">Per friend at tier 5</p>
        <div className="mt-2 flex items-baseline gap-6">
          <p className="font-display text-3xl font-bold tabular-nums text-neon-magenta">
            +{REFERRAL.MILESTONE_NEON_REWARD}
            <span className="ml-1.5 font-mono text-xs font-normal text-neutral-500">NEON</span>
          </p>
          <p className="font-display text-3xl font-bold tabular-nums text-scrap">
            +{REFERRAL.MILESTONE_SCRAP_REWARD.toLocaleString()}
            <span className="ml-1.5 font-mono text-xs font-normal text-neutral-500">Scrap</span>
          </p>
        </div>
        <p className="mt-2 text-sm text-neutral-500">You and your friend both get it when their car reaches tier 5</p>
      </div>

      {/* The Vault */}
      <div className="panel-cut border border-toxic-green/50 bg-toxic-green/[0.07] p-4">
        <div className="flex items-center justify-between">
          <p className="font-mono text-xs uppercase tracking-wider text-toxic-green">Ready to claim</p>
          <p className="font-mono text-sm tabular-nums text-neutral-300">
            <span className={unclaimedNeon > 0 ? 'text-neon-magenta' : ''}>{unclaimedNeon.toLocaleString()} NEON</span>
            <span className="mx-2 text-neutral-700">·</span>
            <span className={unclaimedScrap > 0 ? 'text-scrap' : ''}>{unclaimedScrap.toLocaleString()} Scrap</span>
          </p>
        </div>

        {canClaim || isClaiming ? (
          <motion.button
            type="button"
            onClick={handleClaim}
            disabled={!canClaim}
            whileTap={{ scale: 0.98 }}
            className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-toxic-green text-sm font-semibold text-black transition-colors active:bg-toxic-green/85 disabled:opacity-60"
          >
            {isClaiming ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
                Claiming…
              </>
            ) : (
              <>
                <Gift className="h-4 w-4" strokeWidth={1.75} />
                Claim rewards
              </>
            )}
          </motion.button>
        ) : (
          <p className="mt-2 text-sm text-neutral-600">Nothing yet — rewards land here when a friend hits tier 5</p>
        )}
        {claimError && <p className="mt-2 text-center text-xs font-medium text-danger-red">{claimError}</p>}
      </div>

      {/* Invite counts — invites themselves have no cap, only the Airdrop's "Invite 3 Friends"
         quest cares about a fixed count of 3, so these are both plain running totals. */}
      <dl className="panel-cut flex flex-col gap-2 border border-neon-cyan/30 bg-neon-cyan/[0.05] px-4 py-3">
        <div className="flex items-baseline justify-between">
          <dt className="text-sm text-neutral-500">Friends at tier 5</dt>
          <dd className="font-mono text-sm tabular-nums text-neon-cyan">{validReferralsCount}</dd>
        </div>
        <div className="flex items-baseline justify-between">
          <dt className="text-sm text-neutral-500">Still below tier 5</dt>
          <dd className="font-mono text-sm tabular-nums text-amber">{pendingReferrals}</dd>
        </div>
      </dl>

      {/* Share */}
      {referralLink ? (
        <div className="panel-cut border border-neon-magenta/50 bg-neon-magenta/[0.08] p-4">
          <p className="font-mono text-xs uppercase tracking-wider text-neon-magenta">Your invite link</p>
          <p className="mt-2 truncate rounded-lg border border-neutral-800 bg-black/30 px-3 py-2 font-mono text-xs text-neutral-400">
            {referralLink}
          </p>

          <div className="mt-3 flex gap-2">
            <motion.button
              type="button"
              onClick={handleShare}
              whileTap={{ scale: 0.98 }}
              className="flex h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-neon-magenta text-sm font-semibold text-black active:bg-neon-magenta/85"
            >
              <Send className="h-4 w-4" strokeWidth={1.75} />
              Share
            </motion.button>
            <motion.button
              type="button"
              onClick={handleCopy}
              whileTap={{ scale: 0.98 }}
              className={`flex h-11 flex-1 items-center justify-center gap-2 rounded-lg border text-sm font-semibold transition-colors ${
                copied ? 'border-toxic-green/60 text-toxic-green' : 'border-neutral-700 text-neutral-200 active:bg-neutral-800'
              }`}
            >
              {copied ? (
                <>
                  <Check className="h-4 w-4" strokeWidth={1.75} />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4" strokeWidth={1.75} />
                  Copy link
                </>
              )}
            </motion.button>
          </div>
        </div>
      ) : (
        <div className="panel-cut border border-neutral-800 bg-bg-panel/90 p-4 text-center">
          <p className="text-sm text-neutral-500">Open the game in Telegram to get your invite link</p>
        </div>
      )}
    </motion.div>
  );
}
