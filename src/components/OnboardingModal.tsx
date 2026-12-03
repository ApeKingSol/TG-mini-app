import { AnimatePresence, motion, type PanInfo } from 'framer-motion';
import { Cog, Flag, Wrench, type LucideIcon } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { ANTI_STALL, ECONOMY } from '../game/config/economy';

interface OnboardingModalProps {
  /** `skipped` is true when the player left before the last step. */
  onComplete: (skipped: boolean) => void;
}

interface Step {
  /** Same name and icon as the bottom-nav tab this step explains, so the player can find it. */
  tab: string;
  TabIcon: LucideIcon;
  title: string;
  body: string;
  Visual: () => ReactNode;
}

const STEPS: Step[] = [
  {
    tab: 'Scrapyard',
    TabIcon: Cog,
    title: 'Salvage Scrap',
    body: 'Tap the pile to collect Scrap. Upgrades there keep it coming in, even while the app is closed.',
    Visual: ScrapyardVisual,
  },
  {
    tab: 'Garage',
    TabIcon: Wrench,
    title: 'Build the car',
    body: `Buy parts with Scrap and merge matching ones up to Lv.${ECONOMY.MAX_PART_LEVEL}. Drag it onto the car, hold the gas and let go in the green zone. Fill every slot to trade up to the next car.`,
    Visual: GarageVisual,
  },
  {
    tab: 'Streets',
    TabIcon: Flag,
    title: 'Race for NEON',
    body: 'Bet NEON in Auto-Drag, push your luck in Smuggler’s Run, or team up with other players in a Syndicate.',
    Visual: StreetsVisual,
  },
];

const EASE = [0.22, 1, 0.36, 1] as const;
const SWIPE_THRESHOLD = 48;

/** Three-step intro, one step per bottom-nav tab. Shown on first launch and from the
 * question mark on the Profile screen. The real game art carries each step; everything
 * around it stays neutral so the picture and the one button read first. */
export function OnboardingModal({ onComplete }: OnboardingModalProps) {
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState(1);
  const step = STEPS[index];
  const isLast = index === STEPS.length - 1;

  const go = (next: number) => {
    if (next < 0 || next >= STEPS.length) return;
    setDirection(next > index ? 1 : -1);
    setIndex(next);
  };

  const handleNext = () => {
    if (isLast) onComplete(false);
    else go(index + 1);
  };

  const handleDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.x < -SWIPE_THRESHOLD) go(index + 1);
    else if (info.offset.x > SWIPE_THRESHOLD) go(index - 1);
  };

  // Keyboard support for desktop Telegram.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight') go(index + 1);
      if (event.key === 'ArrowLeft') go(index - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2 }}
      className="fixed inset-0 z-[99999] flex justify-center bg-bg-deep"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
    >
      <div
        className="flex w-full max-w-md flex-col px-4"
        style={{
          paddingTop: 'max(16px, env(safe-area-inset-top))',
          paddingBottom: 'max(16px, env(safe-area-inset-bottom))',
        }}
      >
        {/* Progress + skip */}
        <div className="flex h-10 items-center gap-4">
          <div className="flex flex-1 gap-1" aria-label={`Step ${index + 1} of ${STEPS.length}`}>
            {STEPS.map((item, i) => (
              <button
                key={item.tab}
                type="button"
                onClick={() => go(i)}
                aria-label={`Go to step ${i + 1}`}
                className="flex h-6 flex-1 items-center outline-none"
              >
                <span className="h-1 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <motion.span
                    className="block h-full origin-left rounded-full bg-neutral-200"
                    initial={false}
                    animate={{ scaleX: i <= index ? 1 : 0 }}
                    transition={{ duration: 0.3, ease: EASE }}
                  />
                </span>
              </button>
            ))}
          </div>
          {!isLast && (
            <button
              type="button"
              onClick={() => onComplete(true)}
              className="-mr-2 h-10 px-2 text-sm font-semibold text-neutral-500 transition-colors hover:text-neutral-300"
            >
              Skip
            </button>
          )}
        </div>

        {/* Step content — swipeable */}
        <motion.div
          className="mt-4 flex flex-1 flex-col"
          drag="x"
          dragConstraints={{ left: 0, right: 0 }}
          dragElastic={0.12}
          onDragEnd={handleDragEnd}
        >
          <AnimatePresence mode="wait" custom={direction} initial={false}>
            <motion.div
              key={index}
              custom={direction}
              initial={{ opacity: 0, x: direction * 16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: direction * -16 }}
              transition={{ duration: 0.22, ease: EASE }}
              className="flex flex-1 flex-col"
            >
              {/* Grows into the free height on tall phones, never shorter than 4:3-ish. */}
              <div className="panel-cut relative max-h-[440px] min-h-[240px] w-full flex-1 overflow-hidden border border-white/[0.08] bg-bg-panel">
                <step.Visual />
              </div>

              <div className="mt-8 flex items-center gap-2 text-neutral-500">
                <step.TabIcon className="h-4 w-4" strokeWidth={1.75} />
                <span className="text-sm font-semibold">{step.tab}</span>
                <span className="ml-auto font-mono text-xs tabular-nums text-neutral-600">
                  {index + 1}/{STEPS.length}
                </span>
              </div>
              <h2
                id="onboarding-title"
                className="mt-3 font-display text-2xl font-semibold leading-tight text-neutral-100"
              >
                {step.title}
              </h2>
              <p className="mt-3 text-[17px] font-medium leading-6 text-neutral-400">{step.body}</p>
            </motion.div>
          </AnimatePresence>
        </motion.div>

        {/* Actions */}
        <div className="mt-6 flex gap-3">
          {index > 0 && (
            <button
              type="button"
              onClick={() => go(index - 1)}
              className="h-12 rounded-xl border border-white/[0.08] px-5 text-base font-semibold text-neutral-300 transition-colors active:bg-white/[0.04]"
            >
              Back
            </button>
          )}
          <motion.button
            type="button"
            onClick={handleNext}
            whileTap={{ scale: 0.98 }}
            className="h-12 flex-1 rounded-xl bg-neon-cyan text-base font-bold text-bg-deep outline-none transition-colors focus-visible:ring-2 focus-visible:ring-white/60"
          >
            {isLast ? 'Start' : 'Next'}
          </motion.button>
        </div>
      </div>
    </motion.div>
  );
}

