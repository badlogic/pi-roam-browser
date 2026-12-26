# Pi Roam Browser

Open a real Chromium tab beside your Pi Roam conversation. Ask Pi to try a workflow, use the page yourself at the same time, then point to the exact element you want changed.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/together-still.png">
  <img src="docs/together.webp" alt="Pi fills in a lunch order in the browser pane while a person copies a note from the chat, pastes it into the same form and ticks two boxes. Pi reads the note, sets two lunches without meat, and the person places the order.">
</picture>

*The plugin is real; the page is a local example and the agent's answers are scripted.*

This is a fork of [Roland Kakonyi's plugin](https://github.com/rolandkakonyi/pi-roam-browser). It adds touch, use by you and Pi at the same time, shared sessions and a faster stream. It keeps the plugin's name, so install one or the other.

## Install

In **Plugins → Add plugin**, paste the following source, review it and install:

```text
git:github.com/badlogic/pi-roam-browser@main
```

Open a session with a working folder on **This device**, then choose **+ → Browser**. Select **Install Chromium** if prompted. The plugin downloads Playwright's matching Chromium build on the Pi Roam server. It doesn't use your personal Chrome profile.

- **Requirements:** Pi Roam 1.10 or later in the 1.x series, network access for installation, and a host that supports sandboxed Chromium. For Linux setup, see [Contributing](CONTRIBUTING.md#run-locally).
- **Updates:** `@main` follows the branch when you update the plugin. To stay on one version, replace `@main` with a commit. Install only sources you trust: plugin code runs on the server.

## Try it

> Open http://localhost:3000, try signing up with a test account, and check the console for errors.

Pi's browser tools open the pane without moving focus out of chat. You can also enter an HTTP(S) URL yourself. `localhost` means the machine running Pi Roam.

- **Use it together.** You and Pi work on the same page at the same time: click, type and scroll whenever you like. To keep Pi out, for example while you type a password, click **Pause Pi**: its browser tools stop across the project until you click **Resume**, also when you close the pane.
- **Copy and paste.** Your copy, cut and paste keys work between the page and your own clipboard, and a Mac's shortcuts, such as Cmd+A or Option+Backspace, do what they do on a Mac.
- **Use it on a phone.** Tap to click, swipe to scroll, pinch to zoom. Hold, then drag to select text or move something. Zooming only magnifies your view.
- **Give feedback.** Select **Annotate**, click an element or drag over a region, and save a comment. Edit or remove numbered comments before **Send to Pi**. Send drafts before closing the pane or switching conversations.
- **Inspect the page.** Open **Developer tools** for console messages, errors, network summaries or element inspection. Refresh to see new entries. Network summaries include URLs, not response bodies.
- **Transfer files.** Enter a Playwright selector and a project-relative path. Upload a regular file or save a download to a new file in an existing directory inside the working folder.

![In Pi Roam, a reviewer pins a comment to the Explore button, sends it to Pi, and sees the button change to View route.](docs/demo.gif)

*The demo uses a local example page and a scripted agent.*

### Test a responsive layout

Drag the divider to change the page's actual viewport. Click the dimensions for mobile, tablet, desktop, custom sizes or rotation. A fixed viewport scales to fit the pane. Choose **Fit pane** to return to automatic sizing. Resizing pauses while you annotate.

<img src="docs/browser.png" width="800" alt="The Mobile preset shows a 390 by 844 CSS pixel viewport beside the agent's layout review.">

## Limitations

- **Sessions on This device only.** Chromium runs on the Pi Roam server, as the server's user and on its network. A session that works in a sandbox or on another machine can't use it: the browser would give its agents a way out to the server and its local services, and file transfers would open the folder's path on the wrong machine.
- **Chromium is not part of the install.** The owner clicks **Install Chromium** once, and again when an update brings a newer Playwright. Agents can't install it.
- **Linux may need system libraries.** If Chromium reports `error while loading shared libraries`, run this once on the server, in the plugin's folder: `sudo npx playwright install-deps chromium`.
- **It reaches what the server reaches,** `localhost` and the local network included. There is no list of allowed sites. That adds little where Pi has a shell on the server anyway. In a session where you switched the shell off, switch **Browser tools** off too, and share it only with people who may use the browser: the switches stop agents, not the pane.
- **One page, one size.** Everyone watching a conversation's tab sees the same page. With **Fit pane**, it takes the size of the pane opened or resized last.
- **One keyboard focus for everyone.** You, Pi and anyone else in a tab type into the same field. If Pi fills in another field between your click and your paste, your text lands there. Click **Pause Pi** first where that matters.
- **No phone keyboard on the page.** The page is a picture, so tapping one of its text fields doesn't open the keyboard. The address bar works. Ask Pi to fill in the field, or use a hardware keyboard.
- **Copying takes the keyboard, and copies text only.** What you copy or cut with Cmd or Ctrl+C and X goes to your own clipboard, without pictures or formatting. A page's own **Copy** button doesn't reach it. Your browser may refuse, for example where Pi Roam isn't on HTTPS; the pane then says so.
- **Pasting takes text or one picture.** Up to 300,000 characters, or a PNG or JPEG for pages that accept pasted pictures; one over 1 MB goes in as a JPEG. The page gets a normal paste event, but one made by a script (`isTrusted` is false). A long text goes in line by line, which takes seconds, on the few sites whose security policy lets no script insert HTML (`trusted-types 'none'`, or a list of names).
- **On a Mac, Ctrl+A selects everything** in a field where Chromium runs on Linux or Windows, instead of going to the start of the line. The other Ctrl keys for moving in a text don't work there either.
- **Pictures only.** No sound, at most 30 frames a second, and text is slightly soft while the page moves.
- **Restarts close tabs.** So do plugin updates and 30 minutes without interaction. Sign-ins and site data stay.

## Before you sign in

**Everyone who may message the session can use its browser,** with the project's sign-ins: where Pi has a shell on the server, they could ask it to do the same. Viewers can't. Moving files from the pane needs hands-on access to This device, and only the owner installs Chromium.

**Use test accounts.** Conversations have separate tabs but share a project's sign-ins and site storage. The conversation picker switches between the main agent and its subagents. A session without a project has its own profile. After 30 minutes without interaction Chromium closes, discarding tabs but keeping site data in `rolandkakonyi.browser/` under Pi's data directory.

**Check the whole screen before sending.** Each comment includes a full viewport JPEG, the URL, coordinates and available DOM and style details. Previously sent messages can be seen if you share the session later.

Unless you pause Pi, it can read everything you do in the page. **Pause Pi** stops browser tools, not scripts already running or other tools such as the shell. Read the [security boundaries and private reporting instructions](SECURITY.md) before using authenticated sites.

## Agent tools

Pi Roam exposes `rolandkakonyi__browser__tools` through code mode. Use **Browser tools** in Settings to switch individual tools off. `evaluate` executes arbitrary JavaScript expressions, including promises, in the active page. It can read or change authenticated site data. Disabling it does not prevent other interactions with signed-in sites.

```js
await tools.rolandkakonyi__browser__tools__navigate({ url: 'http://localhost:3000' });
text(await tools.rolandkakonyi__browser__tools__read({}));
text(await tools.rolandkakonyi__browser__tools__diagnostics({ panel: 'errors' }));
image(await tools.rolandkakonyi__browser__tools__screenshot({}));
```

## Contribute

See [Contributing](CONTRIBUTING.md) for setup and tests. [Report a bug or suggest a feature](https://github.com/rolandkakonyi/pi-roam-browser/issues/new/choose). Report security concerns [privately](https://github.com/rolandkakonyi/pi-roam-browser/security/advisories/new).

## License

<img src="docs/icon.svg" width="32" align="left" alt="">

[MIT](LICENSE). Pi Roam Browser is an independent plugin for Pi Roam.
