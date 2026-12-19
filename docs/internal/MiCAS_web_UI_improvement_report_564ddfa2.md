# MiCAS web UI improvement report

Dec 19, 2026 · @Elmer

## Summary

The MiCAS web UI is coherent and well built in places, but this review found 16 concrete improvements, and five should go first: a heading typography defect, a theme toggle that changes the look for every user, missing code splitting, dialog accessibility, and no URL routing.

Scope: the React/Vite front end in `src/` at commit `4f19c235` of `testdevelmer/MiCAS`. The review was a static read of the code plus the four screenshots in `docs/screenshots/`. The app was not run in a browser.

| ID | Change | Impact | Effort |
| --- | --- | --- | --- |
| D1 | Fix heading letter-spacing so words stop running together | High | Low |
| B2 | Make light/dark mode per user instead of one global setting | High | Low |
| C1 | Lazy-load each view with `React.lazy` | High | Low |
| A1 | Give the call drawer and modals real dialog semantics and focus handling | High | Medium |
| B1 | Add URL routing so Back, refresh and deep links work | High | Medium |
| A2 | Fix tab and segmented-control ARIA | Medium | Low |
| A3 | Add table semantics (`scope`, `aria-sort`, captions) | Medium | Low |
| A4 | Add a skip link and a live-region toast for save and export results | Medium | Low |
| C2 | Remove the unused `@tanstack/react-table` dependency and unused font files | Low | Low |
| D2 | Set a minimum text size above 11px for table and body text | Medium | Medium |
| D3 | Replace hard-coded slate colors with theme tokens | Medium | High |
| E1 | Make Call Records filters collapsible, with active-filter chips | High | Medium |
| E2 | Export all filtered rows, not only the visible page | High | Medium |
| E3 | Add a density toggle and a page-size selector | Medium | Low |
| F1 | Extract shared Modal, Drawer, DataTable, Tabs and Toast components | Medium | High |
| F2 | Add DOM and accessibility tests | Medium | Medium |

### How the agent should use this report

- Each finding gives evidence (file and line at commit `4f19c235`), the fix, and a done-when check. Re-grep before editing, because line numbers drift.
- Work in the phases listed under the execution plan, one pull request per phase.
- After each phase run `npm run lint`, `npm test` and `npm run build`. All three must pass.
- Change the UI only. Leave `src/server/` and the billing, rating and retention logic untouched.

## Context and ground rules

MiCAS is a call accounting web app for Mitel MiVoice Business PBXs: one Node process (`server.ts`, Express, SQLite) serves a React 19, Vite 8 and Tailwind 4 single-page app, with ECharts for charts and lucide-react for icons.

### How the UI is organized

- `src/App.tsx` (724 lines) is the shell. It holds the sidebar, the top bar and a plain `activeTab` state that switches between nine views. There is no router.
- `src/views/` holds the nine views, about 19,000 lines in total. The largest are `PbxOrganizationView.tsx` (4,355), `AccountingTariffsView.tsx` (3,436) and `ReportsAlertsView.tsx` (2,714).
- Shared pieces live in `src/components/`: `CallDetailDrawer`, `ChangePasswordModal`, `EChartPanel`, `PeriodComparison` and the animated login in `components/login/`.
- Styling has two layers: `src/index.css` (Tailwind plus `glass-*` classes) and `src/console.css` (`app-*` and `dash-*` classes with `ui-console` and `ui-solid` variants).
- Appearance is chosen server-side: Glass, Console or Solid surface; light or dark; five accent palettes. It is saved through `PUT /api/v1/system/theme`.
- Eight operator roles change which navigation items and data a person sees.

### Rules for every change

- Test each visual change in Glass-light, Glass-dark, Console and Solid. Do not break any of the three surface styles.
- Keep honoring `prefers-reduced-motion`, which both CSS files already handle.
- Prefer native browser features (`<dialog>`, `inert`, `<details>`) over new dependencies.
- Keep peso formatting and `tabular-nums` on every money and duration column.

### Already good, so keep it

