import { Fragment, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowLeft, Check, ShieldCheck, Siren, Skull, TriangleAlert, X } from 'lucide-react';
import { DrivingCar, type DriveEvent, type DriveMode } from '../components/DrivingCar';
import { useGameStore } from '../game/store/GameStore';
import { SMUGGLERS_RUN, type SmugglersRunSector } from '../game/config/economy';
import { getCarTier } from '../game/config/carTiers';
import { cashOutConvoy, resolveSector, startConvoy } from '../game/mock/smugglerApi';
import { track } from '../utils/analytics';

type GameState = 'idle' | 'rolling' | 'decision' | 'busted' | 'cashed_out';
type SectorStatus = 'upcoming' | 'active' | 'cleared' | 'busted';

interface SmugglersRunProps {
  onExit: () => void;
}

const TOTAL_SECTORS = SMUGGLERS_RUN.SECTORS.length;
/** How long a sector takes to resolve on screen (the suspense beat before the result). */
const ROLL_DURATION_MS = 1500;

function getSectorStatus(
  sectorNumber: number,
  currentSector: number,
  gameState: GameState,
): SectorStatus {
  if (sectorNumber === currentSector && gameState === 'busted') return 'busted';
  if (sectorNumber === currentSector && gameState === 'rolling') return 'active';
  if (sectorNumber <= currentSector && gameState !== 'idle') return 'cleared';
  return 'upcoming';
}

