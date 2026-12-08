# editor-webview prototype (Prototype B)

One block editor (BlockNote + Yjs + Hocuspocus provider) built as a single static HTML file. The website opens it
directly; the Expo app ships the same file as a local asset and shows it in `react-native-webview`. A small typed
bridge protocol connects the native screen and the page. Everything else in the app stays native.

```
shared/   fragment name constant + bridge protocol types and runtime validators (TS source, no build)
editor/   Vite + React + TS, builds editor/dist/index.html (one file, JS and CSS inlined); Playwright tests
server/   in-memory Hocuspocus server with fake-token auth (editor:<name> / viewer:<name>)
mobile/   Expo app: one screen, native controls on top, the bundled editor in a WebView
```

`prototypes/editor-webview` is its own pnpm workspace root (`pnpm-workspace.yaml` lists the four packages, `allowBuilds`
for esbuild); it does not join any parent workspace.

## Run

From the repository root (pnpm is not installed globally):

```sh
P="npx -y pnpm@12.26.0 --dir prototypes/editor-webview"
$P install
$P build        # editor/dist/index.html, then copies it to mobile/assets/editor.html (prepare-bundle)
$P test         # runs build first, then Playwright against the BUILT file; starts its own static server and Hocuspocus
                # Linux: WebKit needs its host libraries, install once with `sudo npx playwright install-deps webkit`
$P typecheck    # all four packages
$P size         # raw and gzip size of the bundle
$P server       # Hocuspocus on ws://0.0.0.0:1234 (HOST, PORT env vars); prints the LAN URLs
$P start        # expo start (Metro); needs a built bundle
$P export       # prepare-bundle + expo export --platform android --platform ios -> mobile/dist (run with CI=1)
```

The editor also runs standalone in a desktop browser: open `editor/dist/index.html` (from disk or any static server)
with `?doc=demo&token=editor:alice&server=ws://localhost:1234` (optional `theme=dark`, `readOnly=1`, `user=<name>`).
Without `doc` it waits for an `init` message, as in the app.

### Phone or emulator

1. `$P server`. It binds to `0.0.0.0` so phones on the same Wi-Fi can connect; note the printed LAN URL
   (open the port in the firewall if needed).
2. `$P build`, then `$P start` and open the app:
   - Expo Go is enough. `react-native-webview`, `expo-asset` and `expo-file-system` are all marked
     "Included in Expo Go" on docs.expo.dev (checked 2026-12-08), and their versions here are the ones in
     `expo/bundledNativeModules.json` of SDK 58. No custom native code is needed, so no dev build.
   - iOS simulator: press `i` (needs Xcode, macOS). Android emulator: press `a` (needs Android SDK). Neither was
     available here; only the JS export was verified.
   - A development build (`npx expo run:ios|android` or EAS) becomes necessary only for things Expo Go cannot do,
     e.g. Android `usesCleartextTraffic` for plain `ws://` in a release build, or a custom app scheme.
3. In the app set the server URL: defaults are `ws://10.0.2.2:1234` (Android emulator) and `ws://localhost:1234`
   (iOS simulator); on a physical phone use the LAN URL, or start Metro with `EXPO_PUBLIC_COLLAB_URL=ws://<lan-ip>:1234`.
4. Open the same `doc` in a desktop browser (see above) to co-edit. Then follow `MANUAL-CHECKLIST.md`.

## Versions (exact, installed 2026-12-08)

| Package | Version |
|---|---|
| @blocknote/core, @blocknote/react, @blocknote/mantine | 0.57.1 |
| @mantine/core, @mantine/hooks | 9.9.0 |
| yjs | 13.6.33 |
| y-prosemirror (peer of @blocknote/core, not auto-installed) | 1.3.7 |
| y-protocols | 1.0.7 |
| @hocuspocus/server, @hocuspocus/provider | 4.10.0 |
| react, react-dom (editor) | 19.3.1 |
| vite / @vitejs/plugin-react / vite-plugin-singlefile | 8.4.2 / 6.3.1 / 2.3.4 |
| @playwright/test (browsers in ~/.cache/ms-playwright: Chromium build 1243; WebKit build 2359 = WebKit 26.6, installed 2026-12-08 with `npx playwright install webkit`, 294 MB) | 1.63.0 |
| Expo SDK (expo) | 58.1.1 |
| react-native / react (mobile, as in SDK 58) | 0.88.1 / 19.3.0 |
| react-native-webview | 14.0.1 |
| expo-asset / expo-file-system / expo-status-bar | 58.0.21 / 58.0.16 / 58.0.5 |
| react-native-safe-area-context | 5.11.1 |
| typescript (as in the Expo SDK 58 template) | 6.0.3 |
| tsx / @types/node / @types/react / @types/react-dom | 4.23.15 / 26.6.11 / 19.3.3 / 19.3.0 |
| pnpm / Node | 12.26.0 / v24.21.0 |