- A global `:focus-visible` outline in `src/index.css` (line 63).
- `aria-current="page"` on the active nav item and `aria-label` on icon-only buttons in `App.tsx`.
- Skeleton loaders and `aria-busy` on the dashboard, plus a reduced-motion path for the sign-in and sign-out transitions.
- `aria-label` on the min and max amount inputs in Call Records, which have no visible label of their own.

## A. Accessibility

The basics are in place, but overlays, tabs and tables lack the semantics that keyboard and screen-reader users depend on, and these fixes are mostly small.

### A1. Dialogs and the call drawer need real dialog behavior

- Problem: `src/components/CallDetailDrawer.tsx` renders a fixed overlay `div` with no `role="dialog"`, `aria-modal` or accessible name. Escape is wired on `window` (around line 161). Nothing moves focus into the drawer or back to the row that opened it.
- `src/components/ChangePasswordModal.tsx` has `role="dialog"`, `aria-modal` and a labelled title (lines 107 to 109) and handles Escape (line 44), but no focus handling was found in the file.
- The reconciliation drill-down in `src/views/ReportsAlertsView.tsx` (around line 2506) has `role="dialog"` and an `aria-label` but no labelled heading.
- The mobile navigation drawer in `src/App.tsx` (lines 560 to 567) handles Escape on its wrapper, which only fires if focus is already inside it, and no code moves focus there when it opens.
- Fix: build one shared `Modal` and `Drawer` on the native `<dialog>` element with `showModal()`. That gives a focus trap, Escape, an inert background and focus return to the opener. Add `aria-labelledby` pointing at the visible heading, and lock page scroll while open. Use it for all four overlays.
- Done when: with the keyboard only, Tab never leaves an open overlay, Escape closes it, and focus returns to the control that opened it.

### A2. Tabs and segmented controls use invalid or mixed ARIA

- Problem: the drawer’s tab buttons set `aria-selected` on plain buttons with no `role="tab"`, `tablist` or `tabpanel` (`CallDetailDrawer.tsx`, around line 262). That is invalid ARIA.
- Across `src/`, `glass-seg-btn` appears 32 times, `aria-pressed` 44 times and `role="tab"` 13 times, so the same visual control is coded three ways.
- Fix: create one `SegmentedControl` for filters and mode switches (`role="group"` with `aria-pressed` buttons) and one `Tabs` component for content panes (`tablist`, `tab`, `tabpanel`, arrow-key navigation, roving `tabindex`). Replace every ad hoc version.
- Done when: an automated axe run reports no `aria-allowed-attr` or `aria-required-parent` errors, and arrow keys move between tabs.

### A3. Tables have no semantic markup

- Problem: `scope`, `<caption>` and `aria-sort` appear zero times in `src/`, across 41 `<table>` elements. Call Records sorts on five columns (`SortKey` and `handleSort`, `src/views/CallRecordsView.tsx` lines 41 and 489), and a screen reader cannot tell which column is sorted or in which direction.
- Fix: add `scope="col"` to every `<th>`. Render sortable headers as a `<button>` inside a `<th aria-sort="ascending | descending | none">`. Add a visually hidden `<caption>` that names each table. Do this once in the shared `DataTable` (see F1) rather than per view.
- Done when: a screen reader announces column names, and the active sort column and direction.

### A4. No skip link, and results are not announced

- Problem: there is no skip-to-content link. The only programmatic focus move in `App.tsx` is `mainContentRef.focus()` after sign-in (around line 404).
- There is no toast or snackbar component, and only 14 uses of `aria-live`, `role="status"` or `role="alert"` in all of `src/`. On long pages such as Administration (2,103 lines) and Reports (2,714 lines) a save or export result appears far from the button that triggered it and may not be announced.
- Fix: add a skip link as the first focusable element in the shell, targeting `<main id="main">`. Add a `ToastRegion` in `App.tsx` (`aria-live="polite"`, with `role="alert"` for errors) exposed through a small hook, then move save, export, run-now and delete feedback onto it.
- Done when: the first Tab press on any view reveals “Skip to content”, and every save or export produces an announced message.

## B. Navigation and saved preferences

The app forgets where you are and who you are: there are no URLs for views, and one administrator’s theme toggle rewrites the look for everyone.

### B1. Add URL routing