export function SmugglersRun({ onExit }: SmugglersRunProps) {
  const neon = useGameStore((state) => state.neon);
  const spendNeon = useGameStore((state) => state.spendNeon);
  const addNeon = useGameStore((state) => state.addNeon);
  const carTier = useGameStore((state) => state.carTier);
  const carImage = getCarTier(carTier).image;

  const [gameState, setGameState] = useState<GameState>('idle');
  const [currentSector, setCurrentSector] = useState(0);
  const [runId, setRunId] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [finalPayout, setFinalPayout] = useState(0);
  const [flash, setFlash] = useState<{ id: string; color: 'green' | 'red' } | null>(null);

  const canAffordFee = neon >= SMUGGLERS_RUN.ENTRY_FEE_NEON;
  const currentSectorConfig: SmugglersRunSector | undefined =
    SMUGGLERS_RUN.SECTORS[currentSector - 1];
  const currentLoot = currentSectorConfig
    ? Math.round(SMUGGLERS_RUN.ENTRY_FEE_NEON * currentSectorConfig.rewardMultiplier)
    : 0;
  const isFinalSector = currentSector === TOTAL_SECTORS;

  // One-shot full-screen color pulse every time a sector's result lands — green on a clear,
  // red on a bust. Keyed by a fresh id each time so re-entering the same gameState (e.g. two
  // busts in separate runs) still re-triggers the animation instead of being a no-op re-render.
  useEffect(() => {
    if (gameState === 'decision') setFlash({ id: crypto.randomUUID(), color: 'green' });
    if (gameState === 'busted') setFlash({ id: crypto.randomUUID(), color: 'red' });
    // one analytics event per outcome
    if (gameState === 'decision') track('smugglers_sector_cleared', { sector: currentSector });
    if (gameState === 'busted') track('smugglers_busted', { sector: currentSector });
    if (gameState === 'cashed_out') track('smugglers_cashed_out', { sector: currentSector, payout: finalPayout });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameState]);

  const handleStartEngine = async () => {
    if (!canAffordFee || isBusy) return;
    if (!spendNeon(SMUGGLERS_RUN.ENTRY_FEE_NEON, "Smuggler's Run — Entry Fee")) return;
    track('smugglers_started', { fee: SMUGGLERS_RUN.ENTRY_FEE_NEON });
    setIsBusy(true);
    setGameState('rolling');
    setCurrentSector(1);
    try {
      await new Promise((resolve) => setTimeout(resolve, ROLL_DURATION_MS));
      const { runId: newRunId } = await startConvoy(SMUGGLERS_RUN.ENTRY_FEE_NEON);
      setRunId(newRunId);
      const { success } = await resolveSector(1, newRunId);
      setGameState(success ? 'decision' : 'busted');
    } catch (err) {
      console.error(err);
      setGameState('idle');
      addNeon(SMUGGLERS_RUN.ENTRY_FEE_NEON, "Smuggler's Run — Refund");
    } finally {
      setIsBusy(false);
    }
  };

  const handlePushToNextSector = async () => {
    if (isBusy || isFinalSector) return;
    const nextSector = currentSector + 1;
    setIsBusy(true);
    setGameState('rolling');
    setCurrentSector(nextSector);
    try {
      await new Promise((resolve) => setTimeout(resolve, ROLL_DURATION_MS));
      const { success } = await resolveSector(nextSector, runId!);
      setGameState(success ? 'decision' : 'busted');
    } catch (err) {
      console.error(err);
      setGameState('busted'); // Treat failure as busted to escape infinite loading
    } finally {
      setIsBusy(false);
    }
  };

  const handleCashOut = async () => {
    if (isBusy || !currentSectorConfig) return;
    setIsBusy(true);
    try {
      const { finalMultiplier, payout } = await cashOutConvoy(currentSectorConfig.rewardMultiplier, runId!);
      const finalPayout = payout ?? Math.round(SMUGGLERS_RUN.ENTRY_FEE_NEON * finalMultiplier);
      addNeon(finalPayout, "Smuggler's Run — Cash Out");
      setFinalPayout(finalPayout);
      setGameState('cashed_out');
    } catch (err) {
      console.error(err);
      // Fallback
      const finalPayout = Math.round(SMUGGLERS_RUN.ENTRY_FEE_NEON * currentSectorConfig.rewardMultiplier);
      addNeon(finalPayout, "Smuggler's Run — Cash Out (Fallback)");
      setFinalPayout(finalPayout);
      setGameState('cashed_out');
    } finally {
      setIsBusy(false);
    }
  };

  const handleRunItBack = () => {
    setGameState('idle');
    setCurrentSector(0);
    setFinalPayout(0);
  };

  return (
    <div className="relative flex flex-col gap-4">
      <AnimatePresence>
        {flash && (
          <motion.div
            key={flash.id}
            initial={{ opacity: 0.55 }}
            animate={{ opacity: 0 }}
            transition={{ duration: 0.6, ease: 'easeOut' }}
            onAnimationComplete={() => setFlash(null)}
            className={`pointer-events-none fixed inset-0 z-50 ${
              flash.color === 'green' ? 'bg-toxic-green' : 'bg-danger-red'
            }`}
          />
        )}
      </AnimatePresence>

      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={onExit}
          className="flex items-center gap-1 text-xs font-bold text-neutral-300"
        >
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={2.5} />
          Hub
        </button>
        <p className="font-display text-sm font-bold uppercase tracking-wide text-danger-red">
          Smuggler's Run
        </p>
        <span className="text-xs font-medium tabular-nums text-neon-magenta">
          {Math.floor(neon).toLocaleString()} NEON
        </span>
      </div>

      <div className="panel-cut border border-danger-red/30 bg-danger-red/[0.05] p-4">
        <CarStage carImage={carImage} gameState={gameState} currentSector={currentSector} />
        <div className="mt-3">
          <SectorTrack currentSector={currentSector} gameState={gameState} />
        </div>
      </div>

      {gameState === 'idle' && (
        <IdleScreen canAffordFee={canAffordFee} onStartEngine={handleStartEngine} />
      )}

      {gameState === 'rolling' && (
        <RollingScreen sector={currentSector} chance={currentSectorConfig?.successChance ?? 0} />
      )}

      {gameState === 'decision' && currentSectorConfig && (
        <DecisionScreen
          currentSector={currentSector}
          isFinalSector={isFinalSector}
          currentLoot={currentLoot}
          nextSector={SMUGGLERS_RUN.SECTORS[currentSector]}
          isBusy={isBusy}
          onCashOut={handleCashOut}
          onPush={handlePushToNextSector}
        />
      )}

      {gameState === 'busted' && (
        <BustedScreen onBackToHub={onExit} onRunItBack={handleRunItBack} />
      )}

      {gameState === 'cashed_out' && (
        <CashedOutScreen
          payout={finalPayout}
          onBackToHub={onExit}
          onRunItBack={handleRunItBack}
        />
      )}
    </div>
  );
}

