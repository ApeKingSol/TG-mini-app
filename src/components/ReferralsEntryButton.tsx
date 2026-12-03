import { Users } from 'lucide-react';

interface ReferralsEntryButtonProps {
  onClick: () => void;
}

/** A full-width banner button, not an absolutely-positioned header corner icon like
 * AirdropEntryButton/ProfileAvatarButton — it used to sit at `left-14` in that same corner
 * cluster, which overlapped the centered "Cyber-Garage" title on narrower screens. Sitting in
 * normal document flow (App.tsx renders this between the header and CurrencyBar) means it can
 * never collide with that title regardless of screen width, and its full width gives the
 * Referral System — the game's main growth lever — more visual weight than a small corner icon
 * would. */
export function ReferralsEntryButton({ onClick }: ReferralsEntryButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="panel-cut-sm mb-4 flex h-10 w-full items-center justify-center gap-2 border border-amber/40 bg-amber/[0.07] text-sm font-semibold text-amber transition-colors active:bg-amber/15"
    >
      <Users className="h-4 w-4" strokeWidth={1.75} />
      Invite friends, earn NEON
    </button>
  );
}