- Problem: `activeTab` is plain React state in `src/App.tsx`, mirrored to `sessionStorage` (lines 79 to 104 and 279 to 287). No code uses `pushState`, `hashchange`, `popstate` or a router. The browser Back button leaves the app, a view cannot be bookmarked, and nobody can send a colleague a link to a call record or report.
- Call Records filters (`callFilterPreset`), the quarantine site and the simulator preset are also state-only and are lost on refresh.
- Fix: sync the view with the URL using a small custom hook on `location.hash` or the History API, with no new dependency. Example routes: `#/calls?from=2026-12-01&dir=outbound&page=2&sort=started_at:desc&call=123`. Keep the site filter in the query string as well.
- Run every parsed route through the existing role guard in `App.tsx` (the effect at lines 212 to 220), so a department-scoped role that opens `#/inspector` still lands on the dashboard.
- Done when: Back and Forward move between views, and pasting a URL after signing in reproduces the same view, filters and open call.

### B2. Make light and dark mode a per-user setting

- Problem: `toggleColorMode` in `src/App.tsx` (lines 344 to 367) sends `PUT /api/v1/system/theme` when the user is a Super Administrator or System Administrator. That changes light or dark mode for every operator. For all other roles the toggle only changes in-memory state, so a reload resets it.
- `sidebarCollapsed` is `useState(false)` (line 144) and is never saved, so the sidebar re-expands on every visit.
- Fix: store the person’s color mode in `localStorage` (for example `micas_color_mode`), defaulting to `prefers-color-scheme`, then to the server default. Apply that local value on top of `uiTheme.colorMode` before `applyUiThemeToDocument` runs. The top-bar toggle then never writes to the server.
- Keep surface style, accent and the default color mode in Administration, Appearance. Keep the server value for PDF reports, which the README says follow the saved appearance.
- Save `sidebarCollapsed` in `localStorage` too.
- Done when: an administrator’s toggle does not change another session after reload, a non-administrator’s choice survives reload, and the sidebar state survives reload.

## C. Performance

Every operator downloads all nine views and ECharts up front, even on the sign-in screen, and a few dependencies are dead weight. Bundle sizes were not measured in this review, so record them before and after.

### C1. Lazy-load each view

- Problem: `src/App.tsx` imports all nine views statically (lines 33 to 41, about 19,000 lines), and `React.lazy` and `Suspense` appear nowhere in `src/`. `vite.config.ts` already splits ECharts and zrender into their own chunks, but because they are imported statically, the browser still loads them on first paint.
- Fix: load each view with `lazy(() => import('./views/CallRecordsView.tsx').then((m) => ({ default: m.CallRecordsView })))`, since the views use named exports. Wrap the view area (`<div key={activeTab} className="ui-view-enter">`) in `<Suspense>` with a skeleton built from the existing `dash-skeleton-block` class.
- Load `EChartPanel` and `charts/TelemetryCharts` lazily as well. Keep `AuthGate` eager, since the sign-in screen needs it at first paint.
- Start the chunk download when a nav item receives hover or focus, so the switch feels instant.
- Add an error boundary with a “Reload” action around the lazy views. The README upgrade path replaces the built files while old tabs stay open, and an old tab will fail to fetch renamed chunks.
- Done when: the sign-in page loads no view chunk and no ECharts chunk, `npm run build` lists separate chunks per view, and the before and after transfer sizes are recorded in the pull request.

### C2. Remove unused dependencies and font files

- Problem: `@tanstack/react-table` is listed in `package.json` and referenced in the `manualChunks` rule in `vite.config.ts`, but nothing in `src/` imports it.
- `src/main.tsx` imports 14 font stylesheets: DM Sans at four weights plus their italics (8 files), Plus Jakarta Sans at three weights and JetBrains Mono at three weights. Whether the italics are used was not checked.
- Both `package-lock.json` and `bun.lock` are committed, while the README and installer use npm.
- Fix: remove the unused package from `package.json`, the lock file and `manualChunks`. Run `grep -rn "italic" src` and drop the italic font files if nothing uses them. Switch to Latin-only imports such as `@fontsource/dm-sans/latin-500.css` if no other scripts are needed. Keep one lock file, `package-lock.json`.
- Done when: `npm ls @tanstack/react-table` is empty, the build passes, no screen looks different, and the browser’s Network tab shows fewer font requests.