interface CarStageProps {
  carImage: string;
  gameState: GameState;
  /** Sectors cleared so far (the one being resolved while rolling) — sets how far up the
   * stage the car has pushed. */
  currentSector: number;
}

/** The player's own car, riding a "Mirrored Seamless Track" built from public/bg-tunnel.jpg — a
 * photo that isn't actually a tileable pattern, so a plain `repeat-x` exposed a hard seam every
 * tile. The fix, 3 layers back to front:
 *   1. `.smuggler-track` — a flex strip exactly double the stage's width (`w-[200%]`) holding
 *      two copies of the same image side by side, each `w-1/2` (i.e. exactly one stage-width).
 *      The second copy is horizontally mirrored (`-scale-x-100`), so the seam where they touch
 *      is the image meeting its own reflection — pixel-identical at the boundary, not two
 *      unrelated edges. The whole strip just translates from 0% to -50% (exactly one copy's
 *      width) and loops; that mirrored boundary is the only seam ever visible mid-scroll.
 *   2. A heavy static radial-gradient vignette, deliberately NOT part of the scrolling layer —
 *      without a fixed dark frame anchored behind the car regardless of where the loop
 *      currently is, a bright streak would periodically slide directly behind it and wreck its
 *      silhouette.
 *   3. The car itself — significantly larger now (`w-64`) so it reads as the hero of the scene,
 *      plus its grounding shadow, both absolutely centered above the vignette via z-index.
 * The car image renders at full, solid opacity — no mix-blend-mode — so it never washes out.
 * Rolling puts the car flat out (DrivingCar 'fast') and floors the track to 3s; a bust
 * desaturates/dims both the car and the track (as two independent filters, so they don't
 * compound into an over-darkened mess) and halts the scroll mid-frame. */
