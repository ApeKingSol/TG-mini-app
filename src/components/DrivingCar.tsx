import type { CSSProperties, ReactNode } from 'react';
import { CAR_WHEELS, type WheelSpot } from '../game/config/carWheels';

/** How the car is being driven right now. Each mode is a set of CSS variables in index.css
 * (`.drive-car[data-mode=…]`): wheel speed, streak and exhaust density. The body itself does not
 * bob while moving — a car on tarmac is planted; what sells speed is the wheels turning, the world
 * rushing past, and the one-off weight shifts below (launch, gear changes, braking).
 * - parked:  engine off, wheels still
 * - idle:    engine running, wheels still, lazy exhaust, a slow settle on the springs
 * - cruise:  rolling, wheels turning, light streaks
 * - fast:    flat out, wheels a blur, dense streaks
 * - boost:   nitro — surges forward with the nose lifted, flame from the pipe
 * - stalled: busted/dead — wheels locked, desaturated, dark smoke */
export type DriveMode = 'parked' | 'idle' | 'cruise' | 'fast' | 'boost' | 'stalled';

/** A one-off weight shift, replayed whenever `eventKey` changes:
 * - launch: squats on the rear wheels, front lifts, then settles as it hooks up
 * - shift:  a gear change — the nose dips as power cuts, then lifts as it comes back
 * - brake:  the nose dives under braking and the rear rises, then it settles */
export type DriveEvent = 'launch' | 'shift' | 'brake';

/** Sprite canvas aspect (all car art is 1024×572). */
const SPRITE_ASPECT = 1024 / 572;

interface DrivingCarProps {
  src: string;
  alt: string;
  mode: DriveMode;
  event?: DriveEvent;
  /** Change to replay `event`. 0 = no event yet. */
  eventKey?: number;
  /** Change to play one skid (rear steps out, catches). 0 = never. */
  skidKey?: number;
  /** Change to play one impact recoil. 0 = never. */
  hitKey?: number;
  /** Rolling backwards (e.g. reversing into the garage from the right): wheels turn the other way. */
  reverse?: boolean;
  /** Overrides the wheel spots looked up by `src` (CAR_WHEELS). */
  wheels?: WheelSpot[];
  className?: string;
  onImageError?: () => void;
  /** Per-sprite overrides of the motion variables (`--pipe-x`, `--pipe-y`, `--hit-dir`). */
  style?: CSSProperties;
  children?: ReactNode;
}

/** A side-view car sprite (facing right, transparent background) that drives.
 *
 * Layers, outermost first, so no two animations ever fight over one `transform`:
 *   shadow + speed streaks (stay on the ground)
 *   yaw   — one-shot skid            (remounted by skidKey)
 *   hit   — one-shot impact recoil   (remounted by hitKey)
 *   event — one-shot weight shift    (remounted by eventKey)
 *   pitch — nitro surge, eased by a transition
 *   body  — the sprite + its spinning wheels; only idle has a slow settle
 *
 * Wheels: each spot gets a round window onto the same sprite, aligned exactly over the painted
 * wheel, and that window rotates — so the real rim and tread turn, not a stand-in graphic. */
export function DrivingCar({
  src,
  alt,
  mode,
  event,
  eventKey = 0,
  skidKey = 0,
  hitKey = 0,
  reverse = false,
  wheels,
  className = '',
  onImageError,
  style,
  children,
}: DrivingCarProps) {
  const spots = wheels ?? CAR_WHEELS[src] ?? [];
  // Where the tyres touch the ground, as a share of the sprite height — drives the shadow and
  // every pivot, so a squat or a nose-dive rotates around the contact patch, not mid-air.
  const groundPct = spots.length
    ? Math.max(...spots.map((spot) => spot.cy + spot.r * SPRITE_ASPECT)) * 100
    : 76;

  return (
    <div
      className={`drive-car ${className}`}
      data-mode={mode}
      data-reverse={reverse ? 'true' : undefined}
      style={{ '--ground': `${groundPct}%`, ...style } as CSSProperties}
    >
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
          <div
            key={`event-${eventKey}`}
            className="drive-car__event"
            data-event={eventKey > 0 ? event : undefined}
          >
            <div className="drive-car__pitch">
              <div className="drive-car__exhaust" aria-hidden="true">
                <i />
                <i />
                <i />
              </div>
              <div className="drive-car__flame" aria-hidden="true" />
              <div className="drive-car__body">
                <img
                  src={src}
                  alt={alt}
                  draggable={false}
                  onError={onImageError}
                  className="block w-full select-none object-contain"
                />
                {spots.map((spot, index) => (
                  <Wheel key={index} src={src} spot={spot} />
                ))}
              </div>
              {children}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One spinning wheel: a circular window, sized to the painted wheel, showing the sprite offset
 * so the wheel lines up pixel-for-pixel with the art underneath, rotating about its own centre. */
function Wheel({ src, spot }: { src: string; spot: WheelSpot }) {
  const diameterOfWidth = spot.r * 2; // wheel diameter as a share of sprite width
  return (
    <span
      className="drive-car__wheel"
      aria-hidden="true"
      style={{
        left: `${(spot.cx - spot.r) * 100}%`,
        top: `${(spot.cy - spot.r * SPRITE_ASPECT) * 100}%`,
        width: `${diameterOfWidth * 100}%`,
      }}
    >
      <img
        src={src}
        alt=""
        draggable={false}
        style={{
          width: `${100 / diameterOfWidth}%`,
          left: `${(-(spot.cx - spot.r) / diameterOfWidth) * 100}%`,
          top: `${(-(spot.cy * (1 / SPRITE_ASPECT) - spot.r) / diameterOfWidth) * 100}%`,
        }}
      />
    </span>
  );
}
