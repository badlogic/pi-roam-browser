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

Open a session, then choose **+ → Browser**. The browser runs on the session's machine:

- **This device:** Playwright's matching Chromium on the Pi Roam server. Select **Install Chromium** if prompted.
- **Another machine of your Pi** (a Radius machine or an SSH host; macOS, Linux or Windows): the Chrome or Chromium installed there, started over the machine's own connection, as the computer use plugin starts its driver. Nothing else is installed there. `localhost` in the browser is then that machine's.

Each session has its own browser: its own profile (a fresh one, not your personal Chrome profile) and its own Chrome, with each conversation's tabs inside it.

- **Requirements:** Pi Roam 1.10 or later in the 1.x series, network access for installation, and a host that supports sandboxed Chromium. For Linux setup, see [Contributing](CONTRIBUTING.md#run-locally).
- **Updates:** `@main` follows the branch when you update the plugin. To stay on one version, replace `@main` with a commit. Install only sources you trust: plugin code runs on the server.

## Try it

> Open http://localhost:3000, try signing up with a test account, and check the console for errors.

Pi's browser tools open the pane without moving focus out of chat. You can also enter an HTTP(S) URL yourself. `localhost` means the machine running Pi Roam.

- **Use it together.** You and Pi work on the same page at the same time: click, type and scroll whenever you like. To keep Pi out, for example while you type a password, click **Pause Pi**: its browser tools stop across the session until you click **Resume**, also when you close the pane.
- **Copy and paste.** Your copy, cut and paste keys work between the page and your own clipboard, and a Mac's shortcuts, such as Cmd+A or Option+Backspace, do what they do on a Mac.
- **Use it on a phone.** Tap to click, swipe to scroll, pinch to zoom. Hold, then drag to select text or move something. Zooming only magnifies your view.
- **Give feedback.** Select **Annotate**, click an element or drag over a region, and save a comment. Edit or remove numbered comments before **Send to Pi**. Return to the same conversation on this device to continue a draft after switching panes or refreshing.
- **Inspect the page.** Open **Developer tools** for console messages, errors, network summaries or element inspection. Refresh to see new entries. Network summaries include URLs, not response bodies.
- **Transfer files.** Enter a Playwright selector and a project-relative path. Upload a regular file or save a download to a new file in an existing directory inside the working folder.

![In Pi Roam, a reviewer pins a comment to the Explore button, sends it to Pi, and sees the button change to View route.](docs/demo.gif)

*The demo uses a local example page and a scripted agent.*

### Test a responsive layout

Drag the divider to change the page's actual viewport. Click the dimensions for mobile, tablet, desktop, custom sizes or rotation. A fixed viewport scales to fit the pane. Choose **Fit pane** to return to automatic sizing. Resizing pauses while you annotate.

<img src="docs/browser.png" width="800" alt="The Mobile preset shows a 390 by 844 CSS pixel viewport beside the agent's layout review.">

## Limitations

- **The session's machine, as its user.** The browser runs where the session works: on This device as the server's user and on its network, on another machine as the account Pi's connection there runs as. Not in Gondolin sandboxes yet. On Windows it runs headless, started through PowerShell.
- **File transfers on This device only.** On another machine, upload and download aren't offered yet.
- **Another machine needs Chrome.** It uses the installed Google Chrome or Chromium; the pane says so if there is none. On a Mac it runs headless; with `PI_ROAM_BROWSER_HEADED=1` in the Pi Roam server's environment it runs with windows instead, hidden (a second Chrome icon shows in the Dock while it runs), which draws more frames a second.
- **No passkeys, payment sheets, screen sharing or links into apps.** Chrome asks for these in dialogs of its own, which the pane can't show, so pages are told no. Sign in with a password instead. After a site's own user name and password prompt (HTTP authentication), a tab may take no input: the pane says so, and **Reload** or another site helps.
- **Chromium is not part of the install.** The owner clicks **Install Chromium** once, and again when an update brings a newer Playwright. Agents can't install it.
- **Linux may need system libraries.** If Chromium reports `error while loading shared libraries`, run this once on the server, in the plugin's folder: `sudo npx playwright install-deps chromium`.
- **It reaches what the server reaches,** `localhost` and the local network included. There is no list of allowed sites. That adds little where Pi has a shell on the server anyway. In a session where you switched the shell off, switch **Browser tools** off too, and share it only with people who may use the browser: the switches stop agents, not the pane.
- **One page, one size.** Everyone watching a conversation's tab sees the same page. With **Fit pane**, it takes the size of the pane opened or resized last.
- **One keyboard focus for everyone.** You, Pi and anyone else in a tab type into the same field. If Pi fills in another field between your click and your paste, your text lands there. Click **Pause Pi** first where that matters.
- **No phone keyboard on the page.** The page is a picture, so tapping one of its text fields doesn't open the keyboard. The address bar works. Ask Pi to fill in the field, or use a hardware keyboard.
- **Copying takes the keyboard, and copies text only.** What you copy or cut with Cmd or Ctrl+C and X goes to your own clipboard, without pictures or formatting. A page's own **Copy** button doesn't reach it. Your browser may refuse, for example where Pi Roam isn't on HTTPS; the pane then says so.
- **Pasting takes text or one picture.** Up to 300,000 characters, or a PNG or JPEG for pages that accept pasted pictures; one over 1 MB goes in as a JPEG. The page gets a normal paste event, but one made by a script (`isTrusted` is false). A long text goes in line by line, which takes seconds, on the few sites whose security policy lets no script insert HTML (`trusted-types 'none'`, or a list of names).
- **On a Mac, Ctrl+A selects everything** in a field where Chromium runs on Linux or Windows, instead of going to the start of the line. The other Ctrl keys for moving in a text don't work there either.
- **Video, no sound.** The page reaches the pane as VP9 video (WebCodecs), at most 30 frames a second: at 1x while it moves, at your screen's density once it is still. Your browser needs a WebCodecs VP9 decoder (current Chrome, Edge, Firefox and Safari have one); the pane says so where it hasn't. The video stops a moment after the last pane closes.
- **Tabs come back.** Plugin updates, restarts and 30 minutes without interaction close Chrome; each conversation's tabs (address, order, the active one) open again at the next use. Sign-ins and site data stay.

## Before you sign in

**Everyone who may message the session can use its browser,** with the session's sign-ins: where Pi has a shell on the server, they could ask it to do the same. Viewers can't. Moving files from the pane needs hands-on access to This device, and only the owner installs Chromium.

**Use test accounts.** Conversations have separate tabs but share their session's sign-ins and site storage: whatever you sign in to in one conversation, Pi and everyone who may message the session can use in every conversation of it. Each session has its own profile, in `rolandkakonyi.browser/` under Pi's data directory on This device, or in `~/.pi-roam-browser/` on another machine. **Archiving a session deletes its browser for good:** its profiles (here and on other machines) and its tabs are deleted, sign-ins and site data with them. Restoring the session doesn't bring them back: its browser starts fresh. Removing a session deletes them the same way. A session that went while the plugin was off loses them at the plugin's next start; a profile on a machine that can't be reached then goes once it can.

**Drafts stay on this device.** Pi Roam keeps your comments, edits, optional message, page details and full screenshots in browser storage for your user and conversation. They aren't synced between windows or devices. Cancel removes a new selection or reverts an edit. Delete a comment to remove its screenshot. A successful send clears the draft; a failed send keeps it. If storage is unavailable or full, keep this page open. Clearing site data can lose drafts; the browser may evict screenshots before text.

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