function CarStage({ carImage, gameState, currentSector }: CarStageProps) {
  const isRolling = gameState === 'rolling';
  const isBusted = gameState === 'busted';
  const isCashedOut = gameState === 'cashed_out';

  const stageRef = useRef<HTMLDivElement>(null);
  const [stageWidth, setStageWidth] = useState(0);
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(([entry]) => setStageWidth(entry.contentRect.width));
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  // Rolling opens with a nitro kick, then holds flat out for the rest of the sector.
  const [isKicking, setIsKicking] = useState(false);
  useEffect(() => {
    if (!isRolling) return;
    setIsKicking(true);
    const timer = window.setTimeout(() => setIsKicking(false), 700);
    return () => window.clearTimeout(timer);
  }, [isRolling, currentSector]);

  // A fresh run after a cash-out (car gone off the right edge) or a bust should start with the
  // car rolling in from the left, not reversing back across the stage — so every return to
  // idle remounts the car's mover and plays a drive-in from off-screen left.
  const [runKey, setRunKey] = useState(0);
  const previousStateRef = useRef(gameState);
  useEffect(() => {
    if (gameState === 'idle' && previousStateRef.current !== 'idle') setRunKey((key) => key + 1);
    previousStateRef.current = gameState;
  }, [gameState]);

  // Busted: the rear steps out once as it's forced to a stop.
  const [skidKey, setSkidKey] = useState(0);
  useEffect(() => {
    if (isBusted) setSkidKey((key) => key + 1);
  }, [isBusted]);

  // Weight shifts: squat as it floors it into a sector, nose dips as it eases off once the
  // sector is cleared or it's forced to stop.
  const [driveEvent, setDriveEvent] = useState<{ kind: DriveEvent; key: number }>({ kind: 'launch', key: 0 });
  useEffect(() => {
    const kind: DriveEvent | null =
      gameState === 'rolling' ? 'launch' : gameState === 'decision' || gameState === 'busted' ? 'brake' : null;
    if (kind) setDriveEvent((current) => ({ kind, key: current.key + 1 }));
  }, [gameState, currentSector]);

  const driveMode: DriveMode = isBusted
    ? 'stalled'
    : isRolling
      ? isKicking
        ? 'boost'
        : 'fast'
      : isCashedOut
        ? 'fast'
        : 'cruise';

  // Where the car sits on the stage, as a share of the free width: it starts back by the
  // entrance, gains ground with every sector cleared, lunges ahead while a sector resolves,
  // and on a cash-out pulls clean off the right edge. A bust leaves it where it was caught.
  const carWidth = Math.min(200, stageWidth * 0.54);
  const freeWidth = Math.max(0, stageWidth - carWidth);
  const clearedShare = Math.min(currentSector, TOTAL_SECTORS) / TOTAL_SECTORS;
  const share = isRolling ? 0.12 + clearedShare * 0.5 + 0.18 : 0.06 + clearedShare * 0.5;
  const carX = isCashedOut ? stageWidth + 24 : freeWidth * Math.min(share, 1);

  const roadSpeed = isBusted ? 'is-stopped' : isRolling || isCashedOut ? 'is-fast' : '';

  return (
    <div
      ref={stageRef}
      className={`relative h-48 overflow-hidden rounded-xl border border-white/5 ${
        isRolling ? 'smuggler-stage-siren' : ''
      }`}
    >
      {/* Layer 1 — the infinite mirrored tunnel. */}
      <div className="absolute inset-0 overflow-hidden">
        <div
          className={`smuggler-track flex h-full w-[200%] ${
            isRolling || isCashedOut ? 'is-rolling' : isBusted ? 'is-stopped' : ''
          } ${isBusted ? 'grayscale brightness-[0.4]' : ''}`}
        >
          <div className="h-full w-1/2 bg-[url('/bg-tunnel.jpg')] bg-cover bg-bottom bg-no-repeat" />
          <div className="h-full w-1/2 -scale-x-100 bg-[url('/bg-tunnel.jpg')] bg-cover bg-bottom bg-no-repeat" />
        </div>
      </div>

      {/* Layer 2 — vignette, so the car always sits on a calm dark field. */}
      <div className="pointer-events-none absolute inset-0 z-10 bg-[radial-gradient(ellipse_at_center,_transparent_0%,_rgba(0,0,0,0.85)_80%)]" />

      {/* Layer 3 — road surface with lane markings rushing under the car. */}
      <div className={`smuggler-road z-10 ${roadSpeed}`} aria-hidden="true" />

      {/* Layer 4 — the chase: red/blue light from behind while a sector resolves or once caught. */}
      {(isRolling || isBusted) && (
        <div className="smuggler-chase-light pointer-events-none absolute inset-y-0 left-0 z-10 w-1/2" aria-hidden="true" />
      )}

      {/* Layer 5 — the car itself. */}
      <motion.div
        key={runKey}
        className="absolute bottom-0 left-0 z-20"
        style={{ width: carWidth }}
        initial={runKey > 0 ? { x: -carWidth - 24 } : false}
        animate={{ x: carX }}
        transition={
          isCashedOut
            ? { duration: 1.1, ease: [0.5, 0, 0.9, 0.5] }
            : isBusted
              ? { type: 'spring', stiffness: 260, damping: 30 }
              : { type: 'spring', stiffness: 60, damping: 14 }
        }
      >
        <DrivingCar
          src={carImage}
          alt="Your convoy car"
          mode={driveMode}
          skidKey={skidKey}
          event={driveEvent.kind}
          eventKey={driveEvent.key}
        />
      </motion.div>
    </div>
  );
}

