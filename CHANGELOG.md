# Changelog

## [Unreleased]

### Added

- The browser runs on the session's machine: on another machine of your Pi (macOS, Linux or Windows, over its own connection) it starts the Chrome installed there, driven over a pipe (CDP as CBOR), without a debugging port.
- Every tab reaches the pane as VP9 video (WebCodecs): at 1x while the page moves, sharp at the screen's density once it is still; it stops when no pane watches.
- Each session has its own browser profile and Chrome; each conversation's tabs come back after a restart or an update.
- A session's browser profiles and tabs are deleted for good when the session is archived (a restore starts fresh) or removed (Pi Roam's `WorkspaceChanges`; needs a Pi Roam that has it), also for sessions that went while the plugin was off.
- With several panes on one tab, the last one to resize or open sets the page's size; the others show it letterboxed.

- What you copy or cut in the page with Cmd or Ctrl+C and X goes to your own clipboard, as text. A page can't write there by itself, and Pi can't paste it.
- Pasting a PNG or JPEG gives the page that picture, for chat boxes and editors that accept one.

### Changed

- The JPEG/WebP screencast is gone: video is the only way a pane shows the page, also on This device.

- Everyone who may message a session (Participant and above) can use its browser, not only the owner of a session shared with nobody.
- The page streams faster: frames are sent as they are drawn, up to 30 a second, and neither a slow connection nor a busy page holds up the next one. Scrolling no longer waits for each step's round trip. Frames cross as raw bytes, smaller while the page moves and sharp once it is still.
- You and Pi use the browser at the same time: clicking, typing, scrolling or opening a tool no longer pauses Pi. **Pause Pi** replaces **Take over** for when you want it out.

### Fixed

- Keep unsent annotations, including screenshots and the current edit, across pane remounts and page reloads on the same device.
- A page that loaded just as its video started left the pane empty for five seconds.
- A tab no longer goes deaf to every key and click when its page asks for a passkey (as Amazon's sign-in does), a payment, a screen to share or an app: Chrome asks in a dialog that nobody sees here, and drops all input until it is answered. Such a request is now declined at once, so the page goes on with its password form.
- Where Chrome still lets no input into a tab, the pane and Pi's tools say so instead of answering as if it had worked, a paste no longer adds to the text it should replace, and **Reload** closes the dialog.
- Every character of your keyboard reaches the page: what Option gives on a Mac and AltGr elsewhere (`@`, `€`, `{`), accents typed with a dead key, input methods and the emoji picker. Option and AltGr characters were taken for shortcuts, and one Chromium didn't know, such as `«`, showed an error and swallowed what was typed after it.
- A Mac's shortcuts work in a browser that runs on Linux: Cmd+A, X and Z, Cmd or Option with the arrows and Backspace, each with Shift too.
- What several people and Pi type or press in a page at the same time takes turns, so a shortcut of one no longer swallows a letter of another. A page that hangs says so instead of keeping everyone waiting, and you can still reload it, leave it or pause Pi.
- What you type, click or paste goes to the tab you saw, also where you or Pi switched to another before it arrived.
- A paste goes in at once, and one undo removes it. It was typed key by key, which took seconds for a long text, could submit a form at a line break, and never told the page that something was pasted.
- A key or shortcut that Chromium doesn't know does nothing instead of showing an error. Pi's tools still get the error.
- On a touch screen a swipe scrolls the page and a pinch zooms, instead of both selecting text. A tap clicks; holding, then dragging presses the mouse button.

## [0.1.0]

### Added

- A Chromium pane that fits the available space, with fixed desktop, tablet, mobile and custom viewports.
- Conversation tabs, project profiles and project-wide human takeover.
- Element and region comments with screenshot attachments and DOM context.
- Agent browser tools, page JavaScript evaluation, diagnostics and working-folder file transfers.
