import type { CSSProperties, ReactNode } from 'react';

/** How the car is being driven right now — each mode is a full set of motion parameters in
 * index.css (`.drive-car[data-mode=…]`), not an extra animation stacked on top:
 * - parked:  engine off, dead still
 * - idle:    engine running, slow settle on the springs, a lazy exhaust puff
 * - cruise:  moving, short suspension travel, light speed streaks
 * - fast:    flat out, quick tight suspension, dense streaks
 * - boost:   nitro — the car surges forward with its nose lifted, flame out of the pipe
 * - stalled: busted/dead — no sway, desaturated, dark smoke */
export type DriveMode = 'parked' | 'idle' | 'cruise' | 'fast' | 'boost' | 'stalled';

interface DrivingCarProps {
  src: string;
  alt: string;
  mode: DriveMode;
  /** Bump this number to play one skid (a yaw kick that settles) — e.g. on a DRIFT event.
   * 0 means "never skidded"; any change replays it. */
  skidKey?: number;
  /** Bump this number to play one impact recoil (knocked back, springs return) — e.g. when the
   * Night Siege boss takes a hit. 0 means none yet. */
  hitKey?: number;
  className?: string;
  imgClassName?: string;
  onImageError?: () => void;
  /** Per-sprite overrides of the motion variables (`--ground`, `--pipe-x`, `--pipe-y`,
   * `--hit-dir`) for art that isn't drawn on the shared car-tier canvas. */
  style?: CSSProperties;
  /** Rendered inside the car's moving frame (above the image), e.g. a hit flash. */
  children?: ReactNode;
}

/** A side-view car sprite (facing right, transparent background, wheels on roughly the same
 * line across every tier image) that actually drives instead of shaking.
 *
 * Layers, outermost first, so no two animations ever fight over one `transform`:
 *   1. ground shadow + speed streaks (don't move with the body)
 *   2. yaw  — one-shot skid kick, remounted via `skidKey`
 *   3. hit  — one-shot impact recoil, remounted via `hitKey`
 *   4. pitch — nose-up surge on boost, eased by a transition
 *   5. body — continuous suspension sway; its speed/amplitude come from the mode's CSS vars
 * Exhaust puffs and the nitro flame ride on the pitch layer so they stay attached to the pipe.
 */
export function DrivingCar({
  src,
  alt,
  mode,
  skidKey = 0,
  hitKey = 0,
  className = '',
  imgClassName = '',
  onImageError,
  style,
  children,
}: DrivingCarProps) {
  return (
    <div className={`drive-car ${className}`} data-mode={mode} style={style}>
      <div className="drive-car__shadow" aria-hidden="true" />
      <div className="drive-car__streaks" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
      <div key={`yaw-${skidKey}`} className={`drive-car__yaw ${skidKey > 0 ? 'is-skidding' : ''}`}>
        <div key={`hit-${hitKey}`} className={`drive-car__hit ${hitKey > 0 ? 'is-hit' : ''}`}>
          <div className="drive-car__pitch">
            <div className="drive-car__exhaust" aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
            <div className="drive-car__flame" aria-hidden="true" />
            <img
              src={src}
              alt={alt}
              draggable={false}
              onError={onImageError}
              className={`drive-car__body block w-full select-none object-contain ${imgClassName}`}
            />
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