## D. Visual design and typography

The dark glass look is attractive, but panel headings are set too tight, body text is very small, and only the dashboard follows the theme tokens.

### D1. Panel headings run their words together

- Problem: in `docs/screenshots/dashboard-overview.jpg` the headings read “Calltraffic”, “Chargesbydestination”, “Recentcallactivity” and “Collectorhealth”. The cause is negative tracking on Plus Jakarta Sans in `src/console.css`: `.dash-panel-heading h2` uses `letter-spacing: -0.015em` (line 689) and `.dash-heading h1` uses `-0.045em` (line 475).
- The same rule sets `font-weight: 750`, but `src/main.tsx` only loads Plus Jakarta Sans at 500, 600 and 700, so the browser silently renders 700.
- Fix: use `letter-spacing: -0.01em` or looser for headings of 16px and below, and no tighter than `-0.02em` for the page `h1`. Add `word-spacing: 0.04em` if the words still crowd. Change the weight to 700.
- Done when: the dashboard screenshots are retaken in Glass, Console and Solid, and every panel heading reads as separate words at 100% zoom.

### D2. Set a minimum text size

- Problem: `text-[11px]` appears 219 times in `src/`, plus `text-[10px]` twice. It is used for table secondary lines, helper text and labels, for example the controller, owner and department lines in Call Records. The single `text-[8px]` is decorative keypad lettering in `components/login/PhoneChassis.tsx` and can stay.
- Fix: define type tokens in `src/index.css` using Tailwind 4 `@theme` (for example `--text-meta: 12px`, `--text-body: 13px`). Replace `text-[11px]` with the meta token, and keep 11px only for uppercase eyebrow labels such as the navigation group titles.
- Done when: no `text-[10px]` remains, `text-[11px]` appears only on eyebrow labels, and the page still reflows without horizontal scrolling at 200% zoom.

### D3. Move views onto theme tokens and one page header

- Problem: `src/views` and `src/components` contain 2,088 `text-slate-*` and `dark:text-slate-*` classes and zero references to the `--workspace-muted` token, which `src/console.css` defines separately for each theme (lines 11, 30, 67 and 80). Only the dashboard uses the token-based `dash-*` and `app-*` classes, so Console and Solid surfaces do not carry through to the other views.
- Page titles are inconsistent: the dashboard `<h1>` is styled by `.dash-heading h1` and looks much larger than the `text-xl font-bold` titles on Call Records and Tariff Plans.
- The top bar prints the view name (`App.tsx` lines 578 to 581) and every view prints the same name again as an `<h1>`.
- Fix: define semantic utilities (`text-strong`, `text-body`, `text-muted`, `border-line`) that map to the workspace tokens. Replace the common pairs with a codemod: `text-slate-900 dark:text-slate-100` to `text-strong`, `text-slate-700 dark:text-slate-300` to `text-body`, `text-slate-600 dark:text-slate-400` to `text-muted`.
- Create one `PageHeader` (title, description, actions) and use it in all nine views. Make the top bar show only the enterprise name, or make its view title a non-heading element.
- Migrate one view per pull request, starting with Call Records.
- Done when: switching to Console and Solid changes muted and strong text in every view, and every view uses `PageHeader`.

## E. Call Records and other data-heavy screens

Call Records is the screen finance and telecom staff live in, and today its filters push the table below the fold and its export covers only 25 rows.

### E1. Collapse the filters and show active filters as chips

- Problem: in `docs/screenshots/call-records.jpg` three rows of filters are always open, and the table header starts about 510px down a 920px-high capture, so only three or four rows are visible without scrolling. The filter block spans roughly lines 941 to 1170 of `src/views/CallRecordsView.tsx`.
- Fix: keep the search box and the direction pills visible, and put everything else (category, outcome, billing state, date range, minimum seconds, the three amount ranges) behind a “Filters” disclosure that shows the number of active filters. Show each active filter as a removable chip above the table, with a “Clear all” action. Reuse `handleResetFilters` (line 455).
- Show date ranges in the chips as `2026-12-01 to 2026-12-05`. The native date inputs render as `mm/dd/yyyy` in the screenshot, while the table uses `2026-12-05 15:05:14`.
- Done when: at 1440 by 900 the table header sits within the top 300px with filters collapsed, each active filter has a chip, and removing a chip reloads the data.

