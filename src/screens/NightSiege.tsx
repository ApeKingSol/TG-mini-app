import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Hourglass, Loader2, ShieldOff, Swords, Trophy, Truck, Zap } from 'lucide-react';
import {
  NIGHT_SIEGE,
  getNightSiegeTapDamage,
  getNightSiegeReward,
  isBossAttackAvailable,
  type SyndicateRole,
} from '../game/config/economy';
import { useGameStore } from '../game/store/GameStore';
import { DrivingCar, type DriveMode } from '../components/DrivingCar';
import {
  claimBossReward,
  fetchNightSiegeStatus,
  startRaid,
  submitDamage,
  type ConvoyStatus,
  type NightSiegeStatus,
} from '../game/mock/siegeApi';
import { track } from '../utils/analytics';

/** How long a floating damage number stays in the DOM — must match .animate-float-up's own
 * duration in index.css. */
const FLOAT_DURATION_MS = 800;
/** Same idea as FLOAT_DURATION_MS, matched to .animate-spark-explode's own duration. */
const SPARK_DURATION_MS = 250;
/** The HP bar is drawn as this many discrete blocks rather than one smooth fill. */
const HP_SEGMENT_COUNT = 20;
/** How often the shared Convoy status re-polls while idle — so another member's submitted
 * session (or a raid start / kill / expiry) shows up on its own. Paused during a raid. */
const IDLE_POLL_INTERVAL_MS = 5000;
/** The 3-2-1 before the strike window opens. Not part of the 15s — the clock only starts on GO. */
const COUNTDOWN_SECONDS = 3;
/** How long "TIME!" holds before the batch is sent. */
const TIME_UP_HOLD_MS = 700;

type TapPhase = 'idle' | 'countdown' | 'tapping' | 'time-up' | 'submitting' | 'results';

interface FloatingDamage {
  id: string;
  x: number;
  y: number;
  damage: number;
  /** A little sideways drift so a burst of numbers fans out instead of stacking. */
  drift: number;
}

interface Spark {
  id: string;
  x: number;
  y: number;
  rotation: number;
}

interface SessionResult {
  damage: number;
  hits: number;
  hpBefore: number;
  hpAfter: number;
  maxHp: number;
  error: string | null;
}

interface NightSiegeProps {
  /** Which Syndicate's shared Convoy to raid (see netlify/functions/night-siege.mts). */
  syndicateId: string;
  /** Drives the start-raid gate (Leader/Co-Leader only) and the reward preview. */
  myRole: SyndicateRole;
  /** Fired with the current boss's damageLog on every fetch — feeds SyndicateHub's roster. */
  onDamageLogUpdate?: (damageLog: Record<string, number>) => void;
}

/** HH:MM:SS — both the 8h attack cooldown and the 72h boss lifetime run past a minute. Clamps
 * non-finite input to 0 rather than showing "NaN:NaN:NaN". */
function formatCountdown(ms: number): string {
  const safeMs = Number.isFinite(ms) ? ms : 0;
  const totalSeconds = Math.max(0, Math.ceil(safeMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds
    .toString()
    .padStart(2, '0')}`;
}

/** A Syndicate-only World Boss raid. A raid exists only once the Leader or a Co-Leader starts
 * one; then any member gets one NIGHT_SIEGE.TAP_PHASE_SECONDS strike window per
 * NIGHT_SIEGE.ATTACK_COOLDOWN_MS. The strike runs full-screen (RaidOverlay): a 3-2-1, the timed
 * tapping window with live HP, then a results card. The session total is submitted to the server
 * in one batch when the clock runs out. Once the shared HP reaches 0, every member can claim
 * their role-tiered $NEON exactly once. */
export function NightSiege({ syndicateId, myRole, onDamageLogUpdate }: NightSiegeProps) {
  const carTier = useGameStore((state) => state.carTier);
  const lastBossAttackTime = useGameStore((state) => state.lastBossAttackTime);
  const recordBossAttack = useGameStore((state) => state.recordBossAttack);
  const lastClaimedBossId = useGameStore((state) => state.lastClaimedBossId);

  const [boss, setBoss] = useState<ConvoyStatus | null>(null);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [nextAttackAvailableAt, setNextAttackAvailableAt] = useState<number | null>(null);
  const [bossImageFailed, setBossImageFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [loadError, setLoadError] = useState<string | null>(null);

  const [isStartingRaid, setIsStartingRaid] = useState(false);
  const [startRaidError, setStartRaidError] = useState<string | null>(null);

  const [tapPhase, setTapPhase] = useState<TapPhase>('idle');
  const [countdownLeft, setCountdownLeft] = useState(COUNTDOWN_SECONDS);
  const [tapSecondsLeft, setTapSecondsLeft] = useState<number>(NIGHT_SIEGE.TAP_PHASE_SECONDS);
  const [sessionDamage, setSessionDamage] = useState(0);
  const [floatingNumbers, setFloatingNumbers] = useState<FloatingDamage[]>([]);
  const [sparks, setSparks] = useState<Spark[]>([]);
  const [hitCount, setHitCount] = useState(0);
  const [hitDirection, setHitDirection] = useState<1 | -1>(1);
  const [sessionResult, setSessionResult] = useState<SessionResult | null>(null);
  const [attackError, setAttackError] = useState<string | null>(null);

  const [isClaiming, setIsClaiming] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimedAmount, setClaimedAmount] = useState<number | null>(null);

  const bossWrapperRef = useRef<HTMLDivElement>(null);
  // Refs so the timers and the end-of-session handler read the true latest values, not a value
  // captured by a stale closure.
  const sessionDamageRef = useRef(0);
  const hitCountRef = useRef(0);
  const sessionEndedRef = useRef(false);
  const hpAtStartRef = useRef(0);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  const applyStatus = (status: NightSiegeStatus) => {
    setLoadError(null);
    setHasLoadedOnce(true);
    setBoss(status.boss);
    setNextAttackAvailableAt(status.nextAttackAvailableAt);
    onDamageLogUpdate?.(status.boss?.damageLog ?? {});
  };

  const handleFetchError = (err: unknown) => {
    setHasLoadedOnce(true);
    setLoadError(err instanceof Error ? err.message.toUpperCase() : 'COULD NOT REACH NIGHT SIEGE');
  };

  useEffect(() => {
    fetchNightSiegeStatus(syndicateId).then(applyStatus).catch(handleFetchError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syndicateId]);

  // Idle polling — paused during a raid, where the local session total is the source of truth
  // until it's submitted.
  useEffect(() => {
    if (tapPhase !== 'idle') return;
    const intervalId = window.setInterval(() => {
      fetchNightSiegeStatus(syndicateId).then(applyStatus).catch(handleFetchError);
    }, IDLE_POLL_INTERVAL_MS);
    return () => window.clearInterval(intervalId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syndicateId, tapPhase]);

  const isBossDefeated = boss !== null && boss.currentHp <= 0;
  const alreadyClaimed =
    claimedAmount !== null || (boss !== null && (boss.alreadyClaimed || lastClaimedBossId === boss.bossId));
  const canStartRaid = myRole !== 'member';

  // The server's view of the cooldown wins once we have it; before the first fetch, fall back to
  // the local mirror (NaN/null-safe via isBossAttackAvailable).
  const effectiveNextAttackAt: number | null =
    nextAttackAvailableAt !== null
      ? nextAttackAvailableAt
      : isBossAttackAvailable(lastBossAttackTime, now)
        ? null
        : Number(lastBossAttackTime) + NIGHT_SIEGE.ATTACK_COOLDOWN_MS;
  const canAttackByCooldown = effectiveNextAttackAt === null || now >= effectiveNextAttackAt;
  const canAttack = canAttackByCooldown && boss !== null && !isBossDefeated;
  const msUntilNextAttack = canAttackByCooldown ? 0 : Math.max(0, effectiveNextAttackAt! - now);
  const tapDamagePerHit = getNightSiegeTapDamage(carTier);
  const projectedReward = getNightSiegeReward(myRole);

  const handleStartRaid = async () => {
    if (!canStartRaid || isStartingRaid) return;
    setStartRaidError(null);
    setIsStartingRaid(true);
    try {
      const status = await startRaid(syndicateId);
      track('siege_raid_started');
      setClaimedAmount(null);
      applyStatus(status);
    } catch (err) {
      setStartRaidError(err instanceof Error ? err.message.toUpperCase() : 'START FAILED');
    } finally {
      setIsStartingRaid(false);
    }
  };

  const handleBeginRaid = () => {
    if (!canAttack || tapPhase !== 'idle' || !boss) return;
    sessionEndedRef.current = false;
    sessionDamageRef.current = 0;
    hitCountRef.current = 0;
    hpAtStartRef.current = boss.currentHp;
    setSessionDamage(0);
    setFloatingNumbers([]);
    setSparks([]);
    setHitCount(0);
    setSessionResult(null);
    setAttackError(null);
    setCountdownLeft(COUNTDOWN_SECONDS);
    setTapSecondsLeft(NIGHT_SIEGE.TAP_PHASE_SECONDS);
    setTapPhase('countdown');
  };

  // 3-2-1, then GO opens the strike window.
  useEffect(() => {
    if (tapPhase !== 'countdown') return;
    if (countdownLeft <= 0) {
      setTapPhase('tapping');
      return;
    }
    const timeoutId = window.setTimeout(() => setCountdownLeft((seconds) => seconds - 1), 750);
    return () => window.clearTimeout(timeoutId);
  }, [tapPhase, countdownLeft]);

  const handleBossTap = (event: PointerEvent<HTMLDivElement>) => {
    if (tapPhase !== 'tapping') return;

    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    sessionDamageRef.current += tapDamagePerHit;
    hitCountRef.current += 1;
    setSessionDamage(sessionDamageRef.current);
    setHitCount(hitCountRef.current);

    const wrapperRect = bossWrapperRef.current?.getBoundingClientRect();
    if (wrapperRect && wrapperRect.width > 0) {
      setHitDirection(event.clientX < wrapperRect.left + wrapperRect.width / 2 ? 1 : -1);
    }

    const damageId = crypto.randomUUID();
    const drift = Math.round((Math.random() - 0.5) * 60);
    setFloatingNumbers((prev) => [...prev.slice(-14), { id: damageId, x, y, damage: tapDamagePerHit, drift }]);
    window.setTimeout(() => {
      setFloatingNumbers((prev) => prev.filter((entry) => entry.id !== damageId));
    }, FLOAT_DURATION_MS);

    const sparkId = crypto.randomUUID();
    const rotation = Math.round(Math.random() * 360);
    setSparks((prev) => [...prev.slice(-10), { id: sparkId, x, y, rotation }]);
    window.setTimeout(() => {
      setSparks((prev) => prev.filter((entry) => entry.id !== sparkId));
    }, SPARK_DURATION_MS);
  };

  // The strike clock — ticks once a second while tapping.
  useEffect(() => {
    if (tapPhase !== 'tapping' || tapSecondsLeft <= 0) return;
    const timeoutId = window.setTimeout(() => setTapSecondsLeft((seconds) => seconds - 1), 1000);
    return () => window.clearTimeout(timeoutId);
  }, [tapPhase, tapSecondsLeft]);

  // Fires exactly once, when the clock hits 0: hold "TIME!"...
  useEffect(() => {
    if (tapPhase === 'tapping' && tapSecondsLeft === 0 && !sessionEndedRef.current) {
      sessionEndedRef.current = true;
      setTapPhase('time-up');
    }
  }, [tapPhase, tapSecondsLeft]);

  // ...then send the batch.
  useEffect(() => {
    if (tapPhase !== 'time-up') return;
    const timeoutId = window.setTimeout(() => void endTapSession(), TIME_UP_HOLD_MS);
    return () => window.clearTimeout(timeoutId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tapPhase]);

  const endTapSession = async () => {
    setTapPhase('submitting');
    const finalDamage = sessionDamageRef.current;
    const hpBefore = hpAtStartRef.current;
    const maxHp = boss?.maxHp ?? NIGHT_SIEGE.BOSS_MAX_HP;
    try {
      const status = await submitDamage(syndicateId, finalDamage, carTier);
      applyStatus(status);
      recordBossAttack(Date.now());
      setSessionResult({
        damage: finalDamage,
        hits: hitCountRef.current,
        hpBefore,
        hpAfter: status.boss ? Math.max(0, status.boss.currentHp) : Math.max(0, hpBefore - finalDamage),
        maxHp: status.boss?.maxHp ?? maxHp,
        error: null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message.toUpperCase() : 'SUBMIT FAILED';
      setAttackError(message);
      setSessionResult({
        damage: finalDamage,
        hits: hitCountRef.current,
        hpBefore,
        hpAfter: hpBefore,
        maxHp,
        error: message,
      });
    } finally {
      setTapPhase('results');
    }
  };

  const handleCloseResults = () => {
    setTapPhase('idle');
    setFloatingNumbers([]);
    setSparks([]);
  };

  const handleClaim = async () => {
    if (!boss || isClaiming) return;
    setClaimError(null);
    setIsClaiming(true);
    try {
      const result = await claimBossReward(syndicateId);
      track('siege_reward_claimed');
      setClaimedAmount(result.rewardNeon ?? projectedReward);
      setBoss((prev) => (prev ? { ...prev, alreadyClaimed: true } : prev));
    } catch (err) {
      setClaimError(err instanceof Error ? err.message.toUpperCase() : 'CLAIM FAILED');
    } finally {
      setIsClaiming(false);
    }
  };

  const msUntilExpiry =
    boss && Number.isFinite(boss.bossExpiresAt) ? boss.bossExpiresAt - now : 0;
  const isRaidOpen = tapPhase !== 'idle';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <span className="h-px flex-1 bg-gradient-to-r from-transparent to-danger-red/50" />
        <p className="font-display text-sm font-bold uppercase tracking-[0.2em] text-danger-red">
          Night Siege
        </p>
        <span className="h-px flex-1 bg-gradient-to-l from-transparent to-danger-red/50" />
      </div>

      {!hasLoadedOnce ? (
        <LoadingPanel />
      ) : boss === null ? (
        <NoActiveRaidPanel
          canStartRaid={canStartRaid}
          isStartingRaid={isStartingRaid}
          startRaidError={startRaidError}
          loadError={loadError}
          onStartRaid={handleStartRaid}
        />
      ) : isBossDefeated ? (
        <BossDefeatedPanel
          boss={boss}
          alreadyClaimed={alreadyClaimed}
          claimedAmount={claimedAmount}
          isClaiming={isClaiming}
          claimError={claimError}
          projectedReward={projectedReward}
          canStartRaid={canStartRaid}
          isStartingRaid={isStartingRaid}
          startRaidError={startRaidError}
          bossImageFailed={bossImageFailed}
          onBossImageError={() => setBossImageFailed(true)}
          onClaim={handleClaim}
          onStartRaid={handleStartRaid}
        />
      ) : (
        <AttackIdlePanel
          boss={boss}
          msUntilExpiry={msUntilExpiry}
          canAttack={canAttack}
          msUntilNextAttack={msUntilNextAttack}
          tapDamagePerHit={tapDamagePerHit}
          carTier={carTier}
          attackError={attackError}
          bossImageFailed={bossImageFailed}
          onBossImageError={() => setBossImageFailed(true)}
          onBeginRaid={handleBeginRaid}
        />
      )}

      {createPortal(
        <AnimatePresence>
          {isRaidOpen && boss && (
            <RaidOverlay
              key="raid"
              tapPhase={tapPhase}
              countdownLeft={countdownLeft}
              tapSecondsLeft={tapSecondsLeft}
              sessionDamage={sessionDamage}
              tapDamagePerHit={tapDamagePerHit}
              hpAtStart={hpAtStartRef.current}
              maxHp={boss.maxHp}
              floatingNumbers={floatingNumbers}
              sparks={sparks}
              hitCount={hitCount}
              hitDirection={hitDirection}
              bossWrapperRef={bossWrapperRef}
              onBossTap={handleBossTap}
              bossImageFailed={bossImageFailed}
              onBossImageError={() => setBossImageFailed(true)}
              result={sessionResult}
              onClose={handleCloseResults}
            />
          )}
        </AnimatePresence>,
        document.body,
      )}
    </div>
  );
}

interface HpBarProps {
  hp: number;
  maxHp: number;
  /** A trailing "ghost" segment showing HP just lost — e.g. the start-of-session value. */
  ghostHp?: number;
  compact?: boolean;
}

/** Segmented boss health bar. Segments between `hp` and `ghostHp` render as a pale "just lost"
 * strip so damage reads at a glance. */
function HpBar({ hp, maxHp, ghostHp, compact = false }: HpBarProps) {
  const safeMax = Math.max(1, maxHp);
  const filled = Math.ceil((Math.max(0, hp) / safeMax) * HP_SEGMENT_COUNT);
  const ghost = ghostHp !== undefined ? Math.ceil((Math.max(0, ghostHp) / safeMax) * HP_SEGMENT_COUNT) : filled;
  return (
    <div className={`flex ${compact ? 'gap-[2px]' : 'gap-[3px]'}`}>
      {Array.from({ length: HP_SEGMENT_COUNT }).map((_, index) => (
        <div
          key={index}
          className={`${compact ? 'h-2.5' : 'h-3.5'} flex-1 rounded-[2px] transition-colors duration-300 ${
            index < filled
              ? 'bg-danger-red shadow-[0_0_6px_rgba(255,0,60,0.6)]'
              : index < ghost
                ? 'bg-amber/70'
                : 'bg-neutral-800/90'
          }`}
        />
      ))}
    </div>
  );
}

/** The scene every boss state shares: the convoy's street at night behind a dark wash, so the
 * idle, defeated and raid views all read as the same place. */
function StageBackdrop({ moving = false }: { moving?: boolean }) {
  return (
    <>
      <div className="absolute inset-0 overflow-hidden">
        <div className={`flex h-full w-[200%] ${moving ? 'siege-scroll-track' : ''}`}>
          <div className="h-full w-1/2 bg-[url('/background_syndicat.jpg')] bg-cover bg-bottom" />
          <div className="h-full w-1/2 -scale-x-100 bg-[url('/background_syndicat.jpg')] bg-cover bg-bottom" />
        </div>
      </div>
      <div className="absolute inset-0 bg-[linear-gradient(to_bottom,rgba(8,8,10,0.92),rgba(8,8,10,0.55)_45%,rgba(8,8,10,0.9))]" />
    </>
  );
}

function LoadingPanel() {
  return (
    <div className="panel-cut flex flex-col items-center gap-3 border border-neutral-800 bg-bg-panel/80 py-10">
      <Loader2 className="h-6 w-6 animate-spin text-danger-red" strokeWidth={2} />
      <p className="text-xs text-neutral-500">Scanning for hostiles...</p>
    </div>
  );
}

interface NoActiveRaidPanelProps {
  canStartRaid: boolean;
  isStartingRaid: boolean;
  startRaidError: string | null;
  loadError: string | null;
  onStartRaid: () => void;
}

/** No Convoy is up — the Leader or a Co-Leader has to start one. */
function NoActiveRaidPanel({
  canStartRaid,
  isStartingRaid,
  startRaidError,
  loadError,
  onStartRaid,
}: NoActiveRaidPanelProps) {
  return (
    <div className="panel-cut relative overflow-hidden border border-neutral-800 bg-bg-panel">
      <StageBackdrop />
      <div className="relative flex flex-col items-center gap-3 p-6 text-center">
        <ShieldOff className="h-9 w-9 text-neutral-500" strokeWidth={1.5} />
        <p className="font-display text-sm font-bold uppercase tracking-wider text-neutral-300">
          No Active Raid
        </p>
        {loadError && <p className="text-xs font-medium text-danger-red">{loadError}</p>}
        {canStartRaid ? (
          <>
            <p className="max-w-[16rem] text-sm text-neutral-400">
              Spot the next Corporate Convoy and rally the Syndicate. It has{' '}
              {NIGHT_SIEGE.BOSS_LIFETIME_MS / 3_600_000}h before it escapes.
            </p>
            {startRaidError && startRaidError !== loadError && (
              <p className="text-xs font-medium text-danger-red">{startRaidError}</p>
            )}
            <motion.button
              type="button"
              onClick={onStartRaid}
              disabled={isStartingRaid}
              whileTap={!isStartingRaid ? { scale: 0.97 } : undefined}
              className="panel-cut-sm mt-1 w-full border-2 border-danger-red bg-danger-red/15 py-3 font-display text-sm font-bold uppercase tracking-wider text-danger-red transition-opacity disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isStartingRaid ? 'Starting...' : 'Start Raid'}
            </motion.button>
          </>
        ) : (
          <p className="max-w-[16rem] text-sm text-neutral-400">
            Waiting for the Leader or a Co-Leader to start a raid.
          </p>
        )}
      </div>
    </div>
  );
}

interface BossDefeatedPanelProps {
  boss: ConvoyStatus;
  alreadyClaimed: boolean;
  claimedAmount: number | null;
  isClaiming: boolean;
  claimError: string | null;
  projectedReward: number;
  canStartRaid: boolean;
  isStartingRaid: boolean;
  startRaidError: string | null;
  bossImageFailed: boolean;
  onBossImageError: () => void;
  onClaim: () => void;
  onStartRaid: () => void;
}

/** The Convoy is down: the wreck smokes on the street, every member claims their cut once, and
 * the Leader or a Co-Leader can start the next raid. */
function BossDefeatedPanel({
  boss,
  alreadyClaimed,
  claimedAmount,
  isClaiming,
  claimError,
  projectedReward,
  canStartRaid,
  isStartingRaid,
  startRaidError,
  bossImageFailed,
  onBossImageError,
  onClaim,
  onStartRaid,
}: BossDefeatedPanelProps) {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.3 }}
      className="panel-cut relative overflow-hidden border-2 border-toxic-green/70 bg-bg-panel"
    >
      <StageBackdrop />
      <div className="relative flex flex-col items-center gap-3 p-5 text-center">
        <p className="flex items-center gap-2 font-display text-base font-bold uppercase tracking-wider text-toxic-green">
          <Trophy className="h-5 w-5" strokeWidth={1.75} />
          Convoy Destroyed
        </p>
        <HpBar hp={0} maxHp={boss.maxHp} compact />
        <div className="w-full">
          <BossPortrait
            failed={bossImageFailed}
            onError={onBossImageError}
            mode="stalled"
            className="mx-auto w-72 max-w-full"
          />
        </div>
        <p className="text-sm text-neutral-300">
          The Syndicate took it down. Every member claims the kill bounty once.
        </p>

        {claimError && <p className="text-xs font-medium text-danger-red">{claimError}</p>}

        <AnimatePresence mode="wait" initial={false}>
          {claimedAmount !== null ? (
            <motion.p
              key="claimed"
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ type: 'spring', stiffness: 300, damping: 16 }}
              className="font-display text-2xl font-bold tabular-nums text-neon-magenta"
            >
              +{claimedAmount} NEON
            </motion.p>
          ) : (
            <motion.button
              key="claim"
              type="button"
              onClick={onClaim}
              disabled={alreadyClaimed || isClaiming}
              whileTap={!alreadyClaimed && !isClaiming ? { scale: 0.97 } : undefined}
              className={`panel-cut-sm w-full border-2 py-3 font-display text-sm font-bold uppercase tracking-wider transition-colors disabled:cursor-not-allowed ${
                alreadyClaimed
                  ? 'border-toxic-green/30 bg-toxic-green/5 text-toxic-green/60'
                  : 'border-toxic-green bg-toxic-green/15 text-toxic-green'
              }`}
            >
              {alreadyClaimed ? 'Reward Claimed' : isClaiming ? 'Claiming...' : `Claim ${projectedReward} NEON`}
            </motion.button>
          )}
        </AnimatePresence>

        {canStartRaid ? (
          <>
            {startRaidError && <p className="text-xs font-medium text-danger-red">{startRaidError}</p>}
            <button
              type="button"
              onClick={onStartRaid}
              disabled={isStartingRaid}
              className="font-mono text-[11px] uppercase tracking-wider text-neutral-400 underline decoration-dotted underline-offset-4 disabled:opacity-50"
            >
              {isStartingRaid ? 'Starting...' : 'Start next raid'}
            </button>
          </>
        ) : (
          <p className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
            A Leader or Co-Leader starts the next raid
          </p>
        )}
      </div>
    </motion.div>
  );
}

interface BossPortraitProps {
  failed: boolean;
  onError: () => void;
  hitKey?: number;
  hitDirection?: 1 | -1;
  mode?: DriveMode;
  className?: string;
}

/** The Corporate Convoy sprite (a real cutout), driven by DrivingCar. Falls back to a Truck icon
 * if /boss-convoy.webp is missing. */
function BossPortrait({
  failed,
  onError,
  hitKey = 0,
  hitDirection = 1,
  mode = 'fast',
  className = 'w-[22rem] max-w-[92vw]',
}: BossPortraitProps) {
  if (failed) {
    return (
      <div className="flex h-40 items-center justify-center">
        <Truck className="h-24 w-24 text-danger-red/70" strokeWidth={1.1} />
      </div>
    );
  }

  return (
    <DrivingCar
      src="/boss-convoy.webp"
      alt="Corporate Convoy"
      mode={mode}
      hitKey={hitKey}
      onImageError={onError}
      className={className}
      style={{ '--pipe-y': '70%', '--hit-dir': hitDirection } as CSSProperties}
    />
  );
}

interface AttackIdlePanelProps {
  boss: ConvoyStatus;
  msUntilExpiry: number;
  canAttack: boolean;
  msUntilNextAttack: number;
  tapDamagePerHit: number;
  carTier: number;
  attackError: string | null;
  bossImageFailed: boolean;
  onBossImageError: () => void;
  onBeginRaid: () => void;
}

/** A raid is live: the convoy idles on its street with the shared HP bar over it, and below it
 * either the Attack button or the countdown to this member's next strike window. */
function AttackIdlePanel({
  boss,
  msUntilExpiry,
  canAttack,
  msUntilNextAttack,
  tapDamagePerHit,
  carTier,
  attackError,
  bossImageFailed,
  onBossImageError,
  onBeginRaid,
}: AttackIdlePanelProps) {
  const hpPercent = Math.max(0, Math.min(100, (boss.currentHp / Math.max(1, boss.maxHp)) * 100));
  const cooldownProgress = canAttack ? 1 : 1 - msUntilNextAttack / NIGHT_SIEGE.ATTACK_COOLDOWN_MS;

  return (
    <div className="flex flex-col gap-3">
      <div className="panel-cut relative overflow-hidden border border-danger-red/40 bg-bg-panel">
        <StageBackdrop />
        <div className="relative p-4">
          <div className="flex items-center justify-between font-mono text-[11px] uppercase tracking-wider">
            <span className="text-neutral-400">Corporate Convoy</span>
            <span className="font-bold tabular-nums text-danger-red">{hpPercent.toFixed(hpPercent < 10 ? 1 : 0)}%</span>
          </div>
          <div className="mt-2">
            <HpBar hp={boss.currentHp} maxHp={boss.maxHp} />
          </div>
          <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] tabular-nums text-neutral-500">
            <span>
              {boss.currentHp.toLocaleString()} / {boss.maxHp.toLocaleString()} HP
            </span>
            <span className="flex items-center gap-1">
              <Hourglass className="h-2.5 w-2.5" strokeWidth={2} />
              escapes in {formatCountdown(msUntilExpiry)}
            </span>
          </div>

          <div className="relative mt-3">
            {/* headlight wash under the truck so it sits in the scene, not pasted on top */}
            <div className="pointer-events-none absolute inset-x-[8%] bottom-[6%] h-8 rounded-[50%] bg-danger-red/15 blur-xl" />
            <BossPortrait
              failed={bossImageFailed}
              onError={onBossImageError}
              mode="idle"
              className="mx-auto w-full max-w-[20rem]"
            />
          </div>

          <div className="mt-1 flex items-center justify-center gap-4 font-mono text-[11px] text-neutral-400">
            <span className="flex items-center gap-1">
              <Zap className="h-3 w-3 text-amber" strokeWidth={2} />
              Tier {carTier}: <span className="text-amber">{tapDamagePerHit.toLocaleString()}</span> / tap
            </span>
            <span>{NIGHT_SIEGE.TAP_PHASE_SECONDS}s strike · every {NIGHT_SIEGE.ATTACK_COOLDOWN_MS / 3_600_000}h</span>
          </div>
        </div>
      </div>

      {attackError && <p className="text-center text-xs font-medium text-danger-red">{attackError}</p>}

      {canAttack ? (
        <motion.button
          type="button"
          onClick={onBeginRaid}
          whileTap={{ scale: 0.97 }}
          animate={{
            boxShadow: [
              '0 0 10px 0 rgba(255,0,60,0.25)',
              '0 0 22px 2px rgba(255,0,60,0.45)',
              '0 0 10px 0 rgba(255,0,60,0.25)',
            ],
          }}
          transition={{ boxShadow: { duration: 1.8, repeat: Infinity, ease: 'easeInOut' } }}
          className="panel-cut flex items-center justify-center gap-2 border-2 border-danger-red bg-danger-red/15 py-4 font-display text-base font-bold uppercase tracking-wider text-danger-red"
        >
          <Swords className="h-5 w-5" strokeWidth={2.25} />
          Attack
        </motion.button>
      ) : (
        <div className="panel-cut relative overflow-hidden border border-neutral-700 bg-bg-panel/90 py-3 text-center">
          <div
            className="absolute inset-y-0 left-0 w-full origin-left bg-danger-red/10"
            style={{ transform: `scaleX(${Math.max(0, Math.min(1, cooldownProgress))})` }}
          />
          <p className="relative font-mono text-[11px] uppercase tracking-wider text-neutral-500">Next strike in</p>
          <p className="relative font-display text-lg font-bold tabular-nums text-neutral-200">
            {formatCountdown(msUntilNextAttack)}
          </p>
        </div>
      )}
    </div>
  );
}

interface RaidOverlayProps {
  tapPhase: TapPhase;
  countdownLeft: number;
  tapSecondsLeft: number;
  sessionDamage: number;
  tapDamagePerHit: number;
  hpAtStart: number;
  maxHp: number;
  floatingNumbers: FloatingDamage[];
  sparks: Spark[];
  hitCount: number;
  hitDirection: 1 | -1;
  bossWrapperRef: RefObject<HTMLDivElement | null>;
  onBossTap: (event: PointerEvent<HTMLDivElement>) => void;
  bossImageFailed: boolean;
  onBossImageError: () => void;
  result: SessionResult | null;
  onClose: () => void;
}

/** The strike itself, full-screen so the whole phone is the tap target and nothing scrolls:
 * a 3-2-1, then the timed window — the convoy speeding down the street, live HP and damage up
 * top, a draining clock bar, a hit counter, and per-tap numbers, sparks, recoil and a small
 * camera shake. "TIME!" closes the window, the batch is sent, and a results card shows what
 * this strike took off the Convoy. */
function RaidOverlay({
  tapPhase,
  countdownLeft,
  tapSecondsLeft,
  sessionDamage,
  tapDamagePerHit,
  hpAtStart,
  maxHp,
  floatingNumbers,
  sparks,
  hitCount,
  hitDirection,
  bossWrapperRef,
  onBossTap,
  bossImageFailed,
  onBossImageError,
  result,
  onClose,
}: RaidOverlayProps) {
  const liveHp = Math.max(0, hpAtStart - sessionDamage);
  const isTapping = tapPhase === 'tapping';
  const isUrgent = isTapping && tapSecondsLeft <= 5;
  const clockFraction = tapPhase === 'countdown' ? 1 : tapSecondsLeft / NIGHT_SIEGE.TAP_PHASE_SECONDS;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25 }}
      className="fixed inset-0 z-[9000] flex select-none flex-col bg-bg-deep"
      style={{ touchAction: 'manipulation' }}
    >
      <StageBackdrop moving={tapPhase !== 'results'} />

      {/* HUD */}
      <div
        className="relative z-20 px-4"
        style={{ paddingTop: 'max(16px, env(safe-area-inset-top))' }}
      >
        <div className="flex items-end justify-between">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-wider text-neutral-500">Time</p>
            <p
              className={`font-display text-3xl font-bold tabular-nums leading-none ${
                isUrgent ? 'text-danger-red' : 'text-neutral-100'
              }`}
            >
              {String(tapSecondsLeft).padStart(2, '0')}
              <span className="text-base text-neutral-500">s</span>
            </p>
          </div>
          <div className="text-right">
            <p className="font-mono text-[10px] uppercase tracking-wider text-neutral-500">Damage</p>
            <motion.p
              key={hitCount}
              initial={hitCount > 0 ? { scale: 1.15 } : false}
              animate={{ scale: 1 }}
              transition={{ duration: 0.15 }}
              className="origin-right font-display text-3xl font-bold tabular-nums leading-none text-amber"
            >
              {sessionDamage.toLocaleString()}
            </motion.p>
          </div>
        </div>

        <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-neutral-800">
          <div
            className={`h-full w-full origin-left rounded-full ${isUrgent ? 'bg-danger-red' : 'bg-neon-cyan'}`}
            style={{
              transform: `scaleX(${clockFraction})`,
              transition: isTapping ? 'transform 1s linear' : 'none',
            }}
          />
        </div>

        <div className="mt-3">
          <div className="mb-1 flex items-center justify-between font-mono text-[10px] uppercase tracking-wider">
            <span className="text-neutral-500">Corporate Convoy</span>
            <span className="tabular-nums text-danger-red">
              {liveHp.toLocaleString()} HP
            </span>
          </div>
          <HpBar hp={liveHp} maxHp={maxHp} ghostHp={hpAtStart} compact />
        </div>
      </div>

      {/* Arena — the whole middle of the screen takes taps */}
      <div
        data-siege-arena
        onPointerDown={isTapping ? onBossTap : undefined}
        className={`relative z-10 flex flex-1 items-center justify-center overflow-hidden ${
          isTapping ? 'cursor-pointer' : ''
        }`}
      >
        <div key={hitCount} className={`relative ${hitCount > 0 ? 'siege-cam-shake' : ''}`}>
          <div ref={bossWrapperRef} className="relative">
            <div
              key={`glow-${hitCount}`}
              className={`pointer-events-none absolute inset-0 -z-10 scale-125 rounded-full bg-[radial-gradient(ellipse_60%_55%_at_50%_55%,rgba(255,0,60,0.55),transparent_70%)] opacity-0 ${
                hitCount > 0 ? 'animate-hit-glow' : ''
              }`}
            />
            <BossPortrait
              failed={bossImageFailed}
              onError={onBossImageError}
              hitKey={hitCount}
              hitDirection={hitDirection}
              mode={tapPhase === 'results' && result && result.hpAfter <= 0 ? 'stalled' : 'fast'}
            />
          </div>
        </div>

        {floatingNumbers.map((entry) => (
          <span
            key={entry.id}
            className="animate-float-up pointer-events-none absolute z-20 font-display text-2xl font-bold text-amber [text-shadow:0_2px_8px_rgba(0,0,0,0.9)]"
            style={{ left: `${entry.x + entry.drift}px`, top: `${entry.y}px` }}
          >
            -{entry.damage.toLocaleString()}
          </span>
        ))}
        {sparks.map((spark) => (
          <div
            key={spark.id}
            className="animate-spark-explode pointer-events-none absolute z-20 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-amber"
            style={
              {
                left: `${spark.x}px`,
                top: `${spark.y}px`,
                '--spark-rotation': `${spark.rotation}deg`,
              } as CSSProperties
            }
          />
        ))}

        {/* hit counter */}
        {isTapping && (
          <div className="pointer-events-none absolute inset-x-0 bottom-8 flex flex-col items-center">
            {hitCount > 0 ? (
              <motion.p
                key={hitCount}
                initial={{ scale: 1.4, opacity: 0.6 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ duration: 0.18 }}
                className="font-display text-2xl font-bold tabular-nums text-neutral-100 [text-shadow:0_2px_10px_rgba(0,0,0,0.9)]"
              >
                {hitCount} <span className="text-sm text-neutral-400">hits</span>
              </motion.p>
            ) : (
              <p className="font-mono text-xs uppercase tracking-wider text-neutral-300">
                Tap anywhere — {tapDamagePerHit.toLocaleString()} per hit
              </p>
            )}
          </div>
        )}

        {/* 3-2-1-GO */}
        <AnimatePresence>
          {tapPhase === 'countdown' && (
            <motion.div
              key={`count-${countdownLeft}`}
              initial={{ scale: 2.2, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.6, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 360, damping: 22 }}
              className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center"
            >
              <span className="font-display text-7xl font-bold text-neutral-100 [text-shadow:0_0_24px_rgba(255,0,60,0.8)]">
                {countdownLeft > 0 ? countdownLeft : 'GO'}
              </span>
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {isTapping && tapSecondsLeft === NIGHT_SIEGE.TAP_PHASE_SECONDS && hitCount === 0 && (
            <motion.div
              key="go"
              initial={{ scale: 0.6, opacity: 1 }}
              animate={{ scale: 1.6, opacity: 0 }}
              transition={{ duration: 0.6, ease: 'easeOut' }}
              className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center"
            >
              <span className="font-display text-7xl font-bold text-danger-red">GO</span>
            </motion.div>
          )}
        </AnimatePresence>

        {/* TIME! / transmitting */}
        <AnimatePresence>
          {(tapPhase === 'time-up' || tapPhase === 'submitting') && (
            <motion.div
              key="time-up"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/60"
            >
              {tapPhase === 'time-up' ? (
                <motion.span
                  initial={{ scale: 1.8, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={{ type: 'spring', stiffness: 400, damping: 20 }}
                  className="font-display text-5xl font-bold tracking-wider text-neutral-100"
                >
                  TIME!
                </motion.span>
              ) : (
                <>
                  <Loader2 className="h-8 w-8 animate-spin text-danger-red" strokeWidth={2} />
                  <p className="font-mono text-xs uppercase tracking-wider text-neutral-300">
                    Transmitting damage…
                  </p>
                </>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Results */}
      <AnimatePresence>
        {tapPhase === 'results' && result && (
          <motion.div
            key="results"
            initial={{ y: 60, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 260, damping: 26 }}
            className="relative z-40 px-4"
            style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}
          >
            <RaidResults result={result} onClose={onClose} />
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

function RaidResults({ result, onClose }: { result: SessionResult; onClose: () => void }) {
  const killed = result.error === null && result.hpAfter <= 0;
  const share = (result.damage / Math.max(1, result.maxHp)) * 100;
  return (
    <div
      className={`panel-cut border bg-bg-panel/95 p-5 ${
        result.error ? 'border-danger-red/60' : killed ? 'border-toxic-green' : 'border-amber/60'
      }`}
    >
      <p
        className={`text-center font-display text-base font-bold uppercase tracking-wider ${
          result.error ? 'text-danger-red' : killed ? 'text-toxic-green' : 'text-amber'
        }`}
      >
        {result.error ? 'Strike not recorded' : killed ? 'Convoy destroyed!' : 'Strike complete'}
      </p>
      {result.error && <p className="mt-1 text-center text-xs text-danger-red/80">{result.error}</p>}

      <div className="mt-4 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-lg border border-neutral-800 bg-black/30 py-2">
          <p className="font-mono text-[10px] uppercase tracking-wider text-neutral-500">Damage</p>
          <p className="font-display text-base font-bold tabular-nums text-amber">{result.damage.toLocaleString()}</p>
        </div>
        <div className="rounded-lg border border-neutral-800 bg-black/30 py-2">
          <p className="font-mono text-[10px] uppercase tracking-wider text-neutral-500">Hits</p>
          <p className="font-display text-base font-bold tabular-nums text-neutral-100">{result.hits}</p>
        </div>
        <div className="rounded-lg border border-neutral-800 bg-black/30 py-2">
          <p className="font-mono text-[10px] uppercase tracking-wider text-neutral-500">Of HP</p>
          <p className="font-display text-base font-bold tabular-nums text-neutral-100">
            {share < 0.01 && share > 0 ? '<0.01' : share.toFixed(2)}%
          </p>
        </div>
      </div>

      <div className="mt-4">
        <HpBar hp={result.hpAfter} maxHp={result.maxHp} ghostHp={result.hpBefore} compact />
        <p className="mt-1.5 text-center font-mono text-[10px] tabular-nums text-neutral-500">
          {result.hpAfter.toLocaleString()} / {result.maxHp.toLocaleString()} HP left
        </p>
      </div>

      <motion.button
        type="button"
        onClick={onClose}
        whileTap={{ scale: 0.97 }}
        className="panel-cut-sm mt-5 w-full border border-neutral-600 bg-white/5 py-3 font-display text-sm font-bold uppercase tracking-wider text-neutral-100"
      >
        {killed ? 'Claim the bounty' : 'Back to the Syndicate'}
      </motion.button>
    </div>
  );
}
