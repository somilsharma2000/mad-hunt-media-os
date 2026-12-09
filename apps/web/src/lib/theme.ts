// Mad Hunt Media OS — theme tokens (run12 visual polish).
// Founder direction 2026-12-08: the dark-maroon-everywhere staff canvas is
// retired. Every role works on a calm warm-ivory workspace; maroon is an
// accent/action colour, true red is urgency/destructive only, and the deep
// charcoal-plum sidebar is the single dark brand anchor. This file mirrors
// globals.css token-for-token — change a value in both places.
// Contrast (computed, WCAG): ink/ivory 14.1, secondary/ivory 6.4,
// muted/ivory 4.9, maroon/paper 10.5, ivory/sidebar 14.1, sage/sage-tint
// 5.1, danger/paper 6.5. Clay and brass are non-text accents on light
// surfaces (use clayDeep/brassDeep for text there; brass text is fine on
// the sidebar). Muted text must not sit on sunken (4.1) — use secondary.
// Hard rules: zero gradients, no glass, subtle warm shadows only, all
// numbers Inter + tnum with Indian grouping, serif numerals forbidden.

export const theme = {
  colors: {
    // ---- run12 palette (locked direction) ----
    ivory: '#F7F2E9', // workspace canvas, every role
    paper: '#FFFDF9', // cards, topbar, inputs, panels
    raised: '#F1E9DC', // raised fills, neutral chips, hover wells
    sunken: '#E9DFCE', // sunken wells, pressed fills
    ink: '#2B2024', // espresso-plum primary text
    ink2: '#62545A', // secondary text
    inkMuted: '#75666B', // muted text (ivory/paper/raised only)
    sidebar: '#2A2027', // charcoal-plum brand anchor
    sidebarRaised: '#3A2D34',
    sidebarBorder: '#46363E',
    sidebarText: '#F7F2E9',
    sidebar2: '#D8C6BE',
    sidebarMuted: '#B8A49E',
    sidebarFaint: '#A68F89',
    maroon: '#6B2737', // primary action / accent — never the canvas
    maroonHover: '#5A1F2E',
    maroonActive: '#4C1A27',
    clay: '#B76E5D', // warm accent, non-text on light
    clayDeep: '#8F4A38', // clay as text on paper/rose
    rose: '#F3E2DC', // rose tint: active rows, info, focus halo
    sage: '#52664D', // success text / icon
    sageTint: '#E4E9DD',
    brass: '#B99A67', // restrained brass: rules, sidebar labels
    brassDeep: '#7C6234', // brass as text on light
    danger: '#B42318', // true red — urgency / destructive only
    dangerTint: '#F9E3DE',
    warning: '#8A5A00',
    warningTint: '#F3E5C3',
    success: '#52664D',
    successTint: '#E4E9DD',
    border: '#D9CDB8', // decorative hairline
    borderStrong: '#9A8465', // visible boundary (≥3:1 on ivory/paper)
    borderInput: '#9A8465', // form-control boundary
    focus: '#6B2737',
    // Semantic aliases (G12-09) — mirror --accent / --surface-inverse /
    // --text-on-inverse / --text-on-accent in globals.css.
    accent: '#6B2737',
    surfaceInverse: '#2A2027',
    textOnInverse: '#F7F2E9',
    textOnAccent: '#FFFDF9',
    // ---- legacy names (deprecated; re-pointed to run12 so not-yet-migrated
    // section code de-reds instead of breaking). New code uses the names
    // above. maroon700 = primary button, red = urgency — those meanings
    // survive; the dark-canvas meanings do not. ----
    black: '#2A2027',
    maroon950: '#2B2024',
    maroon900: '#33262D',
    maroon800: '#3E3038',
    maroon700: '#6B2737',
    maroon500: '#75666B',
    maroon300: '#EFC9C4',
    red: '#B42318',
    redDeep: '#8F1D13',
    redBright: '#FF9D94',
    cream: '#F7F2E9',
    cream2: '#F1E9DC',
    cream3: '#E9DFCE',
    borderDark: '#8A737C',
    borderDarkStrong: '#A68F89',
    borderLight: '#9A8465',
    borderLightStrong: '#7C6A52',
    mutedDark: '#B8A49E',
    // Status vocabulary — icon + word + colour, never colour alone.
    // Light = on the ivory workspace; Dark = on the sidebar/brand moments.
    successLight: '#52664D',
    successDark: '#A9C29A',
    warningLight: '#8A5A00',
    warningDark: '#E8C87A',
    dangerLight: '#B42318',
    dangerDark: '#FF9D94',
    infoLight: '#6B2737',
    infoDark: '#EFC9C4',
  },
  fonts: {
    display: 'Fraunces, Georgia, serif',
    ui: 'Inter, system-ui, sans-serif',
    hand: 'Caveat, cursive',
    mono: '"IBM Plex Mono", ui-monospace, monospace',
  },
  // Spacing scale — no other spacing values.
  space: { 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 8: 32 } as const,
  // Type scale — five working sizes, not twelve.
  type: {
    display: { size: 34, weight: 600, face: 'Fraunces', lineHeight: 1.1 },
    pageTitle: { size: 22, weight: 600, face: 'Fraunces', lineHeight: 1.3 },
    section: { size: 15, weight: 600, face: 'Inter', lineHeight: 1.35 },
    body: { size: 14, weight: 400, face: 'Inter', lineHeight: 1.55 },
    meta: { size: 12, weight: 500, face: 'Inter', lineHeight: 1.4 },
    kpi: { size: 28, weight: 600, face: 'Inter', lineHeight: 1.1 },
    hand: { size: 18, weight: 600, face: 'Caveat', lineHeight: 1.2 },
    banner: { size: 12, weight: 600, face: 'Inter', lineHeight: 1.4 },
  } as const,
  // Motion tokens — transform + opacity only, never `transition: all`,
  // no raw ms values in components.
  motion: {
    instant: 90,
    fast: 150,
    base: 200,
    medium: 300,
    slow: 400,
    ceiling: 500,
    // Back-compat aliases for the run10 names used by older code.
    med: 200,
    slower: 400,
    slowest: 500,
  },
  ease: {
    enter: 'cubic-bezier(0.05,0.7,0.1,1)',
    exit: 'cubic-bezier(0.3,0,0.8,0.15)',
    move: 'cubic-bezier(0.2,0,0,1)',
    linear: 'linear',
  } as const,
  radius: { card: 14, control: 10, pill: 999, modal: 16 } as const,
  // Subtle warm shadows only — never heavy, never coloured.
  shadow: {
    card: '0 1px 2px rgb(43 32 36 / 0.04), 0 4px 14px rgb(43 32 36 / 0.05)',
    pop: '0 2px 8px rgb(42 32 39 / 0.08), 0 14px 34px rgb(42 32 39 / 0.16)',
  } as const,
  sidebar: { expanded: 248, collapsed: 64 } as const,
} as const;

