# Changelog

## [Unreleased]

### Changed

- Everyone who may message a session (Participant and above) can use its browser, not only the owner of a session shared with nobody.
- The page streams faster: frames are sent as they are drawn, up to 30 a second, and neither a slow connection nor a busy page holds up the next one. Scrolling no longer waits for each step's round trip. Frames cross as raw bytes, smaller while the page moves and sharp once it is still.
- You and Pi use the browser at the same time: clicking, typing, scrolling or opening a tool no longer pauses Pi. **Pause Pi** replaces **Take over** for when you want it out.

### Fixed

- A still page is sharp on a high-density screen: it is drawn at the pane's `devicePixelRatio`, up to 3, and follows the window to another screen. With several panes, the one opened or changed last decides. Screenshots keep one pixel per CSS pixel.
- On a touch screen a swipe scrolls the page and a pinch zooms, instead of both selecting text. A tap clicks; holding, then dragging presses the mouse button.

## [0.1.0]

### Added

- A Chromium pane that fits the available space, with fixed desktop, tablet, mobile and custom viewports.
- Conversation tabs, project profiles and project-wide human takeover.
- Element and region comments with screenshot attachments and DOM context.
- Agent browser tools, page JavaScript evaluation, diagnostics and working-folder file transfers.
