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
      className={`panel-cut-sm absolute right-0 top-0 z-[1001] flex h-11 w-12 flex-col items-center justify-center gap-1 overflow-hidden border border-neon-cyan/50 text-neon-cyan transition-colors ${
        showPhoto ? 'bg-black' : 'bg-neon-cyan/10 active:bg-neon-cyan/20'
      }`}
    >
      {/* Same 48×44 box as AirdropEntryButton. With a Telegram photo the avatar fills the whole
         button (cropped, never stretched); without one it falls back to the same glyph-over-label
         anatomy as Airdrop, so the two corners always match. */}
      {showPhoto ? (
        <img
          src={photoUrl}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          onError={() => setFailedToLoad(true)}
        />
      ) : (
        <>
          <UserRound className="h-4 w-4" strokeWidth={1.75} />
          <span className="font-mono text-[8px] font-semibold uppercase leading-none tracking-wide">
            Profile
          </span>
        </>
      )}
    </button>
  );
}
