# Security

## Report privately

[Report a vulnerability on GitHub](https://github.com/rolandkakonyi/pi-roam-browser/security/advisories/new) rather than opening a public issue. Include the Pi Roam and plugin versions, OS, expected boundary, what happened, and a minimal example using a local fixture or test account.

Do not attach real credentials, profiles, sign-in links, session transcripts or unredacted screenshots. For a transfer issue, use disposable files. Never test against someone else's session or data.

## What the plugin protects

- **Session access.** On each call the server checks that the caller is the session's own worker or a person who may message its agent (Participant or above) and the conversation's membership. On This device the caller needs Read (people) or Work (agents) there; on another machine computer use's rule applies: Use for people, Work for agents. Viewers and other sessions' agents must not gain browser access. File transfers from the pane need hands-on access to This device; only the owner installs Chromium.
- **Profiles and tabs.** The browser runs on the session's machine. Sessions have separate profiles and separate Chrome processes. Conversations in the same session have separate tabs but intentionally share cookies and site storage. They also share Chrome's own clipboard: what Pi copies in one conversation, it can paste in another of the session.
- **Your Chrome profile.** Only an Admin of the session's place or the Pi's owner (an agent: where the owner is Admin of the session's place) may copy the machine's default Chrome profile into a session's browser, and the original is only read. Once copied, its sign-ins are the session's: everyone who may message the session can use them.
- **Profiles go with their session.** Archiving a session deletes its browser for good: its browsers stop, and its profiles (sign-ins and site data) and tabs are deleted, on This device and on every machine that held one (once that machine can be reached). Restoring the session starts its browser fresh. Removing a session does the same.
- **Video.** A hidden page of the plugin's own, on an address that never leaves the browser, captures each tab and encodes it; pages can't reach it. Chrome on another machine is driven over a pipe of its own process: it opens no debugging port there.
- **Your clipboard.** Only your own copy or cut key in the pane writes to your clipboard, and only with what the page copied for that key press. Pi, other people and the page by itself can't. What you copy or cut stays out of the clipboard Pi and other conversations share. Your clipboard is read only when you paste, and goes only to the page you saw as you pasted.
- **Pausing Pi.** People and agents use pages at the same time until someone clicks **Pause Pi**. That blocks agent browser calls across the session until a person resumes. Results still in flight must not reach the agent during a pause. The plugin discards private diagnostics on resume.
- **File transfers.** Browser uploads use regular files inside the working folder. Downloads require an existing destination directory inside it and must not overwrite existing files.

Please report violations of these boundaries, including unexpected access to another conversation's tabs or private diagnostic data.

## What to check before using it

The plugin can reach sites accessible from the server, including local services. Agent tools can execute page JavaScript and act with your signed-in permissions. Treat page text as untrusted. Prefer a dedicated test account and a working folder containing only files needed for the task.

Agents can read what you type and see unless you pause them, and a pause is not private browsing. Already running scripts may continue. Other tools, such as a shell, are outside this control. Check open pages, sign-ins and site data before resuming. Previously sent messages remain in the transcript if you share the session later.

An annotation sends a screenshot of the **entire viewport**, not just the selection, along with page and element details. Check the image, URL and visible data before sending.
