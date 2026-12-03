import { motion } from 'framer-motion';
import type { ReactElement } from 'react';

export type ScreenId = 'junkyard' | 'garage' | 'race';

/** Icons are drawn for this game on one 24px grid with one stroke (1.75, round caps/joins), so
 * the three read as a set: a hex nut for the Scrapyard (raw scrap metal), a roll-up garage door
 * for the Garage, and a road running to the horizon for The Streets. Each has one small part
 * that moves when its tab becomes active — the nut turns, the door rolls up a notch, the lane
 * dashes rush toward you — a one-shot acknowledgement of the tap, never a loop. */
interface NavIconProps {
  active: boolean;
}

const SPRING = { type: 'spring', stiffness: 380, damping: 22 } as const;

function NutIcon({ active }: NavIconProps): ReactElement {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className="h-6 w-6">
      <motion.g
        initial={false}
        animate={{ rotate: active ? 60 : 0 }}
        transition={SPRING}
        style={{ transformOrigin: '12px 12px', transformBox: 'view-box' }}
      >
        <path d="M12 3.5 19.36 7.75v8.5L12 20.5l-7.36-4.25v-8.5z" />
      </motion.g>
      <circle cx="12" cy="12" r="3.25" />
    </svg>
  );
}

function GarageDoorIcon({ active }: NavIconProps): ReactElement {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className="h-6 w-6">
      <path d="M3.5 10 12 4.5l8.5 5.5" />
      <path d="M5.5 9v11h13V9" />
      <path d="M8.5 20v-7h7v7" />
      <motion.path
        d="M8.5 15.5h7M8.5 18h7"
        initial={false}
        animate={{ y: active ? -1.5 : 0, opacity: active ? 0.55 : 1 }}
        transition={SPRING}
      />
    </svg>
  );
}

function RoadIcon({ active }: NavIconProps): ReactElement {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className="h-6 w-6">
      <path d="M3.5 20.5 9.5 5M20.5 20.5 14.5 5M8 5h8" />
      <motion.path
        d="M12 8v1.5M12 12.5v2.5"
        initial={false}
        animate={{ y: active ? 1.5 : 0 }}
        transition={SPRING}
      />
    </svg>
  );
}

interface NavItem {
  id: ScreenId;
  label: string;
  Icon: (props: NavIconProps) => ReactElement;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'junkyard', label: 'Scrapyard', Icon: NutIcon },
  { id: 'garage', label: 'Garage', Icon: GarageDoorIcon },
  { id: 'race', label: 'Streets', Icon: RoadIcon },
];

interface BottomNavProps {
  active: ScreenId;
  onChange: (screen: ScreenId) => void;
}

/** A solid dock, not glass: three equal tabs, one sliding "selected" plate (a shared
 * layoutId, so it glides between tabs instead of blinking), and a short cyan rail on the
 * selected tab as the only accent in the bar. */
export function BottomNav({ active, onChange }: BottomNavProps) {
  return (
    <nav
      className="fixed left-4 right-4 z-10"
      style={{ bottom: 'max(16px, env(safe-area-inset-bottom))' }}
      aria-label="Main"
    >
      <div className="mx-auto grid max-w-md grid-cols-3 gap-1 rounded-2xl border border-white/[0.08] bg-[#0e0f13]/95 p-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.6)] backdrop-blur-md">
        {NAV_ITEMS.map((item) => (
          <NavButton key={item.id} item={item} isActive={item.id === active} onClick={onChange} />
        ))}
      </div>
    </nav>
  );
}

interface NavButtonProps {
  item: NavItem;
  isActive: boolean;
  onClick: (id: ScreenId) => void;
}

function NavButton({ item, isActive, onClick }: NavButtonProps) {
  const { Icon } = item;
  return (
    <motion.button
      type="button"
      onClick={() => onClick(item.id)}
      whileTap={{ scale: 0.95 }}
      aria-current={isActive ? 'page' : undefined}
      className="relative flex h-14 flex-col items-center justify-center gap-1 pb-1 rounded-xl outline-none focus-visible:ring-1 focus-visible:ring-neon-cyan/60"
    >
      {isActive && (
        <>
          <motion.span
            layoutId="bottom-nav-active"
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            className="absolute inset-0 rounded-xl border border-white/[0.07] bg-white/[0.06]"
          />
          <motion.span
            layoutId="bottom-nav-rail"
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            className="absolute inset-x-0 bottom-1.5 mx-auto h-0.5 w-5 rounded-full bg-neon-cyan"
          />
        </>
      )}
      <span
        className={`relative transition-colors duration-200 ${
          isActive ? 'text-neon-cyan' : 'text-neutral-500'
        }`}
      >
        <Icon active={isActive} />
      </span>
      <span
        className={`relative text-xs font-semibold leading-none tracking-wide transition-colors duration-200 ${
          isActive ? 'text-neutral-100' : 'text-neutral-500'
        }`}
      >
        {item.label}
      </span>
    </motion.button>
  );
}