## Bridge protocol (`shared/src/protocol.ts`, version 1)

Every message is JSON `{ "v": 1, "type": ..., ... }`. Both sides validate what they receive
(`parseNativeToEditor`, `parseEditorToNative`); wrong version, bad JSON, unknown type or wrong field types are
rejected. The editor answers a rejected message with `error` / `invalid-message`.

| Direction | type | fields | meaning |
|---|---|---|---|
| native → editor | `init` | `token`, `docId`, `serverUrl` (ws/wss), `theme` (`light`/`dark`), `readOnly`, `userName?` | open the document; a new `init` replaces the session |
| native → editor | `setTheme` | `theme` | switch theme without reconnecting |
| native → editor | `setReadOnly` | `readOnly` | local editable flag (the server enforces viewers anyway) |
| editor → native | `ready` | | page loaded, receiver installed; native sends `init` now |
| editor → native | `height` | `height` (px) | content height, sent on every change (ResizeObserver) |
| editor → native | `focus` | `focused` | editor got / lost focus |
| editor → native | `connection` | `status`: `connecting` / `connected` / `disconnected` | provider status; deduplicated |
| editor → native | `error` | `code`: `invalid-message` / `auth-failed` / `not-initialized` / `internal`, `message` | |

Transport: the page posts with `window.ReactNativeWebView.postMessage(string)`. The app calls
`webView.injectJavaScript("window.__editorBridge.receive(<json string>)")`; the page also accepts the
`message` event (window and document) that `webView.postMessage` fires. In a plain browser (no
`ReactNativeWebView`) outgoing messages go to `window.__editorOutbox` and an `editor-bridge` DOM event, and
`window.__editorBridge.receive` is the entry point. The `message` event is accepted only when dispatched inside the
page (`source` null or the page's own window); messages posted by other windows are ignored ("bridge: messages
posted by another window (cross-origin iframe) are ignored"). The Yjs fragment name `"blocknote"` is the constant
`FRAGMENT` in `shared/src/fragment.ts`, used by the editor and the tests; "server document holds the text in
FRAGMENT" reads the server's Y.Doc through it.

## Answers

Test names below are in `editor/tests/*.spec.ts`. There are five projects: three on Chromium 1243
(`desktop-chromium`, `iphone-15-chromium` = iPhone 15 profile on Chromium, `pixel-7`) and two on WebKit 26.6
(`webkit-desktop` = Desktop Safari profile, `webkit-iphone` = iPhone 15 profile with `hasTouch` and `isMobile`).
WebKit is the engine of iOS WebViews (WKWebView); Playwright's WebKit is the Linux WPE port, not iOS itself, so
it covers the engine (JS, DOM, CSS, editing) but not UIKit (keyboard, selection handles, scrolling).
Every test runs in all five except: the `file://` offline test (desktop projects: `desktop-chromium`,
`webkit-desktop`), the CPU x4 metrics (mobile Chromium projects only: throttling uses the Chrome DevTools
Protocol), the cross-browser test (`desktop-chromium` only) and the three touch tests in `tests/touch.spec.ts`
(`webkit-iphone` and `iphone-15-chromium` only). Every spec imports `test` from `tests/fixtures.ts`, which adds the
project option `maxTouchPoints` (set to 5 on `webkit-iphone`, see Known issues).
"engine and device: engine, viewport, user agent and touch match the project config; BlockNote takes the matching
(touch or desktop) toolbar path" proves the engine and the device: `browserName` and the launched browser type
equal the project's configured engine; in the page, `innerWidth`, `devicePixelRatio` and the user agent equal the
configured viewport, scale factor and user agent; `(pointer: coarse)` equals `hasTouch`; `navigator.maxTouchPoints`
equals the configured value (else > 0 exactly on touch); `ontouchstart` on WebKit; `GestureEvent` only on WebKit
(device profiles spoof the user agent). Then it selects text with the on-screen keyboard simulated (viewport 300 px
shorter) and checks which toolbar BlockNote rendered: `.bn-mobile-formatting-toolbar` on touch projects, the
desktop floating `.bn-formatting-toolbar` elsewhere. That is the observable result of BlockNote's
`isTouchDevice()` (see "4. Mobile ergonomics").

#### Test results per project (2026-12-08)

Targeted runs (`npx playwright test --project=...`), 17 tests per project:

| Project | Engine | Passed | Failed | Fixme | Skipped |
|---|---|---|---|---|---|
| desktop-chromium | Chromium 1243 | 13 | 0 | 0 | 4: CPU x4 (not mobile), 3 touch tests (iPhone profiles only) |
| iphone-15-chromium | Chromium 1243 | 15 | 0 | 0 | 2: `file://` offline (mobile), cross-browser (runs once) |
| pixel-7 | Chromium 1243 | 12 | 0 | 0 | 5: `file://` offline (mobile), cross-browser (runs once), 3 touch tests (iPhone profiles only) |
| webkit-desktop | WebKit 26.6 | 12 | 0 | 0 | 5: CPU x4 (CDP, Chromium only), cross-browser (runs once), 3 touch tests (iPhone profiles only) |
| webkit-iphone | WebKit 26.6 | 14 | 0 | 0 | 3: `file://` offline (mobile), CPU x4 (CDP, Chromium only), cross-browser (runs once) |

Runs (2026-12-08, after `$P build`, no `LD_PRELOAD`): all specs on `webkit-iphone` (exit 0: 14 passed, 3 skipped)
and on `iphone-15-chromium` (exit 0: 15 passed, 2 skipped); `editor`, `cross-browser`, `metrics` and `touch` specs on
`desktop-chromium`, `pixel-7` and `webkit-desktop` (exit 0: 28 passed, 14 skipped); `bridge` spec on those three
(exit 0: 9 passed).

New tests with WebKit:
- "localStorage throws (opaque origin): in-memory fallback is used and toggles still open and close" (all
  projects): an init script makes `window.localStorage` and every `Storage.prototype` method throw a
  `SecurityError` and counts the attempts. Asserts: `data-storage="memory"` on `<html>`; at least one refused attempt;
  `window.localStorage` is now a data property holding a plain object (not a `Storage`), i.e. the one installed by
  `editor/src/storage.ts`; a toggle made through the slash menu opens and closes by tap/click; afterwards the
  in-memory store holds a `toggle-*` key and no further attempt reached the throwing store.
- "cross-browser: Chromium and WebKit co-edit one document in both directions, including a toggle"
  (`tests/cross-browser.spec.ts`, `desktop-chromium` only: the Chromium/WebKit pair is the same whichever project
  starts it, so one run is enough; desktop profiles keep touch out of this check): the project's Chromium page and
  a page in a separately launched WebKit (`webkit.launch()`, Desktop Safari profile) on the global Hocuspocus
  server. Chromium text → WebKit; WebKit toggle with child → Chromium, which opens it and edits the child → WebKit;
  Chromium top-level paragraph and toggle with child → WebKit, which opens it; WebKit text → Chromium; both
  `editor.document` JSON converge.

Touch tests (`tests/touch.spec.ts`, `webkit-iphone` and `iphone-15-chromium`; real touch events via
`locator.tap()`, never click):
- "touch: select text, BlockNote's mobile formatting toolbar appears, tap Bold makes it bold (DOM, editor, server)":
  tap focuses the paragraph; "brave" is selected through the DOM Selection API (what native selection handles change;
  Playwright cannot long-press); the keyboard is simulated (viewport 300 px shorter); `.bn-mobile-formatting-toolbar`
  appears; tap on Bold → `<strong>brave</strong>`, the button is selected, `editor.document` has
  `styles: { bold: true }` on exactly "brave", and the server's Y.Doc holds `<bold>brave</bold>`.
- "touch: side menu by tap: '+' adds a block below and opens the block menu; the drag handle opens its menu and
  Delete works": after a tap on a block the side menu is visible and inside the viewport; tap "+" → a new
  paragraph below and the slash menu; tap "Heading 2" → the block becomes a level-2 heading and takes typed text;
  tap the drag handle → the block menu; tap Delete → the first block is gone.
- "touch: a tap inside existing text focuses the editor and puts the caret at the tapped character": with the editor
  blurred, a tap at the screen position of character 6 focuses the editor, the selection is collapsed at offset 6,
  and a typed "X" lands there ("Hello Xbrave world").

WebKit-specific workarounds: none needed in the editor bundle. Touch-path fix (both iPhone profiles, not WebKit
specific): the side menu was off screen, see "Known issues and workarounds".

### 1. One static bundle, loaded offline in the WebView

**Verified automatically (browser) / needs manual check (devices).**

Device (Android, Expo Go, 2026-12-08): offline load is still **unverified**. Checklist item 1 is blocked in Expo
Go ("Failed to download remote update" in airplane mode, because Expo Go loads the app JS from the dev server).
Testing it needs a standalone build (EAS preview or `expo run:android`). See "Manual device results".

- `vite-plugin-singlefile` works: `editor/dist/index.html` is one file with all JS and CSS inlined, no other files.
  It runs from a static HTTP server (all tests) and from `file://` with every http(s) request aborted
  ("offline proxy: bundle opened from file:// makes no HTTP requests, only the websocket": zero non-file requests,
  only the `ws://` socket).
- `npx expo export --platform android --platform ios` works without native SDKs and puts the bundle in as an asset:
  `mobile/dist/metadata.json` lists `assets/f8f8c7d12a5f7868b3c86a109335018e` (ext `html`) for both platforms;
  that file is 4,813,066 bytes and its md5 equals that of `mobile/assets/editor.html` (Metro names assets by md5).
  The hash changes with each editor build.
- Loading method used in the app (`mobile/App.tsx`, `useEditorHtml`): `Asset.loadAsync(require("./assets/editor.html"))`
  (Metro `assetExts` gets `html`, `mobile/metro.config.js`) → `new File(asset.localUri).text()` (expo-file-system)
  → `<WebView source={{ html }} originWhitelist={["*"]} />`. Same code on iOS and Android, no file-access flags, no
  local web server, no network in a release build (the asset is embedded). Chosen because the official guide
  (react-native-webview `docs/Guide.md`, "Loading local HTML files") says loading a required `.html` file as
  `source={require(...)}`/`uri` "is currently not working" and recommends bundling everything into one file; a
  `source.html` needs `originWhitelist={["*"]}` (same guide, "Basic inline HTML").
- Alternatives and caveats (from the type docs in `react-native-webview/lib/WebViewTypes.d.ts`, not tried on devices):
  - `source={{ uri: asset.localUri }}` (`file://`): iOS needs `allowingReadAccessToURL` (else only that one file
    is readable; fine for a single file); Android needs `allowFileAccess` (and `allowFileAccessFromFileURLs` only if
    the page loaded other files). In Expo Go during development `localUri` may first be an http URL to Metro; after
    `downloadAsync` it is a cache `file://` path.
  - `source={{ html, baseUrl }}`: a `https://` base URL would make `ws://` mixed content (blocked); an `http://`
    base would give the page a real origin. Left unset here.
  - With an HTML string the page has an opaque origin, so `localStorage` can throw; BlockNote keeps the open state
    of toggles there. `editor/src/storage.ts` replaces it with an in-memory store when it throws (Android:
    toggles open/close in the app, checklist item 4 passed; iOS: needs manual check).
  - The string is ~4.8 MB and crosses the RN bridge once per open; time it on a device (manual).

### 2. Bridge

**Verified automatically (browser playing the native side); needs manual check in the real WebView.**

Device (Android, Expo Go, 2026-12-08): read-only, theme and connection status worked through the bridge in the
real WebView (checklist items 11–13 passed). iOS: needs manual check.

"bridge: ready -> init -> connected, height, focus, theme, invalid message errors, connection lost" mocks
`window.ReactNativeWebView.postMessage` before load, validates every captured message with `parseEditorToNative`,
and checks: first message is `ready`; four invalid inputs (bad JSON, `v: 2`, incomplete `init`, unknown type) each
give `error`/`invalid-message` and nothing else; `init` gives `connection: connected`; `height` grows after adding
blocks; `focus: true` after tapping the editor; `setTheme` switches BlockNote to dark; `setReadOnly` makes the
editor non-editable; stopping the Hocuspocus server gives `connection: disconnected`.
"bridge: a rejected token is reported as auth-failed" covers `error`/`auth-failed`. The app side
(`mobile/App.tsx`) uses the same types and validator and type-checks (`tsc`, exit 0).

Finding: `Server.destroy()` sends a document-level CLOSE message, but the socket may stay open; the provider's
`onStatus` would only change after `messageReconnectTimeout` (30 s). The editor therefore also maps the provider's
`onClose`/`onDisconnect` to `disconnected`. A real network loss (airplane mode) is on the manual checklist.

### 3. Co-editing

**Verified automatically (two browser contexts); app ↔ desktop needs manual check.**

Device (Android, Expo Go, 2026-12-08): pass, text syncs both ways within about 1 s, remote carets visible; the
name label next to the remote caret was not seen (checklist item 3). iOS: needs manual check.
"two contexts co-edit through Hocuspocus in both directions, including a toggle": two independent browser
contexts with separate providers; text A → B; B creates a toggle with a child through the slash menu → A sees it,
opens it by tap (mobile projects) and edits the child → B sees the edit; both `editor.document` JSON converge.
The open/closed state of a toggle is per client (not in the Y.Doc), as found in Prototype A.

### 4. Mobile ergonomics

**Android: verified on a real phone (Expo Go, 2026-12-08). iOS: needs manual check.** On Android, mobile editing
works without workarounds beyond those listed below: keyboard and caret, long-press selection with native handles,
BlockNote's formatting toolbar, slash menu, side menu ("+", drag handle, dragging a block) and scrolling all
passed (checklist items 5–10, see "Manual device results"). No custom mobile toolbar is needed for v1 on Android.

Before the device check: Verified automatically in mobile emulation (Chromium and WebKit, touch events): slash menu by
typing `/toggle`, toggle open/close by `locator.tap()`, "add block" button by tap, and focusing the editor by
tap (these tests press End after every tap; the caret position after a tap is asserted by the touch test below) ("toggle block: created via slash menu, opened and closed by tap/click"). Not verifiable here: the real on-screen
keyboard, native selection handles and long-press, scrolling with the keyboard open, iOS UIKit behaviour around
WebKit.
On both iPhone profiles (`webkit-iphone` with `maxTouchPoints` 5, `iphone-15-chromium`) BlockNote takes its touch
path, and the touch tests (see "Test results per project") cover: the mobile formatting toolbar and Bold by tap
on a selection (keyboard simulated by a shorter viewport), the side menu by tap ("+" and drag handle menu), and
the caret landing at the tapped character. BlockNote 0.57.1 touch path, from `@blocknote/core` `isTouchDevice()` =
`navigator.maxTouchPoints > 0 && matchMedia("(pointer: coarse)").matches` (cached) and its uses in
`@blocknote/react`: `FormattingToolbarController` renders `MobileFormattingToolbarController`
(`.bn-mobile-formatting-toolbar`, portalled to `<body>`) when `isTouchDevice()` and `useVirtualKeyboard()`
(visual viewport > 150 px shorter than the tallest seen) are both true, else the desktop floating toolbar; and
`preventFocusOnTap` calls `preventDefault()` on touch devices. The side menu appears after a tap (BlockNote shows
it for the block under the last pointer position).

Applied in code (effect checked on Android, 2026-12-08; iOS needs manual check):
- Page: viewport `width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover,
  interactive-widget=resizes-content`; safe-area padding with `env(safe-area-inset-*)`; `touch-action: manipulation`;
  no tap highlight; larger toggle arrow tap target and a 48 px left padding (room for the side menu) on
  `pointer: coarse`; on `visualViewport` resize (keyboard) the
  caret is scrolled into view.
- WebView: `keyboardDisplayRequiresUserAction={false}` (iOS: programmatic focus may show the keyboard),
  `hideKeyboardAccessoryView` (iOS), `automaticallyAdjustContentInsets={false}` and
  `contentInsetAdjustmentBehavior="never"` (page handles insets), `setSupportMultipleWindows={false}` (Android),
  reload on `onContentProcessDidTerminate` (iOS), `KeyboardAvoidingView` with `padding` on iOS; Android uses
  `softwareKeyboardLayoutMode: "resize"` (app.json).
- Not done: a custom mobile formatting toolbar above the keyboard. Not needed for v1 after the Android check
  (item 9); re-check on iOS.

### 5. Read-only (viewer)

**Verified automatically.** "viewer: cannot edit (UI and server), receives updates live": viewer token
`viewer:victor` → server sets `connectionConfig.readOnly = true`; `.bn-editor` has `contenteditable="false"`;
tapping and typing changes nothing; a forged programmatic insert in the viewer (with `isEditable` forced on) is
held locally but, after a later marker typed by the editor has reached the viewer, the editor still lacks it, and a
fresh third client loading the document lacks it too (server drops it); edits by the editor arrive live.

### 6. Size and load time

**Size and browser load: verified automatically. Device load: needs manual check in a standalone build.**

Device (Android, Expo Go, 2026-12-08): about 3 s from tap to editor, which includes loading the app JS from the
dev server, so it is not the load time of a release app; the document appeared instantly once connected.
Re-measure in a standalone build (checklist item 2).

- Bundle (`$P size`): `dist/index.html` raw 4,813,066 B (4.6 MiB), gzip -9 1,493,635 B (1.4 MiB).
  Breakdown of an earlier build: JS ~3.9 MB minified (largest source: `@blocknote/core` incl. all locales and emoji
  data, then react-dom, Mantine, Tiptap, Yjs, ProseMirror). The Inter font is not imported (it added ~0.47 MB as
  base64); BlockNote's font stack falls back to system fonts. gzip matters only for the website; the app reads it
  from disk.
- Cold load, Playwright `tests/metrics.spec.ts` ("metrics: cold load, CPU slowdown x1/x4"), fresh context each run,
  median of 3, from navigation to `.bn-editor` visible and to `connected` (local server, tests running in parallel
  on 3 workers, so numbers are upper-ish bounds):

  | Project | CPU | DOMContentLoaded | editor visible | connected |
  |---|---|---|---|---|
  | desktop-chromium | x1 | 458 ms | 621 ms | 646 ms |
  | iphone-15-chromium | x1 | 456 ms | 612 ms | 638 ms |
  | pixel-7 | x1 | 434 ms | 608 ms | 634 ms |
  | iphone-15-chromium | x4 | 1917 ms | 2448 ms | 2512 ms |
  | pixel-7 | x4 | 1820 ms | 2275 ms | 2335 ms |
  | webkit-desktop | x1 | 266 ms | 576 ms | 611 ms |
  | webkit-iphone | x1 | 224 ms | 488 ms | 511 ms |

  WebKit rows: 2026-12-08, run of the two WebKit projects only (3 workers). No x4 on WebKit: Playwright has no CPU
  throttling for WebKit (it is CDP, Chromium only).

  x4 is Chrome's CPU throttling, a rough proxy for a mid-range phone. On a device add the time to read the asset
  and pass the 4.8 MB string to the WebView (manual).

## Manual device results

From `MANUAL-CHECKLIST.md`. Android: a real phone in Expo Go on the same Wi-Fi as the computer, local Hocuspocus
server at the computer's LAN IP, the built editor open in a desktop browser; run by the owner on 2026-12-08
(device, OS and Expo Go versions: see the checklist setup line).

| # | Item | Android (Expo Go, 2026-12-08) | iOS |
|---|---|---|---|
| 1 | Loading offline | Blocked: Expo Go needs the dev server; needs a standalone build | not tested |
| 2 | Load time | Pass: ~3 s in Expo Go (includes loading app JS); re-measure standalone | not tested |
| 3 | Co-editing | Pass: ~1 s both ways, remote carets; name label not seen | not tested |
| 4 | Toggles | Pass | not tested |
| 5 | Keyboard and cursor | Pass | not tested |
| 6 | Selection | Pass | not tested |
| 7 | Formatting toolbar | Pass: bold, italic, link | not tested |
| 8 | Slash menu | Pass | not tested |
| 9 | Side menu | Pass: "+", drag handle, dragging; no custom mobile toolbar for v1 | not tested |
| 10 | Scrolling | Pass | not tested |
| 11 | Read-only | Pass | not tested |
| 12 | Dark theme | Pass | not tested |
| 13 | Reconnect after airplane mode | Pass: offline edits merged on both sides | not tested |

## Known issues and workarounds

- `react-native-webview` 14.0.1 types: `class WebView<P = undefined>` has props `WebViewProps & P`, which is `never`
  for `P = undefined`; every prop fails to type-check. Workaround in `App.tsx`: `<WebView<{}> ...>` and
  `useRef<WebView<{}>>`.
- `y-prosemirror` is a peer dependency of `@blocknote/core` 0.57.1 and pnpm did not install it: the build failed
  with "Missing export" until it was added to `editor/package.json`.
- `HocuspocusProvider.awareness` is typed `Awareness | null`, BlockNote expects `Awareness | undefined`: cast in
  `CollabEditor.tsx`.
- pnpm added `minimumReleaseAgeExclude: vite@8.4.2` to `pnpm-workspace.yaml` (vite 8.4.2 is newer than its minimum
  release age).
- Server shutdown → see answer 2 (`onClose` mapped to `disconnected`).
- WebKit host libraries: Playwright WebKit 2359 needs system libraries (e.g. `libavif16`) that a fresh Ubuntu
  24.04 lacks; `webkit.launch()` fails until `sudo npx playwright install-deps webkit` is run once (see Run).
- WebKit `navigator.maxTouchPoints`: Playwright's WebKit touch emulation (`hasTouch`) enables touch events and
  `(pointer: coarse)` but leaves `navigator.maxTouchPoints` at 0 (a real iPhone reports 5; Chromium's emulation
  reports 1). BlockNote 0.57.1 `isTouchDevice()` needs `maxTouchPoints > 0` and `(pointer: coarse)`, so without a
  fix `webkit-iphone` ran BlockNote's desktop path. Workaround in the tests, not the editor (the emulation is
  wrong, not the page): the project option `maxTouchPoints: 5` (`playwright.config.ts`), applied by
  `tests/fixtures.ts` to the `context` fixture and by `newProjectContext` (`tests/helpers.ts`) to every other
  context, as an init script that overrides the `Navigator.prototype.maxTouchPoints` getter before any page
  script runs. The engine test asserts the value and BlockNote's mobile toolbar.
