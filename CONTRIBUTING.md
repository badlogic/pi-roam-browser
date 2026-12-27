# Contributing to Pi Roam Browser

Use [Issues](https://github.com/rolandkakonyi/pi-roam-browser/issues) for bugs and proposals. For a security concern, [report privately](SECURITY.md). Discuss broad changes to profile sharing, agent permissions or pausing before implementing them.

## Run locally

Use Node.js 26.15.1 or later and npm. Clone your fork and run these commands from its root:

```sh
npm ci --ignore-scripts
npm exec -- playwright install chromium --no-shell
npm run check
npm test
npm run test:page
npm run test:e2e
```

On Linux, use `npm exec -- playwright install --with-deps chromium --no-shell` if system libraries are missing. If Chromium reports **No usable sandbox**, check [Chromium's guidance on user namespaces](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md). Keep sandboxing enabled.

The tests use disposable profiles, loopback sites and a scripted model. They do not need a personal browser session or model credentials. The end-to-end suite launches Pi Roam, a browser for its UI and a second browser for the streamed page.

## Where to make changes

- `pane.tsx`, `screen.tsx` and `use-browser.ts`: controls, pointer coordinates and frame polling.
- `keys.ts`: which key presses are text, which are shortcuts and which the browser handles.
- `copied.ts`, `pasted.ts` and `clipboard.ts`: between the page and the person's own clipboard.
- `access.ts` and `server.ts`: caller authorization and the server-side entry point.
- `engine.ts` and `browser-page.ts`: profile lifetime, tab isolation, pausing and Playwright actions.
- `blocked.ts`: Chrome's own dialogs, which nobody sees here: what keeps pages from asking, and what notices a tab that takes no input.
- `tab-line.ts`: a pane's input for each tab, in order. `turns.ts`: one input at a time into a page, whoever sends it.
- `protocol.ts`, `contract.ts` and `worker.ts`: command schemas and agent tools.

Keep pull requests focused. Describe the behavior someone can reproduce, cover it with a regression test when practical, and include the checks you ran. Use synthetic data for screenshots and remove local paths, private URLs and sign-in information. Changes to user-facing behavior belong in the README and the unreleased section of the changelog.