### E2. Export every filtered record, not only the visible page

- Problem: `handleDownloadCsv` (line 541) saves `smdr_calls_page_${page}.csv`, and the export panel says “Export N visible row(s) on page P” (line 724). A finance user filtering a month of calls gets 25 rows.
- The server clamps `limit` to between 10 and 100 (`src/server/routes.ts`, lines 958 and 1430), so the UI cannot request everything in one call.
- Fix: add an “Export all N filtered records” action that fetches pages of 100 with the same filters, shows progress with a Cancel button, then downloads one file named from the date range. Keep “Export this page” as the second option.
- If the volume makes that too slow, do not change `src/server/` silently. Report back that a dedicated export endpoint is needed and let the owner approve it. The Reports module already produces CSV, Excel and PDF exports, so linking to it is an interim option.
- Done when: the downloaded file row count equals the “Showing X of N” total for the same filters.

### E3. Add page size and density controls

- Problem: the page size is hard-coded as `limit: '25'` (lines 224, 309 and 355) with no selector. Rows wrap the controller, owner and department onto three or four lines, as seen in the screenshot.
- Fix: add a page-size selector with 25, 50 and 100 (the server allows up to 100). Add a Comfortable and Compact density toggle that changes row padding. Truncate the owner and department line to one line with a `title` tooltip. Save both choices in `localStorage` per person.
- Optional: a column visibility menu for the ten columns.
- Check that each row opens the drawer from the keyboard, with a real button or link in the first cell, before adding more row actions.
- Done when: the choices survive a reload and a 100-row page keeps the sticky header visible while scrolling.

Apply the same filter-chip and page-size pattern to the exceptions and zero-usage tabs in the same file, and to `AuditLogsView.tsx` and the quarantine list in `SmdrInspectorView.tsx`.

## F. Shared components and UI tests

Most of the fixes above would otherwise be repeated in nine large files, so build the shared pieces first and add a safety net that can catch UI regressions.

### F1. Extract a small shared component layer

- Problem: the views are very large (`PbxOrganizationView.tsx` 4,355 lines, `AccountingTariffsView.tsx` 3,436, `ReportsAlertsView.tsx` 2,714) and repeat the same markup. The three min and max amount blocks in `CallRecordsView.tsx` (around lines 1088 to 1170) are identical apart from their names. `PbxOrganizationView.tsx` alone has 57 `<input>` elements and `AccountingTariffsView.tsx` has 33.
- Fix: create `src/components/ui/` with `Modal`, `Drawer`, `Tabs`, `SegmentedControl`, `DataTable` (sortable headers, captions, sticky header, density), `Field` (label, control, hint and error wired with `htmlFor` and `aria-describedby`), `RangeField` (min to max), `ToastRegion`, `PageHeader` and `EmptyState`.
- Build them in the order the phases need them, and have each fix in sections A to E land inside these components first.
- When migrating `PbxOrganizationView.tsx` and `AccountingTariffsView.tsx`, split each by tab into its own file. That also allows lazy loading at tab level later.
- Done when: the overlay, tab, table and form patterns exist once each, and no view defines its own `role="dialog"` markup.

### F2. Add DOM and accessibility tests

- Problem: `package.json` contains no Testing Library, jsdom or happy-dom, Playwright or axe. The 14 files in `tests/` are Vitest tests for the server, billing and one login state machine, so UI changes have no automated check.
- Fix: add `@playwright/test` and `@axe-core/playwright` as dev dependencies and a `test:ui` script. The smoke suite signs in with the local demo data described in the README, opens each of the nine views in light and dark mode and in the Glass, Console and Solid surfaces, and fails on serious or critical axe violations.
- Add keyboard tests for the dialog focus trap (A1), the skip link (A4) and the tab arrow keys (A2). Add screenshot baselines for the dashboard and Call Records at 1440 by 900 and 390 by 844.
- Add Vitest component tests with Testing Library for `Modal`, `Tabs` and `DataTable`.
- Run axe once before any fixes and commit the list of existing violations as the baseline, so progress can be measured.
- Done when: `npm run test:ui` passes on a clean checkout and the baseline file shrinks with each phase.

