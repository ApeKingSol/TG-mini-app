import { useState } from 'react';
import { UserRound } from 'lucide-react';

interface ProfileAvatarButtonProps {
  /** Telegram's own `photo_url` — per their docs, only ever populated for Mini Apps launched
   * from the attachment menu, so this is null far more often than not. Falls back to a
   * generic icon whenever it's missing or fails to load. */
  photoUrl: string | null;
  onClick: () => void;
}

/** z-[1001], not the plain z-10 this used to have — see AirdropEntryButton.tsx's doc comment
 * for the full explanation: @tonconnect/ui-react leaves an ambient, still-interactive layer at
 * z-index:1000 in the DOM (outside React's tree, appended to document.body) for as long as any
 * TonConnect UI component is mounted, which silently ate clicks on this button too whenever
 * ProfileScreen was open. */
export function ProfileAvatarButton({ photoUrl, onClick }: ProfileAvatarButtonProps) {
  const [failedToLoad, setFailedToLoad] = useState(false);
  const showPhoto = photoUrl !== null && !failedToLoad;

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Player Profile"
      className="panel-cut-sm absolute right-0 top-0 z-[1001] flex h-11 w-12 flex-col items-center justify-center gap-1 border border-neon-cyan/50 bg-neon-cyan/10 text-neon-cyan transition-colors active:bg-neon-cyan/20"
    >
      {/* Same anatomy as AirdropEntryButton on the opposite corner — 16px glyph over an 8px
         label — so the two header buttons read as one matched pair. */}
      {showPhoto ? (
        <img
          src={photoUrl}
          alt=""
          className="h-4 w-4 rounded-full object-cover"
          onError={() => setFailedToLoad(true)}
        />
      ) : (
        <UserRound className="h-4 w-4" strokeWidth={1.75} />
      )}
      <span className="font-mono text-[8px] font-semibold uppercase leading-none tracking-wide">
        Profile
      </span>
    </button>
  );
}