/* ---- Step visuals: real game art on its own backdrop ------------------------------------- */

function Backdrop({ src }: { src: string }) {
  return (
    <>
      <img src={src} alt="" className="absolute inset-0 h-full w-full object-cover" />
      <div className="absolute inset-0 bg-gradient-to-b from-black/40 via-black/30 to-black/80" />
    </>
  );
}

function ScrapyardVisual() {
  return (
    <>
      <Backdrop src="/background-scrapyard.jpg" />
      <div className="absolute inset-0 flex items-center justify-center">
        <div className="relative">
          <img
            src="/icon-scrap-tap.png"
            alt="Scrap pile"
            className="h-40 w-40 object-contain brightness-125 saturate-125"
          />
          {/* One tap, played once when the step opens: the pile gives, a number rises. */}
          <motion.span
            initial={{ opacity: 0, y: 0 }}
            animate={{ opacity: [0, 1, 0], y: -40 }}
            transition={{ duration: 1.1, delay: 0.5, ease: 'easeOut' }}
            className="absolute left-1/2 top-4 -translate-x-1/2 font-display text-lg font-semibold text-neutral-100 tabular-nums"
          >
            +1
          </motion.span>
        </div>
      </div>
      <Caption>Tap the pile</Caption>
    </>
  );
}

function GarageVisual() {
  const min = ANTI_STALL.TARGET_ZONE_MIN;
  const max = ANTI_STALL.TARGET_ZONE_MAX;
  return (
    <>
      <Backdrop src="/background_main.webp" />
      <div className="absolute inset-x-0 top-0 bottom-14 flex items-center justify-center px-6">
        <img src="/tier_1.webp" alt="Rustbucket Mk I" className="max-h-full w-full object-contain" />
      </div>
      {/* The same green zone the player meets on the Garage tachometer. */}
      <div className="absolute inset-x-4 bottom-4">
        <div className="mb-2 flex items-center justify-between font-mono text-xs text-neutral-400">
          <span>RPM</span>
          <span className="tabular-nums text-neutral-500">
            Green zone {min}–{max}
          </span>
        </div>
        <div className="relative h-2 rounded-full bg-white/[0.1]">
          <div
            className="absolute inset-y-0 rounded-full bg-emerald-400/70"
            style={{ left: `${min}%`, width: `${max - min}%` }}
          />
          <motion.div
            className="absolute -top-1 h-4 w-0.5 rounded-full bg-neutral-100"
            initial={{ left: '8%' }}
            animate={{ left: `${(min + max) / 2}%` }}
            transition={{ duration: 1.2, delay: 0.3, ease: EASE }}
          />
        </div>
      </div>
    </>
  );
}

function StreetsVisual() {
  return (
    <>
      <Backdrop src="/background-streets.jpg" />
      <div className="absolute inset-x-0 top-0 bottom-10 flex items-center justify-center px-6">
        <img src="/tier_8.webp" alt="Midnight Skyline" className="max-h-full w-full object-contain" />
      </div>
      <Caption>Auto-Drag · Smuggler’s Run · Syndicates</Caption>
    </>
  );
}

function Caption({ children }: { children: ReactNode }) {
  return (
    <p className="absolute inset-x-4 bottom-4 font-mono text-xs text-neutral-400">{children}</p>
  );
}