interface SectorTrackProps {
  currentSector: number;
  gameState: GameState;
}

/** 4 glowing nodes connected by a line — the whole run's map at a glance. Cleared sectors and
 * the line segment leading into them light up toxic-green, the sector currently being resolved
 * pulses amber (tense, outcome unknown yet), a bust marks its sector danger-red, and anything
 * further out just sits dim. Doubles as the idle-state preview (currentSector 0 — every node
 * renders 'upcoming', showing the odds/reward the player is about to commit to). */
function SectorTrack({ currentSector, gameState }: SectorTrackProps) {
  return (
    <div className="flex items-center">
      {SMUGGLERS_RUN.SECTORS.map((sector, index) => {
        const sectorNumber = index + 1;
        const status = getSectorStatus(sectorNumber, currentSector, gameState);
        const leftLineLit =
          index > 0 && getSectorStatus(sectorNumber - 1, currentSector, gameState) === 'cleared';

        return (
          <Fragment key={sectorNumber}>
            {index > 0 && (
              <div className="relative h-0.5 flex-1 overflow-hidden rounded-full bg-neutral-800">
                <div
                  className="absolute inset-y-0 left-0 h-full origin-left rounded-full bg-toxic-green shadow-[0_0_8px_rgba(57,255,20,0.7)] transition-transform duration-700 ease-out"
                  style={{ transform: `scaleX(${leftLineLit ? 1 : 0})` }}
                />
              </div>
            )}
            <SectorNode sectorNumber={sectorNumber} sector={sector} status={status} />
          </Fragment>
        );
      })}
    </div>
  );
}

interface SectorNodeProps {
  sectorNumber: number;
  sector: SmugglersRunSector;
  status: SectorStatus;
}

function SectorNode({ sectorNumber, sector, status }: SectorNodeProps) {
  const dotClass =
    status === 'cleared'
      ? 'border-toxic-green bg-toxic-green/20 text-toxic-green shadow-[0_0_14px_rgba(57,255,20,0.6)]'
      : status === 'active'
        ? 'border-amber bg-amber/15 text-amber animate-node-pulse'
        : status === 'busted'
          ? 'border-danger-red bg-danger-red/25 text-danger-red shadow-[0_0_14px_rgba(255,0,60,0.6)]'
          : 'border-neutral-700 bg-black/30 text-neutral-500';

  return (
    <div className="flex shrink-0 flex-col items-center gap-1.5">
      <div
        className={`flex h-10 w-10 items-center justify-center rounded-full border-2 font-display text-sm font-bold transition-colors duration-300 ${dotClass}`}
      >
        {status === 'cleared' ? (
          <Check className="h-4 w-4" strokeWidth={3} />
        ) : status === 'busted' ? (
          <X className="h-4 w-4" strokeWidth={3} />
        ) : (
          sectorNumber
        )}
      </div>
      <p className="text-[10px] font-medium tabular-nums text-neutral-500">
        {Math.round(sector.successChance * 100)}%
      </p>
      <p className="font-display text-[10px] font-bold tabular-nums text-neutral-400">
        ×{sector.rewardMultiplier}
      </p>
    </div>
  );
}

interface IdleScreenProps {
  canAffordFee: boolean;
  onStartEngine: () => void;
}

function IdleScreen({ canAffordFee, onStartEngine }: IdleScreenProps) {
  return (
    <div className="panel-cut border border-danger-red/40 bg-danger-red/[0.06] p-4 text-center">
      <p className="text-sm text-neutral-400">
        4 sectors between you and the drop-off. Every sector cleared is a choice: bank it, or push
        deeper for worse odds and a bigger cut.
      </p>

      <div className="mt-4 rounded-lg border border-neutral-800 bg-black/20 py-3">
        <p className="font-mono text-xs uppercase tracking-wider text-neutral-500">Entry fee</p>
        <p className="font-display text-2xl font-bold tabular-nums text-neon-magenta">
          {SMUGGLERS_RUN.ENTRY_FEE_NEON.toLocaleString()} NEON
        </p>
      </div>

      <motion.button
        type="button"
        onClick={onStartEngine}
        disabled={!canAffordFee}
        whileTap={canAffordFee ? { scale: 0.97 } : undefined}
        className="mt-4 h-12 w-full rounded-lg bg-danger-red text-sm font-semibold text-white transition-colors active:bg-danger-red/85 disabled:cursor-not-allowed disabled:bg-neutral-800 disabled:text-neutral-500"
      >
        Start engine
      </motion.button>
      {!canAffordFee && (
        <p className="mt-2 text-center text-xs text-danger-red">Not enough NEON</p>
      )}
    </div>
  );
}

interface RollingScreenProps {
  sector: number;
  chance: number;
}

/** The suspense beat while a sector resolves. The chase itself plays on the CarStage above
 * (nitro kick, flat out, police lights behind); this panel just says what's at stake and fills a
 * bar over the roll so the wait has a visible end. */
function RollingScreen({ sector, chance }: RollingScreenProps) {
  return (
    <div className="panel-cut border border-danger-red/50 bg-danger-red/[0.07] p-4">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-danger-red/30 bg-danger-red/10 text-danger-red">
          <Siren className="h-5 w-5" strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-display text-sm font-semibold uppercase tracking-wide text-neutral-100">
            Running sector {sector}
          </p>
          <p className="mt-0.5 text-sm text-neutral-500">
            Corp-Sec on your tail · {Math.round(chance * 100)}% to get through
          </p>
        </div>
      </div>
      {/* fills over the length of the roll, so the wait has a visible end */}
      <div className="mt-4 h-1 overflow-hidden rounded-full bg-neutral-800">
        <motion.div
          className="h-full origin-left rounded-full bg-danger-red"
          initial={{ scaleX: 0 }}
          animate={{ scaleX: 1 }}
          transition={{ duration: ROLL_DURATION_MS / 1000, ease: 'linear' }}
        />
      </div>
    </div>
  );
}

interface DecisionScreenProps {
  currentSector: number;
  isFinalSector: boolean;
  currentLoot: number;
  nextSector: SmugglersRunSector | undefined;
  isBusy: boolean;
  onCashOut: () => void;
  onPush: () => void;
}

/** The mandatory fork every cleared sector forces: bank the current haul, or push deeper for a
 * worse-odds, bigger multiplier. Cash Out and Push are deliberately the two biggest controls on
 * this whole screen — this decision is the entire game. */
