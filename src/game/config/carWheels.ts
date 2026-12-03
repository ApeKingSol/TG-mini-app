/** Where the wheels sit on each side-view car sprite, so DrivingCar can spin them.
 *
 * All sprites share one 1024×572 canvas. cx/cy are fractions of the sprite's width/height, r is
 * a fraction of its width. Found by scripts/assets/find_wheels.py (tyres are the lowest bumps of
 * the silhouette's bottom contour; r comes from the chord of each bump) and hand-checked against
 * a debug overlay; tiers 9, 11, 12, 16 and 18 were placed by hand because underglow or bumpers
 * fooled the detector. r is trimmed 3% so the spinning crop never catches the wheel arch.
 * Tier 20 is omitted on purpose: its wheels are hidden inside the bodywork. */
export interface WheelSpot {
  cx: number;
  cy: number;
  r: number;
}

export const CAR_WHEELS: Record<string, WheelSpot[]> = {
  '/tier_1.webp': [{ cx: 0.2651, cy: 0.7982, r: 0.0762 }, { cx: 0.7676, cy: 0.8038, r: 0.0731 }],
  '/tier_2.webp': [{ cx: 0.2812, cy: 0.7433, r: 0.063 }, { cx: 0.7871, cy: 0.7397, r: 0.0649 }],
  '/tier_3.webp': [{ cx: 0.2583, cy: 0.7788, r: 0.0697 }, { cx: 0.8096, cy: 0.788, r: 0.0649 }],
  '/tier_4.webp': [{ cx: 0.2007, cy: 0.7287, r: 0.0697 }, { cx: 0.7485, cy: 0.7287, r: 0.0697 }],
  '/tier_5.webp': [{ cx: 0.2471, cy: 0.8085, r: 0.0749 }, { cx: 0.7959, cy: 0.8085, r: 0.0749 }],
  '/tier_6.webp': [{ cx: 0.1899, cy: 0.7645, r: 0.0697 }, { cx: 0.7866, cy: 0.7682, r: 0.0678 }],
  '/tier_7.webp': [{ cx: 0.2383, cy: 0.6659, r: 0.0712 }, { cx: 0.7607, cy: 0.6659, r: 0.0712 }],
  '/tier_8.webp': [{ cx: 0.252, cy: 0.7111, r: 0.0649 }, { cx: 0.7886, cy: 0.7129, r: 0.0639 }],
  '/tier_9.webp': [{ cx: 0.2568, cy: 0.6294, r: 0.0587 }, { cx: 0.7988, cy: 0.6294, r: 0.0587 }],
  '/tier_10.webp': [{ cx: 0.3032, cy: 0.6434, r: 0.0663 }, { cx: 0.7603, cy: 0.6434, r: 0.0663 }],
  '/tier_11.webp': [{ cx: 0.2617, cy: 0.6469, r: 0.0606 }, { cx: 0.7588, cy: 0.6434, r: 0.0597 }],
  '/tier_12.webp': [{ cx: 0.2393, cy: 0.5935, r: 0.0578 }, { cx: 0.793, cy: 0.5935, r: 0.0587 }],
  '/tier_13.webp': [{ cx: 0.2446, cy: 0.5898, r: 0.0783 }, { cx: 0.7817, cy: 0.6011, r: 0.0722 }],
  '/tier_14.webp': [{ cx: 0.2397, cy: 0.6108, r: 0.0602 }, { cx: 0.7817, cy: 0.5877, r: 0.0715 }],
  '/tier_15.webp': [{ cx: 0.2598, cy: 0.5941, r: 0.051 }, { cx: 0.7559, cy: 0.5821, r: 0.0593 }],
  '/tier_16.webp': [{ cx: 0.2637, cy: 0.6766, r: 0.0626 }, { cx: 0.749, cy: 0.6766, r: 0.0626 }],
  '/tier_17.webp': [{ cx: 0.2178, cy: 0.6018, r: 0.0688 }, { cx: 0.7646, cy: 0.6196, r: 0.0593 }],
  '/tier_18.webp': [{ cx: 0.2266, cy: 0.5594, r: 0.0758 }, { cx: 0.7744, cy: 0.5594, r: 0.0758 }],
  '/tier_19.webp': [{ cx: 0.2524, cy: 0.5805, r: 0.0659 }, { cx: 0.7397, cy: 0.5784, r: 0.0651 }],
  '/boss-convoy.webp': [{ cx: 0.2061, cy: 0.7587, r: 0.0672 }, { cx: 0.3804, cy: 0.7631, r: 0.0639 }, { cx: 0.748, cy: 0.7578, r: 0.0668 }],
};