export type Role = 'super_admin' | 'admin' | 'team' | 'client' | 'account_manager';

/** Canonical link — the ONLY site link in the product (DESIGN-SYSTEM R-16).
 *  madhuntmedia.com is suspended (THEME §2.7) and must never appear. */
export const CANONICAL_LINK = 'madhunt.skilluplemon.com';

/** Build id — appears exactly once per viewport, in the shell footer only
 *  (DESIGN-SYSTEM R-16). Never in content, never on a home. */
export const BUILD_ID = 'run24-2026-12-09';

// ---------------------------------------------------------------------------
// Reduced-motion signal (DESIGN-SYSTEM §1.6).
// One signal, four consumers kept in sync: the CSS kill-switch in
// globals.css (`:root[data-motion="reduced"]`), the JS matchMedia gate
// (useReducedMotion), the pre-paint script in layout.tsx, and the in-app
// "Reduce motion" toggle in Settings (Team D's SettingsSection reads and
// writes this same key — it must NOT keep its own copy).
// Stored value wins over the OS setting once the user has chosen; with no
// stored value the OS setting decides. Under reduced motion: role switch
// instant (blank-then-show still applies), expand instant, drawer /
// dropdown / toast instant. Focus moves and aria-live announcements still
// happen — they are not motion.
// ---------------------------------------------------------------------------

export const MOTION_PREFERENCE_KEY = 'mh-motion-preference' as const;

export type MotionPreference = 'system' | 'reduced' | 'full';

export function readStoredMotionPreference(): MotionPreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const v = window.localStorage.getItem(MOTION_PREFERENCE_KEY);
    if (v === 'reduced' || v === 'full' || v === 'system') return v;
  } catch {
    // Storage unavailable (private mode, blocked) — fall back to system.
  }
  return 'system';
}

export function writeStoredMotionPreference(p: MotionPreference): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(MOTION_PREFERENCE_KEY, p);
  } catch {
    // Storage unavailable — the in-memory/document signal still applies.
  }
  applyMotionPreference(p);
}

/** Resolve the effective reduced-motion state for a stored preference. */
export function isReducedMotionPreference(p: MotionPreference): boolean {
  if (p === 'reduced') return true;
  if (p === 'full') return false;
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Apply a preference to the document root (the CSS kill-switch reads
 *  `data-motion="reduced"`). Call after every change, including the
 *  pre-paint script in layout.tsx. */
export function applyMotionPreference(p: MotionPreference): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.motion = isReducedMotionPreference(p)
    ? 'reduced'
    : 'full';
}