function DecisionScreen({
  currentSector,
  isFinalSector,
  currentLoot,
  nextSector,
  isBusy,
  onCashOut,
  onPush,
}: DecisionScreenProps) {
  return (
    <div className="panel-cut border border-toxic-green/50 bg-toxic-green/[0.07] p-4">
      <div className="flex items-center justify-center gap-1.5 text-toxic-green">
        <ShieldCheck className="h-4 w-4" strokeWidth={1.75} />
        <p className="font-mono text-xs uppercase tracking-wider">Sector {currentSector} clear</p>
      </div>
      <p className="mt-2 text-center font-display text-4xl font-bold tabular-nums text-neutral-100">
        {currentLoot.toLocaleString()} <span className="text-neon-magenta">NEON</span>
      </p>
      <p className="mt-1 text-center text-sm text-neutral-500">Your haul so far</p>

      <div className="mt-5 flex flex-col gap-3">
        <motion.button
          type="button"
          onClick={onCashOut}
          disabled={isBusy}
          whileTap={!isBusy ? { scale: 0.98 } : undefined}
          className="flex h-14 flex-col items-center justify-center gap-0.5 rounded-lg bg-toxic-green text-black transition-colors active:bg-toxic-green/85 disabled:opacity-50"
        >
          <span className="text-sm font-semibold">Cash out</span>
          <span className="font-mono text-xs tabular-nums text-black/70">
            Bank {currentLoot.toLocaleString()} NEON
          </span>
        </motion.button>

        {isFinalSector || !nextSector ? (
          <p className="text-center text-sm text-neutral-500">Final sector cleared — nothing left to push into</p>
        ) : (
          <motion.button
            type="button"
            onClick={onPush}
            disabled={isBusy}
            whileTap={!isBusy ? { scale: 0.98 } : undefined}
            className="flex h-14 flex-col items-center justify-center gap-0.5 rounded-lg border border-danger-red/60 text-danger-red transition-colors active:bg-danger-red/10 disabled:opacity-50"
          >
            <span className="flex items-center gap-1.5 text-sm font-semibold">
              <TriangleAlert className="h-4 w-4" strokeWidth={1.75} />
              Push to sector {currentSector + 1}
            </span>
            <span className="font-mono text-xs tabular-nums text-danger-red/70">
              {Math.round(nextSector.successChance * 100)}% to clear · ×{nextSector.rewardMultiplier} reward
            </span>
          </motion.button>
        )}
      </div>
    </div>
  );
}

interface BustedScreenProps {
  onBackToHub: () => void;
  onRunItBack: () => void;
}

function BustedScreen({ onBackToHub, onRunItBack }: BustedScreenProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      className="panel-cut flex flex-col items-center gap-2 border border-danger-red/50 bg-danger-red/[0.08] p-6 text-center"
    >
      <Skull className="h-8 w-8 text-danger-red" strokeWidth={1.5} />
      <p className="mt-1 font-display text-xl font-bold uppercase tracking-wide text-danger-red">
        Busted
      </p>
      <p className="text-sm text-neutral-500">Corp-Sec seized the cargo. The entry fee is gone</p>
      <RunEndActions onRunItBack={onRunItBack} onBackToHub={onBackToHub} />
    </motion.div>
  );
}

interface CashedOutScreenProps {
  payout: number;
  onBackToHub: () => void;
  onRunItBack: () => void;
}

function CashedOutScreen({ payout, onBackToHub, onRunItBack }: CashedOutScreenProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      className="panel-cut flex flex-col items-center gap-2 border border-toxic-green/50 bg-toxic-green/[0.08] p-6 text-center"
    >
      <ShieldCheck className="h-8 w-8 text-toxic-green" strokeWidth={1.5} />
      <p className="mt-1 font-mono text-xs uppercase tracking-wider text-toxic-green">Delivered</p>
      <p className="font-display text-4xl font-bold tabular-nums text-neutral-100">
        +{payout.toLocaleString()} <span className="text-neon-magenta">NEON</span>
      </p>
      <RunEndActions onRunItBack={onRunItBack} onBackToHub={onBackToHub} />
    </motion.div>
  );
}

function RunEndActions({ onRunItBack, onBackToHub }: { onRunItBack: () => void; onBackToHub: () => void }) {
  return (
    <div className="mt-4 grid w-full grid-cols-2 gap-2">
      <button
        type="button"
        onClick={onBackToHub}
        className="h-11 rounded-lg border border-neutral-700 text-sm font-semibold text-neutral-300 active:bg-neutral-800"
      >
        Back to hub
      </button>
      <motion.button
        type="button"
        onClick={onRunItBack}
        whileTap={{ scale: 0.98 }}
        className="h-11 rounded-lg bg-neutral-100 text-sm font-semibold text-black active:bg-neutral-300"
      >
        Run it back
      </motion.button>
    </div>
  );
}
