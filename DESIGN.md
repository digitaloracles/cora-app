# Cora for macOS: design system

A native utility: it lives in the menu bar, reads at a glance, and opens into a calm live view. It follows Quota's conventions so the two apps feel related, with Cora's agents as the subject: their colors and faces carry the identity, the chrome stays system.

## Principles

- **Agents first.** People recognize agents by face and color, so the avatar (picture from the space, or initial on the agent's color) leads every row. Working agents get a 2 pt ring in their own color; switched-off agents are dimmed to 45%.
- **What is happening now.** The popover row shows the step an agent is on (its last thought in italics) instead of static metadata; static metadata (model, 7-day tokens) appears only when nothing runs.
- **Color means state.** Quota levels use green, orange (≤ 20% left) and red (≤ 5% left). Step kinds have one tint each. Agent colors come from the space and are used only for avatars, rings and live-turn outlines.
- **Native materials.** System font, semantic colors, popover and window materials: light, dark and accessibility settings work for free.

## Color

| Token | Value | Use |
| --- | --- | --- |
| `level.normal` | `Color.green` | quota bar, more than 20% left |
| `level.warning` | `Color.orange` | 6–20% left; menu bar text too |
| `level.critical` | `Color.red` | 5% or less left; menu bar text too |
| `state.working` | `Color.green` | state dot |
| `state.listening` | `Color.blue` | state dot |
| `state.idle` / `state.off` | secondary at 60% / 30% | state dot |
| `step.thinking` | `Color.purple` | brain glyph; text italic secondary |
| `step.tool` | `Color.blue` | wrench glyph; name monospaced semibold |
| `step.text` | `Color.green` | speech glyph; primary text |
| `step.note` | secondary | info glyph |
| `surface.card` | primary at 5% | account cards, usage strip |
| `surface.row` | primary at 3.5% (7% when working) | agent rows |
| `surface.track` | primary at 9% | empty part of bars |
| `surface.badge` | primary at 7% | plan and state badges |
| `heat.0`…`heat.4` | primary 8%, amber `#F2A93B` at 22/45/70/100% | token heatmap squares, as in the panel |

## Typography

SF Pro only; digits `monospacedDigit()`. Monospaced design only for tool names, arguments and results.

| Role | Size | Weight |
| --- | --- | --- |
| Menu bar count and percent | 12 | medium, monospaced digits |
| Popover title, agent and provider names | 13 | semibold |
| Section titles | 11 | semibold, secondary |
| Row secondary, live step, reset countdown | 11 | regular, secondary |
| Badges | 10 | medium |
| Window agent name | 20 | semibold |
| Usage figures | 17 | semibold |
| Steps | 12 (tool args/results 11) | regular |

## Spacing and shape

- Popover 360 pt wide; header padding 16 horizontal, 14 top, 12 bottom; content padding 10; 14 between sections; 8 between rows.
- Cards and rows: 10–12 pt padding, 10 pt continuous corner radius. Thread rows 8 pt radius.
- Usage bar: 5 pt capsule; non-zero values at least 5 pt wide.
- Live window: 640×480 minimum, sidebar 180–210 pt, detail padding 20, 18 between blocks. Live turn outline 1 pt in the agent's color at 50%.

## Components

- **App icon**: the usecora.space halftone planet in black on a white tile, the panel's logo (`design/app-icon.svg`, planet at 80% of the tile). iOS `AppIcon.appiconset/AppIcon.png` is the full 1024 tile (the system masks it) and `Mark.png` its 512 copy; macOS `Resources/AppIcon.png` puts it on Apple's grid (824 pt rounded rectangle, radius 185, in 1024, soft shadow), from which `build-app.sh` makes the `.icns`.
- **Main menu** (`MainMenu`): while the window is open the app is a regular app and shows its own menus: Cora (About, Check for Updates…, Services, Hide, Hide Others, Show All, Quit; with a newer release the second item reads Update to Cora 0.3.7…), Edit (Undo, Redo, Cut, Copy, Paste, Select All, for the panel's fields), View (Reload ⌘R, Back ⌘[, Forward ⌘], Actual Size ⌘0, Zoom In ⌘+, Zoom Out ⌘-, Enter Full Screen), Window (Minimize, Zoom, Close ⌘W, Bring All to Front) and Help (Cora Guide, usecora.space/docs). View commands act on the panel's web view.
- **Update banner** (`UpdateBanner`): under the popover's header, 10 pt from its sides, while a newer release is offered: `arrow.down.circle.fill` 18 in the accent color, `Cora 0.3.7 is available` 12 semibold, `You have 0.3.6.` 11 secondary, then **Update** (bordered prominent, small) and the links **Later** and **What's new** (11). Card: accent at 10% with a 1 pt accent-25% border, radius 10. Downloading and installing replace the buttons with a small spinner and say which; a failure turns the line orange with the reason, and offers **Download** (the disk image) and **Try again**.
- **Update chip** (`UpdateChip`): in the window's bar, right of the spacer, while a newer release exists: capsule accent at 12%, 22 tall, glyph 11 and `Update to 0.3.7` 11 semibold in the accent color; a click opens the same alert as the menu.
- **Menu bar label**: the Cora sphere (template image) with the number of working agents small at its top right, then the pinned quotas; 55% opacity while not connected or failing.
- **Agent row** (`AgentRow`): avatar 30, name, state badge, today's tokens on the right; second line is the live step, else the live thread name, else model and 7-day tokens.
- **Subscription row** (`SubscriptionRow`): provider mark 14 pt, always one line tall and aligned to the first line (`ProviderMark`); name (provider, plus label or mailbox only when two share a provider) then the account-wide windows, shortest first, one line each (`WindowFigures`): length tag (`5h`, `24h`, `7d`/`7g`, `30d`; 10 semibold secondary on a primary-7% capsule, 28 pt), reset countdown (42 pt, right-aligned), `LeftBar` 36 pt (full = untouched, empty = at the limit, level color), % left 12 semibold in 38 pt, never wrapped (orange/red near the limit). The first window sits on the name's line, the second on the line under it, aligned to the same columns: two lines only where there are two limits. Pay-as-you-go: `Balance` and the amount. No reading: a short issue word and `–`. Pin glyph on the first line (accent `pin.fill` when pinned). Stale readings at 60% opacity. Rows sit in one grouped block (primary at 4%, radius 10) separated by inset dividers.
- **Subscription details** (`SubscriptionDetail`): a click on a row opens it under the name (the store keeps it open while the app runs). Inset card (primary at 4%, radius 8): every window with its full name (`5-hour session`, `Weekly · Fable`), % left, full-width `LeftBar`, exact reset (countdown, then the time today, weekday and time within a week, else the date) and % used; model-scoped windows after the account-wide ones; every balance (total in semibold); then plan, mailbox, the agents that run on it and when it was last read, 10 pt secondary.
- **Menu bar quotas** (`MenuBarTitle`): per pinned subscription the provider icon and what is left at 12 pt. A subscription with two limits stacks them at 9 pt with an 8 pt secondary tag (`5h 64%` over `7d 80%`); subscriptions of one provider share the icon, one column each; single-figure ones of one provider share one column.
- **Tokens summary** (`TokensSummary`): the Tokens tab of the popover shows it whole; the window's Tokens page uses its subscription rows only, in two blocks side by side from 720 pt of content width: subscription rows, a one-line hint about pins, then one line per agent with tokens in the last 7 days (avatar 20, name, bar in the agent's color proportional to the busiest agent, figure), total in the section title. Nothing else: no emails, plans, in/out or turns.
- **Tokens page** (`TokensPage`): follows the window's width, content up to 1100 pt: title, subscriptions (one or two columns), then `UsageHeatmaps`: a `Usage` heading with the `less ▢▢▢▢▢ more` legend, an `All together` card, then one card per agent sorted by tokens spent, one to three per row (each at least 288 pt). Cards: primary at 4%, radius 10, padding 12; header avatar 22, name 13 semibold, total 11 secondary.
- **Token heatmap** (`TokenHeatmap`, the panel's heatmap): one square per day from the first recorded use to today, weeks as columns from Monday, month labels 9 pt where three columns apart, date range 10 pt above, a readout line under it (the hovered day `18 Nov · 1.2M tokens · 14 turns`, else the model or a hint). Five levels relative to the busiest day: empty primary at 8%, then amber `#F2A93B` at 22, 45, 70 and 100%; radius 2.5, gap 3. Squares grow with the width (10–18 pt together, 10–14 pt per agent) and below 10 pt the map scrolls sideways, opened on today. Data: `/app/v1/usage` (a year), else the snapshot's 31 days.
- **Connect panel** (`ConnectPanel`): title, one explanatory line, space address field, small prominent Connect button with progress text, issue line, read-only footnote.
- **Live window** (`LiveWindow`): split view; the sidebar starts with a Tokens entry (`TokensPage`) and a Plans entry (`PlansPage`), then the agents section with `AgentDetail` — header (avatar 44, name, state, model), usage strip (today / 7 days / 30 days with in·out·turns, 30-day bars, tightest window per account), live turns (`LiveTurn`: thread name, elapsed timer, tokens, link, goal, auto-scrolling step list), threads (`ThreadList`: expand to the thread's recent turns with their last steps and output).
- **Plans page** (`PlansPage`): third sidebar entry, `checklist` glyph with the number of open plans as badge. Content up to 900 pt: title 20 semibold with `N in progress · M finished` (11 secondary) on the right; `In progress`: one `PlanCard` per open plan; `History`: finished plans in one grouped block (primary at 4%, radius 10, dividers inset 38) of `PlanHistoryRow`, newest first, then a small `Show older plans` button while the server has more. A server without plans shows one secondary line asking for an update.
- **Plan card** (`PlanCard`): primary at 4%, radius 10, padding 12, 1 pt outline in the agent's color at 35% (orange when blocked). Agent face 28, plan name 13 semibold (two lines), `agent · thread` 11 secondary, `PlanStatusBadge` (as `StateBadge`: green in progress, orange blocked, faded green completed, grey closed) and the thread link; `PlanProgress` (5 pt capsule, agent color, max 260) with `2 of 5 steps` and the last change; the blocker as an orange `exclamationmark.triangle.fill` line; then the destructive Close plan action for a manageable open plan (confirm its name before sending), then `PlanChecklist`. In an agent's page its open plans sit between live turns and threads, without the face.
- **Popover Plans tab**: the fifth tab after Threads. Every open plan as a compact `PlanCard` head only (face 24, padding 10, spacing 8: name, place, badge, thread link, progress and the blocker, no checklist), then an `All plans` link; finished plans are not shown in the popover, only in the window. A click on a card opens the window on the Plans page scrolled to that plan, its outline at full color and 2 pt for two seconds; the header window button opens that page too while the tab is shown.
- **Plan checklist** (`PlanChecklist`): one line per item, `N. text` at 12: done `checkmark.circle.fill` green with secondary text, current `arrow.right.circle.fill` accent in semibold, blocked `exclamationmark.circle.fill` orange, pending `circle` secondary, left undone by a closed plan `minus.circle` faded. Items with linked reasoning show `12 steps` and a chevron; a click opens their `StepRow`s in the live-turn well (text background at 60%, radius 8), read from `/app/v1/threads/{id}/plans/{plan}/tasks/{item}`.
- **Spaces** (`Spaces`, `SpaceSwitcher`): one Mac reads several spaces, each with its own token and stream. With two or more, the popover shows a row of chips under the header (22 pt high, capsule, primary at 4% / 12% when selected, a 6 pt dot: green ready, amber with the count while agents work, orange offline) ending with `+`; the window shows a menu picker on top of the sidebar. The menu bar adds up the working agents and the pinned subscriptions of every space. "Add another space…" lives in the header menu; the address panel then has a Cancel button.
- **Panel window** (`PanelWindowView`): the window is the space's own panel in the app's browser (`WKWebView`, default data store, Safari user agent), local (`http://127.0.0.1:4370`) or remote. Agents, plans, threads and quotas stay in the menu bar popover; the window has no native pages of its own. Hidden title bar; a 40 pt `.bar` strip (`TopBar`) beside the traffic lights: the space menu (capsule, primary at 7%, 7 pt dot green loaded / amber loading / orange failed, space name 12 semibold, up-down chevron; items `This Mac`, the remote spaces, `Create a space on this Mac…`, `Connect a remote space…`), back, forward, reload, then on the right the host in 11 secondary, `Open the panel in your browser` (safari, the system browser) and the **Browser** button (`BrowserToggle`: capsule 24 tall, `sidebar.right` 12 + `Browser` 11 semibold + the tab count 10 secondary when there are tabs; primary at 12% while the pages beside the panel are on screen, 5% otherwise). It opens a first blank tab with the address field focused, then shows or hides the tabs beside the panel without closing them; View › Browser Beside the Panel ⇧⌘B does the same. Opening or selecting a tab, including when an agent acts on one, shows them again. Minimum 760×520. A load failure covers the web view with `PanelProblem` (glyph, one line, the error, Reload).
- **Pages beside the panel** (`PanelArea`, `PageTabs`, `SidePage`): a link the panel opens in a new tab (an agent's Desktop, a shared link, any site) opens in the window, to the right of the panel in an `HSplitView` (panel at least 380 pt, pages at least 340, ideal 620), in the panel's own session. On top a 32 pt `.bar` strip of tabs: one capsule per page (24 tall, primary at 12% when current, 4% otherwise; a mini spinner while loading, the title 11 — semibold when current — up to 160 pt, an `xmark` 8 bold to close), then `+` for a new tab. Under it the page's 32 pt bar: back, reload/stop, the address field (11, primary-6% rounded 6, plain; Return loads an address — http for this Mac's own names, https otherwise — or searches the words), `Open the page in your browser` (safari) and `Close the page` (xmark.circle). A new tab from a page becomes a tab too. Sign-in, OAuth consent and device authorization links from the panel always open in the system browser, regardless of provider. The panel stays available for codes and status updates. **View › Open Links in Cora** (on by default, kept in `UserDefaults` `openLinksInApp`) sends new tabs to the person's browser when off; View › New Tab ⌘T and Close the Page Beside ⇧⌘W act on the tabs. Closing a page stops what it runs (a desktop's connection).
- **Agent cursor on a page** (`PageBridge`, `agent-cursor.js` inside it): when an agent drives a page beside the panel (`app_browser`, on the owner's word), a 22 pt arrow in the agent's color with a `#f2efe8` 1.3 stroke and a pill under it (`Name · what it does`, 11 semibold, the agent's color with black or white text by contrast, radius full with the top-left 3) glide over the page with Eärendil's agent-cursor spring (stiffness 150, damping 17, heading offset −133°, lean up to ±35°, turn rate up to 720°/s), breathe with a glow in the agent's color (2.6 s), and land with a ring (28 pt, 2 pt border, 0.7 s) before a click. It lives in a content world of Cora's own, above the page (`z-index` max, no pointer events), fades out 5 s after the agent stops, and stays still with Reduce Motion. The page's tab comes to the front while the agent acts; the window opens if it was closed, without taking the focus.
- **Welcome** (`Welcome`): the first launch without spaces. App icon 76, `Where should your space run?` 24 semibold, one 13 secondary line, then two `ChoiceTile`s side by side, at most 600 pt together: SF symbol 22 in amber `#F2A93B`, title 15 semibold, 12 secondary text, an 11 tertiary note with the trade-off; primary at 4% (7% on hover), radius 12 continuous, 1 pt outline at 10% that turns amber 1.5 pt on hover.
- **Create local** (`CreateLocal`): icon 52 with title 22 semibold and the 127.0.0.1 line; a two-column grid (DeepSeek key secure field with its note and `Get a key` link; first agent's name); large prominent amber `Create the space`. Then the real steps (`StepLine`) on a vertical line: pending ring, running spinner with the live activity in 11 monospaced (npm and server output), done green check with the connector turning green, failed orange triangle with the message in orange. When all are done, `The space is ready. Opening the panel…` in green semibold, and the panel opens on the first agent's chat.
- **Connect remote** (`ConnectRemote`): globe 30 amber, title 22, explanation, large address field, amber Connect, Back, the authorization progress as in `ConnectPanel`.
- **Step row** (`StepRow`): kind glyph, content, time on the right.

## Copy

English with Italian localization. Sentence case, short, no exclamation marks. Countdowns `2h 10m`, `3d 4h` (`3g 4h`). Token counts `950`, `45.2k`, `1.25M`.

## iOS: live work

- **What runs now updates by itself.** While the app is in front, the event stream moves every running turn step by step; a full snapshot is read again on start, end and plan events and once a minute.
- **Live dot** (`LiveDot`): the green state dot pulses (opacity 1 ↔ 0.3, 0.8 s) while an agent works; still otherwise.
- **Live line** (`LiveNowLine`): in thread and plan rows, in place of the last reasoning: pulsing dot 7, «Buzz sta lavorando» footnote semibold green, elapsed time caption2 secondary; under it the step the agent is on, footnote secondary, italic for thinking, two lines at most.
- **Thread and plan details**: each running turn in its own section (in a thread before the finished turns, in a plan after the checklist) headed by the live dot, «<agent> sta lavorando» and the elapsed time, steps newest first as they arrive; the finished turns follow and are read again whenever a turn starts or ends.

- **iPhone Space tab**: the selected space’s panel fills the first tab. Only its own navigation appears at the bottom. A compact header switches spaces, opens Spaces management, and returns to the app tabs using the trailing close button.

- **Compatibility banner** (`CompatibilityBanner`): above the tabs of the space on screen, only while the app and that space do not fit (from the snapshot's `server`: its version and the oldest app it accepts). Same card as the macOS update banner: accent at 10% with a 1 pt accent-25% border, radius 10, padding 12, 12 from the sides. `arrow.down.circle.fill` with «Aggiorna l’app Cora» and the version needed when the app is too old (**Apri TestFlight** on TestFlight installs); `arrow.triangle.2.circlepath.circle.fill` with «Aggiorna lo spazio» when the space is too old: the owner gets **Apri il pannello**, everyone else is told to ask the owner. Title subheadline semibold, detail caption secondary.

## iOS: updates

- **A new version of the app loads fresh panels.** On its first launch after an update the app empties every space's panel caches and service workers before any panel loads; the panel session cookie and the panel's local settings stay, so nobody signs in again.
- **A new build of the space loads by itself.** The panel compares its build with the one the server reports and reloads when the page comes back to the front; inside the app that happens when the app returns from the background.

## Linux and Windows desktop (`desktop/`)

Follows the exact same palette, typography scale, spacing, radii, and component hierarchy as macOS (`desktop/src/renderer/styles.css`):
- System UI stack (`-apple-system, BlinkMacSystemFont, "Segoe UI", "Inter", system-ui, sans-serif`) with `font-variant-numeric: tabular-nums`; monospace reserved for tool names, arguments, results, live setup activity, and `cora://` links.
- Automatic light/dark semantic variables via `prefers-color-scheme`, identical quota threshold colors (`#22c55e`, `#f59e0b`, `#ef4444`), step tints, 5 px pill bars, 2 px agent-color working rings, 45% dimmed disabled agents, and `#F2A93B` amber heatmap.
- **44 px window top bar**: Cora mark, unified top-left **Space Switcher** (status dot, laptop/globe icon, active space name, chevron opening a popover listing This computer and remote spaces plus Create/Manage local space and Connect remote space), 3-tab segmented control (**Panel**, **Live**, **Plans** — never a separate Local space tab), panel Back/Forward/Reload icons in Panel mode, update pill with stage icon & progress, external-browser icon button, and split-pane Side Browser toggle.
- **Integrated Local Space & creation wizard**: when a local space exists it is auto-authenticated (`/api/login`), auto-paired (`/api/app/pairings` → `/app/v1/session`), listed in the top-left Space Switcher, and rendered directly inside the app Panel view (as well as Live, Plans, Side Browser, and `cora.bar`). Clicking **Create local space** hides the creation form and button immediately, displaying a live vertical step-by-step wizard (folder, agent engines, Brain DB, agent container, local server, panel sign-in, app connection) that transitions automatically into the authenticated embedded panel once ready.
- **Cohesive iconography**: crisp 1.75 px stroke inline SVG icons (`desktop/src/renderer/icons.mjs`) across top bar, space menu, wizard steps, live turn steps (brain, wrench, speech, info), plans, side browser, and tray popover, paired with monochrome template provider marks (`desktop/omarchy-plugin/cora.bar/icons/*.svg` via CSS `mask-image`) on detected agent engines and subscription quota cards so icons stay sharp in light and dark mode.

## Android

The native Android companion (`android/`, Kotlin + Jetpack Compose + Material 3, `space.usecora.android`) mirrors the iOS companion layout and uses the same visual tokens in light and dark mode:

- **Palette (`Theme.kt`)**: Cora accent (`#007AFF` light / `#0A84FF` dark) drives `primary`, `primaryContainer`, `secondaryContainer` (14–22% alpha), and `onSecondaryContainer` so Material 3 pills, tonal buttons, and the active navigation indicator stay on the Cora accent rather than default M3 lavender. Quota levels (`#2E7D32`/`#34C759`, `#E65100`/`#FF9500`, `#C62828`/`#FF3B30`), step tints (purple thinking, blue tool, green text), and neutral surfaces (`surface.card`, `surface.row`, `surface.track`, `surface.badge`) match the tokens above.
- **5-tab bottom navigation (`CoraAppUi.kt`)**: `Space`, `Agents`, `Subscriptions`, `Threads`, `Plans` (IT: `Spazio`, `Agenti`, `Abbonamenti`, `Thread`, `Piani`) rendered at `11 sp` medium, `maxLines = 1`, `softWrap = false`, `overflow = Ellipsis` so all five localized labels stay legible without clipping on narrow phones (1080×2400).
- **Agent & subscription cards**: 34 dp avatar with 2 dp ring in the agent's color while working, 45% opacity when disabled, 5 dp rounded quota bars with non-zero minimum visibility, and `10 dp` continuous card radii (`12 dp` inner padding).
- **Space tab WebView**: exchanges `panelVerifier` via `/app/v1/session`, restores the encrypted session cookie from Android Keystore (`EncryptedSharedPreferences`), and clears WebView cache on `versionCode` change while keeping session cookies intact.
