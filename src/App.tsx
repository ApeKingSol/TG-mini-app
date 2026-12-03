import { Suspense, lazy, useEffect, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { ProfileAvatarButton } from './components/ProfileAvatarButton';
import { AirdropEntryButton } from './components/AirdropEntryButton';
import { ReferralsEntryButton } from './components/ReferralsEntryButton';
import { ScreenBackground } from './components/ScreenBackground';
import { useGameLoop } from './hooks/useGameLoop';
import { useTelegram } from './hooks/useTelegram';
import { useCloudSync } from './hooks/useCloudSync';
import { CurrencyBar } from './components/CurrencyBar';
import { OfflineEarningsToast } from './components/OfflineEarningsToast';
import { OnboardingModal } from './components/OnboardingModal';
import { BottomNav, type ScreenId } from './components/BottomNav';
import { JunkyardScreen } from './screens/JunkyardScreen';
import { GarageScreen } from './screens/GarageScreen';
import { track, trackAppOpened } from './utils/analytics';
import { useGameStore } from './game/store/GameStore';

// Everything except the two screens a player lands on (Garage, Scrapyard) is split into its
// own chunk so the first paint inside Telegram's WebView parses far less JS. They're all
// prefetched right after the app mounts (see the effect in App), so by the time a player taps
// through, the chunk is almost always already there and Suspense never shows its fallback.
const loadRaceScreen = () => import('./screens/RaceScreen');
const loadProfileScreen = () => import('./screens/ProfileScreen');
const loadAirdropScreen = () => import('./screens/AirdropScreen');
const loadReferralsScreen = () => import('./screens/ReferralsScreen');
const loadLeaderboardScreen = () => import('./screens/LeaderboardScreen');
const RaceScreen = lazy(() => loadRaceScreen().then((m) => ({ default: m.RaceScreen })));
const ProfileScreen = lazy(() => loadProfileScreen().then((m) => ({ default: m.ProfileScreen })));
const AirdropScreen = lazy(() => loadAirdropScreen().then((m) => ({ default: m.AirdropScreen })));
const ReferralsScreen = lazy(() => loadReferralsScreen().then((m) => ({ default: m.ReferralsScreen })));
const LeaderboardScreen = lazy(() => loadLeaderboardScreen().then((m) => ({ default: m.LeaderboardScreen })));

function prefetchSecondaryScreens() {
  for (const load of [loadRaceScreen, loadProfileScreen, loadAirdropScreen, loadReferralsScreen, loadLeaderboardScreen]) {
    load().catch(() => {
      // A failed prefetch is harmless — React.lazy retries the import when the screen opens.
    });
  }
}

/** StrictMode mounts effects twice in dev; one app_opened per page load. */
let hasTrackedAppOpen = false;

function App() {
  // Drives passive Scrap generation in the background; store stays a pure state container.
  useGameLoop();
  // Cross-device sync (Netlify Function + Blobs) — a no-op outside an actual Telegram client.
  const cloudSync = useCloudSync();
  const { isTelegram, userFirstName, userPhotoUrl } = useTelegram();
  const [activeScreen, setActiveScreen] = useState<ScreenId>('garage');
  // Which side the Garage car drives in from: the nav reads left→right (Scrapyard, Garage,
  // Streets), so arriving from Streets brings the car in from the right, anything else from
  // the left — the car moves the same way the tabs do.
  const [garageEntryFrom, setGarageEntryFrom] = useState<'left' | 'right'>('left');
  const changeScreen = (next: ScreenId) => {
    if (next === 'garage' && next !== activeScreen) {
      setGarageEntryFrom(activeScreen === 'race' ? 'right' : 'left');
    }
    setActiveScreen(next);
  };
  const hasCompletedTutorial = useGameStore((state) => state.hasCompletedTutorial);
  const completeTutorial = useGameStore((state) => state.completeTutorial);
  const [forceTutorialOpen, setForceTutorialOpen] = useState(false);
  // The Profile and Airdrop screens both live outside the tab system (reached via header
  // buttons, not the bottom nav) — tracking them as one mutually-exclusive value (rather than
  // two independent isProfileOpen/isAirdropOpen booleans, which this used to be) means returning
  // from either lands back on whatever tab was active, instead of needing their own ScreenId in
  // the nav, *and* makes "both open at once" structurally impossible. Two independent booleans
  // let exactly that happen: opening Airdrop from inside Profile only ever set isAirdropOpen to
  // true while isProfileOpen stayed true, and the render ternary checked isProfileOpen first —
  // so the Airdrop button silently did nothing whenever Profile was already open, the exact bug
  // this replaced.
  const [activeOverlay, setActiveOverlay] = useState<'profile' | 'airdrop' | 'referrals' | 'leaderboard' | null>(
    null,
  );

  useEffect(() => {
    if (!hasTrackedAppOpen) {
      hasTrackedAppOpen = true;
      trackAppOpened({ is_new_player: !useGameStore.getState().hasCompletedTutorial });
    }
    const prefetchTimer = window.setTimeout(prefetchSecondaryScreens, 1500);

    const handleOpenLeaderboard = () => setActiveOverlay('leaderboard');
    window.addEventListener('openLeaderboard', handleOpenLeaderboard);
    return () => {
      window.clearTimeout(prefetchTimer);
      window.removeEventListener('openLeaderboard', handleOpenLeaderboard);
    };
  }, []);

  // which tab or overlay the player is looking at
  useEffect(() => {
    track('screen_viewed', { screen: activeOverlay ?? activeScreen });
  }, [activeScreen, activeOverlay]);

  const handleTutorialComplete = (skipped: boolean) => {
    track('tutorial_completed', { replay: forceTutorialOpen, skipped });
    completeTutorial();
    setForceTutorialOpen(false);
  };

  // First-Launch Race Condition fix: nothing below this point may render while
  // cloudSync.status.isInitialized is still false — Header, BottomNav, and every screen are
  // exactly what could otherwise fire a Stars purchase, a matchmaking call, or a Syndicate
  // action before this account's cloud state has been checked even once, which is what made a
  // completely new account's very first launch fail at all three while a reload (landing after
  // that first check had already settled) worked fine. useGameLoop/useCloudSync/useTelegram
  // themselves still have to run unconditionally above this, per the rules of hooks — only the
  // JSX they'd otherwise feed is held back.
  if (!cloudSync.status.isInitialized) {
    return <UplinkingScreen />;
  }

  return (
    <>
      <div className="flex min-h-screen flex-col bg-cyber-grid">
        <ScreenBackground activeScreen={activeScreen} />
      <OfflineEarningsToast />
      <div className="flex-1 px-4 pb-[120px] pt-6">
        {!isTelegram && (
          <div className="panel-cut-sm mb-4 border border-amber/40 bg-amber/[0.06] px-3 py-2 font-mono text-[11px] uppercase tracking-wide text-amber">
            [!] Running outside Telegram — open via a bot link for the full uplink
          </div>
        )}

        <header className="relative mb-6 text-center">
          {/* Explicit z-index, not just DOM order: the h1 below has a `drop-shadow` filter,
             and per the CSS filter-effects spec any element with a filter is treated as if
             `position: relative` for stacking purposes — that silently promoted it into the
             same "positioned, z-index:auto" paint layer as this absolutely-positioned button,
             and being later in the DOM it painted on top, swallowing every tap even though
             the button itself was never broken. A real (non-auto) z-index wins regardless of
             DOM order or sibling filters. */}
          <AirdropEntryButton onClick={() => setActiveOverlay('airdrop')} />
          <ProfileAvatarButton photoUrl={userPhotoUrl} onClick={() => setActiveOverlay('profile')} />
          {/* Title block is exactly as tall as the two 44px corner buttons and centered in
             that band, so the wordmark and both buttons share one optical center line. */}
          <div className="flex min-h-11 flex-col items-center justify-center">
            <h1 className="font-display text-2xl font-bold leading-none tracking-wide text-neon-cyan">
              Cyber-Garage
            </h1>
            {userFirstName && (
              <p className="mt-1.5 font-mono text-xs leading-none text-neutral-500">
                &gt; {userFirstName}_
              </p>
            )}
          </div>
        </header>

        <ReferralsEntryButton onClick={() => setActiveOverlay('referrals')} />

        <CurrencyBar />

        <main className="mt-6">
          <Suspense fallback={<ScreenLoading />}>
          <AnimatePresence mode="wait">
            {activeOverlay === 'profile' ? (
              <ProfileScreen key="profile" onBack={() => setActiveOverlay(null)} onReplayTutorial={() => { setActiveOverlay(null); setForceTutorialOpen(true); }} />
            ) : activeOverlay === 'airdrop' ? (
              <AirdropScreen key="airdrop" onBack={() => setActiveOverlay(null)} />
            ) : activeOverlay === 'referrals' ? (
              <ReferralsScreen key="referrals" onBack={() => setActiveOverlay(null)} />
            ) : activeOverlay === 'leaderboard' ? (
              <LeaderboardScreen key="leaderboard" onBack={() => setActiveOverlay(null)} />
            ) : (
              <>
                {activeScreen === 'junkyard' && <JunkyardScreen key="junkyard" />}
                {activeScreen === 'garage' && <GarageScreen key="garage" carEntryFrom={garageEntryFrom} />}
                {activeScreen === 'race' && <RaceScreen key="race" />}
              </>
            )}
          </AnimatePresence>
          </Suspense>
        </main>
      </div>

      {activeOverlay === null && (
        <BottomNav active={activeScreen} onChange={changeScreen} />
      )}

      </div>
      {(!hasCompletedTutorial || forceTutorialOpen) && <OnboardingModal onComplete={handleTutorialComplete} />}
    </>
  );
}

/** Suspense fallback for a lazily-loaded screen whose chunk hasn't arrived yet — rare, since
 * App prefetches them all shortly after mount. */
function ScreenLoading() {
  return (
    <div className="flex justify-center py-16">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-neutral-600 border-t-transparent" />
    </div>
  );
}

/** Shown in place of the entire app — no Header, no BottomNav, no screens — until
 * useCloudSync's very first pull attempt has settled (or immediately outside Telegram, where
 * there's nothing to sync). See App()'s isInitialized check above for why this exists: it's the
 * whole fix for the first-launch race where a brand-new account's earliest taps could fire an
 * authenticated API call before the app had confirmed anything about this account's cloud
 * state. */
function UplinkingScreen() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-cyber-grid px-6 text-center">
      <div className="h-10 w-10 animate-spin rounded-full border-2 border-neon-cyan border-t-transparent" />
      <p className="font-display text-sm font-semibold tracking-[0.2em] text-neon-cyan">
        UPLINKING
      </p>
      <p className="font-mono text-xs text-neutral-500">
        Syncing your garage
      </p>
    </div>
  );
}

export default App;