## Execution plan

Work in seven phases, one pull request each (several for phases 3, 5 and 6), and stop at any phase whose gate fails.

1. **Baseline.** Run `npm ci`, `npm run lint`, `npm test` and `npm run build`. Record the chunk sizes from the build output. Retake the four README screenshots. Add Playwright and axe, and commit the list of existing violations (the first part of F2).
2. **Quick wins.** D1 heading tracking, B2 per-user color mode and a saved sidebar state, C2 dependency and font cleanup, the A4 skip link, and the D2 type tokens (defined but not yet applied everywhere).
3. **Performance.** C1 lazy-loaded views with a skeleton fallback, an error boundary and hover preloading. Compare the recorded chunk sizes.
4. **Shared components and accessibility.** One pull request each, in this order: `Modal` and `Drawer` (A1), `Tabs` and `SegmentedControl` (A2), `DataTable` (A3), `ToastRegion` and its migration (A4), then the remaining F1 components.
5. **Navigation.** B1 URL routing, with a route test for every role guard.
6. **Call Records.** E3 page size and density, then E1 filters and chips, then E2 full export. Repeat the pattern on the other list screens.
7. **Token migration.** D3, one view per pull request, starting with Call Records, then `PageHeader` everywhere. Finish F2 so the axe baseline holds zero serious or critical violations.

### Gate for every phase

- `npm run lint`, `npm test` and `npm run build` pass. Once it exists, `npm run test:ui` passes too.
- For any visual change, attach before and after screenshots for Glass-light, Glass-dark, Console and Solid at 1440 by 900 and 390 by 844.
- No file under `src/server/` is modified.

### Decisions for the owner

- B1: hash routes need no server change. History API paths would need a fallback route in `server.ts` and in `packaging/nginx/smdr-insight.conf`. Use hash routes unless the owner approves the server change.
- E2: a full export may need a dedicated export endpoint, which is outside a UI-only change.
- B2: confirm that administrators no longer set light or dark mode for everyone from the top bar, and that the Administration, Appearance default remains.

## Evidence and limits of this review

Every finding comes from reading the code at commit `4f19c235` or the README screenshots; nothing was measured in a running browser. Repository: [testdevelmer/MiCAS](https://github.com/testdevelmer/MiCAS).

### What was read

- Fully: `README.md`, `docs/ARCHITECTURE.md`, `package.json`, `vite.config.ts`, `index.html`, `src/main.tsx` and `src/App.tsx`.
- In part: `src/index.css` (the base layer), `src/console.css` (responsive rules and heading styles), `CallDetailDrawer.tsx` (overlay and tabs), `CallRecordsView.tsx` (filters, sorting, export, paging), `ReportsAlertsView.tsx` (one dialog) and `EChartPanel.tsx`.
- Counts such as the 219 `text-[11px]` classes and 2,088 `text-slate-*` classes came from `grep` across `src/`.
- The four images in `docs/screenshots/`.
- From `src/server/routes.ts`, only the `limit` clamps. The review notes in `docs/internal/` were skimmed by heading and cover billing and backend issues, not the UI.

### Not verified, so check these next

- The app was not run, and no Lighthouse, axe, bundle-size or color-contrast measurements were taken.
- Not reviewed in depth: `PbxOrganizationView`, `AccountingTariffsView`, `AdminLinuxView`, `SmdrInspectorView`, `AuditLogsView`, `HelpView`, `PeriodComparison`, `charts/TelemetryCharts` and the animated sign-in in `components/login/`. Expect the A, D and E patterns to repeat there.
- `EChartPanel` gives a chart a name only when the caller passes a `label`. Whether charts offer a text or table alternative to their data was not checked.
- Whether Escape closes the reconciliation drill-down dialog in `ReportsAlertsView.tsx`.
- Whether the dashboard’s 15-second live refresh (`DashboardView.tsx`, around line 236) pauses while the browser tab is hidden.
- The large empty panel at the top left of `docs/screenshots/admin-retention.jpg` may be a capture artifact or a rendering gap. Check it in the running app.
