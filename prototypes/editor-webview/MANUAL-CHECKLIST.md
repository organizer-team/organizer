# Manual checklist (phone or emulator)

Setup: on the computer `P="npx -y pnpm@12.26.0 --dir prototypes/editor-webview"`, then `$P install`, `$P build`,
`$P server` (note the LAN URL), `$P start`; open the app in Expo Go (iOS and Android). In a desktop browser open
`editor/dist/index.html?doc=demo&token=editor:desk&server=ws://localhost:1234`. In the app set doc `demo` and the
server URL. Record device, OS version and Expo Go version: ______________________

1. **Loading offline.** Fully close the app, switch on airplane mode, open the app.
   Expected: the editor page appears (toolbar row above it shows status `connecting`/`disconnected`), no white
   screen, no error line about the asset; you can type locally.
   Result:

2. **Load time.** With network on, close and reopen the app; time from tap on the icon to the editor visible.
   Expected: under ~3 s on a mid-range phone. Write the number.
   Result:

3. **Co-editing with the desktop browser.** Type in the app, then in the browser.
   Expected: status `connected`; each side sees the other's text within a second; remote cursor with a name.
   Result:

4. **Toggles.** In the app type `/toggle`, pick "Toggle List", type a title; tap the arrow, tap "add block"
   (or Enter), type a child; tap the arrow to close and open again. Create a toggle in the browser too.
   Expected: the arrow reacts to one tap; the child hides/shows; the browser sees the toggle and child; the
   browser's toggle appears in the app.
   Result:

5. **Keyboard and cursor.** Tap in the middle of a word, type; tap the last line near the bottom of the screen.
   Expected: the keyboard opens on the first tap; the caret is where tapped; the line being edited stays visible
   above the keyboard (not hidden behind it); no zoom-in on focus; on iOS no "< > Done" bar.
   Result:

6. **Selection.** Long-press a word, drag the selection handles over two lines.
   Expected: native handles work; the selection is visible; no page jump.
   Result:

7. **Formatting toolbar.** With text selected, use BlockNote's floating toolbar: bold, italic, link.
   Expected: the toolbar appears near the selection, is not hidden by the keyboard or the native selection menu,
   buttons react to taps, formatting is applied and visible in the browser.
   Result:

8. **Slash menu.** On an empty line type `/` and scroll the menu; pick "Heading 2" by tap.
   Expected: the menu is visible above the keyboard, scrolls by touch, the pick works.
   Result:

9. **Side menu (block handle "+" and drag handle).** Tap a block; try the "+" and the drag handle.
   Expected: note whether they appear at all on touch (BlockNote shows them on hover). If not, write what is
   missing: this decides whether a custom mobile toolbar is needed.
   Result:

10. **Scrolling.** Add ~40 lines (paste or Enter); scroll with the keyboard closed and with it open.
    Expected: smooth scroll, no bounce that hides the caret, the native controls stay on top.
    Result:

11. **Read-only.** Tap the "Editor" button to switch to "Viewer (read-only)". Try to type. Edit in the browser.
    Expected: no keyboard / no change in the app; the browser's edits appear live in the app.
    Result:

12. **Dark theme.** Tap "Light" to switch to "Dark" (and back).
    Expected: editor background and text switch without reconnecting (status stays `connected`); menus and
    toolbar are readable in dark mode.
    Result:

13. **Reconnect after airplane mode.** With the doc open and `connected`, switch on airplane mode for ~20 s,
    type a line in the app and another in the browser, switch airplane mode off.
    Expected: status goes to `disconnected` (or `connecting`) and back to `connected` by itself; both lines are
    present on both sides afterwards.
    Result:
