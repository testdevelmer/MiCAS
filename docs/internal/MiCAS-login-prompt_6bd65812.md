# Task: redesign the MiCAS login phone (Mitel 6900 style) and fix login issues

## Context
Repository: https://github.com/testdevelmer/MiCAS (written against commit c30a78e).
Stack: React 19, TypeScript, Tailwind 4, `motion`, lucide-react, Express, SQLite, Vitest.

Login code:
- `src/components/AuthGate.tsx` (composition)
- `src/components/login/` (`PhoneChassis`, `PhoneHandset`, `HandsetCradle`, `PhoneTouchscreen`, `StatusLED`, `ConnectionIndicator`, `PhoneDigitalClock`, `LoginTransition`, `hooks.ts`, `types.ts`)
- `src/index.css`, `src/console.css`
- `src/server/auth.ts`, `src/server/routes.ts` (`/auth/status`, `/auth/login`)

Before editing, run `npm ci`, `npm test`, `npm run lint` and `npm run build`, and record the baseline.

## Part 1: phone redesign
Replace the current generic wireless handset and chassis with a desk phone styled after the Mitel 6900 series, using the 6930w as the layout reference (corded handset on the left, landscape colour display, self-labelling keys, softkeys under the display, navigation cluster and dialpad).

Draw an original illustration in SVG/CSS. Do not trace product photos, and do not add the Mitel logo or copy its branding.

1. **Handset** (`PhoneHandset.tsx`): slim, gently curved corded handset in matte black, resting in a shallow cradle on the left, with a coiled cord running to the base. Use `useId()` for SVG gradient and filter IDs.
2. **Chassis** (`PhoneChassis.tsx`, `HandsetCradle.tsx`): angular, low-profile black body with a slim bezel. Put a message-waiting light bar at the top right and drive it from `LED_STATE_MAP`, replacing the round LED.
3. **Display**: keep the existing login form as the screen content. It must stay real HTML, not SVG.
4. **Programmable keys**: a column of small keys on each side of the display. Decorative only: `aria-hidden`, not focusable.
5. **Softkeys** under the display, as real buttons with visible labels:
   - `Sign in` (submits the form through the same path as the main button, disabled while submitting)
   - `Show` / `Hide` (password visibility)
   - `Clear` (empties both fields and any error)
   - `Help` (toggles the forgot-password note)
   - `Sound` (toggles audio cues)
   In first-run setup mode, show only the actions that apply.
6. **Dialpad and navigation cluster**: at viewport widths of 1200px and up, place them in a column to the right of the display. Hide them below that. They are decorative and must never type into the password field.
7. **Behaviour to keep**: hover lift, off-hook toggle (focuses username), error shake, all `PhoneAuthState` states, sound cues off by default, reduced-motion support, and the login/logout expand animation (`touchscreenRef`, `computeFlipTransform`, `measureTouchscreenRect`).
8. **Sizes**: on mobile keep a compact handset bar above the screen. At 1366x650 the whole form and Sign in button must be visible without scrolling.

## Part 2: UI fixes
1. **Hidden field icons.** The User and Lock icons are painted underneath the inputs, apparently because `.glass-input` uses `backdrop-filter`. Give the icons a higher stacking order and check every theme style (console, glass, solid) in light and dark.
2. **Orphaned clock.** At desktop width the clock wraps onto its own row under the brand. Move it into the top status bar, next to the sound toggle. Keep the 12H/24H switch.
3. **Truncated subtitle** on mobile: let "Mitel MiVoice Business Call Accounting" wrap.
4. **Form ergonomics:** autofocus username (or password when the username is remembered) on desktop only; add a Caps Lock warning under the password; set `autoCapitalize="none"` and `spellCheck={false}` on username; add `aria-expanded` to "Forgot password?".
5. **Footer:** change "Develop by" to "Developed by" and link to https://elmertech.work (`target="_blank"`, `rel="noopener noreferrer"`).
6. **Offline use:** self-host the DM Sans, JetBrains Mono and Plus Jakarta Sans fonts instead of loading Google Fonts, since installs may have no internet access.

## Part 3: security fixes
1. **`/api/v1/auth/status` exposes network details without sign-in.** Return `pbxLocation`, `pbxHomeAreaCode`, `pbxIpAddress`, `pbxSmdrPort` and `areaCodes` only when `needsBootstrap` is true. Keep `enterpriseName`, `uiTheme` and the flags. Check that `App.tsx` handles the missing fields.
2. **Username timing leak.** `/auth/login` skips password hashing for unknown users. Verify against a fixed dummy hash so unknown, inactive and wrong-password attempts do similar work and return the same message.
3. **Rate limit gap.** Failures are limited per IP plus username only. Add a per-IP cap (suggested: 50 failures in 15 minutes) with `Retry-After`. A successful login must not reset the per-IP count. Confirm the Nginx config forwards the real client IP.

## Constraints
- No new UI libraries. Font packages for self-hosting are fine.
- Do not change session, cookie, CSRF or first-run setup behaviour.
- Keep existing tests passing. Add tests for the three security fixes.
- Work on a new branch with separate commits for parts 1, 2 and 3.

## Done when
- `npm test`, `npm run lint` and `npm run build` pass.
- Screenshots at 1378x816, 1366x650 and 390x844, in light and dark, show no overlap, clipping or hidden icons.
- Keyboard-only sign-in works and reduced motion disables the movement.
- You report before/after results and anything you could not verify.