- Side menu off screen on touch (fixed): `style.css` set `padding-inline: 16px` on `.bn-editor` for
  `pointer: coarse`, but BlockNote's side menu ("+" and drag handle, 48 px wide) sits left of the block, so it was
  at x = -32 and a finger could not reach it (Playwright: "element is outside of the viewport"). Now
  `padding-inline: 48px 16px` on coarse pointers. Found by the side menu touch test on both iPhone profiles.

## Open risks

- iOS is not tested on a device or simulator (WebKit is tested only as Playwright's Linux WPE build): iOS
  keyboard, selection handles, the formatting toolbar and side menu on touch, and scrolling are unverified.
  Android passed items 2–13 in Expo Go ("Manual device results").
- Offline load (item 1) and load time (item 2) on a device need a standalone build (EAS preview or
  `expo run:android`); Expo Go loads the app JS from the dev server.
- Remote caret name label: BlockNote shows it only briefly / on hover, so it was not seen on Android. Decide
  whether a persistent label is wanted.
- 4.8 MB bundle: parse time on low-end Android; the HTML string crossing the bridge. Options: drop unused BlockNote
  locales/emoji picker, or ship multi-file assets loaded through `file://` with `allowingReadAccessToURL` /
  `allowFileAccess` (more platform flags).
- Plain `ws://` from the WebView: iOS ATS allows local networking (`NSAllowsLocalNetworking` in app.json); Android
  release builds block cleartext unless configured (dev build). Production must use `wss://`.
- `localStorage` in the HTML-string WebView: if the in-memory fallback is used, toggle open state is lost on reload.
- Token handoff by `injectJavaScript`: the token sits in page memory; token refresh is not designed yet
  (the provider has a method to send a fresh token on the open socket).
- Toggle open state is per client and not stored in the document.
