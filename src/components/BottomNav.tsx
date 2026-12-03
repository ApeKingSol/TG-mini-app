import { motion } from 'framer-motion';
import type { ReactElement } from 'react';
import { Cog, Flag, Wrench, type LucideIcon } from 'lucide-react';

export type ScreenId = 'junkyard' | 'garage' | 'race';

/** Plain, instantly-readable icons from the app's one icon set (lucide): parts for the
 * Scrapyard, a wrench for the Garage (where the car gets built up), a race flag for The Streets. Same 24px size and stroke
 * as every other icon in the app. The selected tab's icon gets a soft fill so the state reads
 * from the glyph itself, not only from its color. */
interface NavIconProps {
  active: boolean;
}

function makeNavIcon(Glyph: LucideIcon) {
  return function NavIcon({ active }: NavIconProps): ReactElement {
    return (
      <Glyph
        className="h-6 w-6"
        strokeWidth={active ? 2 : 1.75}
        fill={active ? 'currentColor' : 'none'}
        fillOpacity={active ? 0.18 : 0}
      />
    );
  };
}

const ScrapyardIcon = makeNavIcon(Cog);
const GarageIcon = makeNavIcon(Wrench);
const StreetsIcon = makeNavIcon(Flag);

interface NavItem {
  id: ScreenId;
  label: string;
  Icon: (props: NavIconProps) => ReactElement;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'junkyard', label: 'Scrapyard', Icon: ScrapyardIcon },
  { id: 'garage', label: 'Garage', Icon: GarageIcon },
  { id: 'race', label: 'Streets', Icon: StreetsIcon },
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
