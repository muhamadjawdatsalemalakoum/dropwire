# Changelog

All notable changes to Dropwire are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project aims to follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **A launch animation.** Dropwire opens with a short animation and a sound. Any key or click skips it, a
  request from a device nearby ends it at once, and it never plays at login or when you open Dropwire to
  send a file. Turn it off in Settings, under Appearance. With reduced motion it stays off.

### Security

- On Linux, one malformed message could cut Dropwire off from the desktop's message bus, which it uses for
  notifications. The library behind it is updated
  ([RUSTSEC-2026-0724](https://rustsec.org/advisories/RUSTSEC-2026-0724)).

## [2.1.0] - 2026-12-25

A calmer look, and newer libraries underneath. It works with every earlier version.

### Changed

- **No more boxes drawn around things.** Cards, devices, dialogs, lists and messages are filled shapes
  without a border, and the lines under the title bar and above the footer are gone. By day the
  background is a shade deeper, so white cards stand out from it. The website follows.
  ([#121](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/121))
- While you drag files over the window, the device you are about to drop them on turns amber.
- A long list fades out at the edge of the window. It used to be cut off.

### Fixed

- In a Windows contrast theme, a switch that is on shows its knob, and the main buttons have an edge.
- On Windows, starting Dropwire twice in quick succession could leave a second copy running.

## [2.0.0] - 2026-12-23

A new interface, and an engine that no longer gives up. A transfer now survives a lid that closes,
Wi-Fi that changes and a computer that falls asleep, and the window shows what it is doing the whole
time. Dropwire 2 sends to and receives from every 1.x version, so both sides do not have to update
together.

### Added

- **The wire shows the transfer as it happens.** Left to right is how much has arrived, up is how fast.
  Speed and time left stand next to it, a lost connection leaves a mark, and the finished picture
  stays with its average speed. Point at the line to read the speed at that spot.
  ([#81](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/81))
- **A dropped connection comes back by itself.** A receive tries again for up to 30 minutes and asks
  only for what is missing. Before, it stopped and waited for you.
  ([#69](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/69))
- **Pause and Resume**, also after closing the app.
  ([#70](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/70))
- **Send from anywhere.** Drop files anywhere in the window, paste files or a picture copied in another
  app, or use "Send to > Dropwire" in Explorer.
  ([#51](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/51))
- **Copy message.** The code with a short note and the download link, for someone who has never heard of
  Dropwire. ([#52](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/52))
- **Paste the whole message.** Receive finds the code in it, also when a chat wrapped or quoted it, and
  says when it was cut off. ([#58](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/58))
- **Tap a device to send to it**, or drop files on it. No code, no order to remember.
  ([#64](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/64))
- **See where files go and whether they fit** before anything downloads, and change the folder there.
  ([#59](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/59))
- **The computer stays awake** while something is moving, and the taskbar or dock shows how far it is.
  ([#77](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/77))
- **Quitting asks first** when it would stop a transfer or a code someone may still use.
  ([#78](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/78))
- Activity groups transfers by day, shows how much of an interrupted one arrived, filters by sent and
  received, and pauses or cancels in place.
  ([#71](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/71))

### Changed

- Dropwire has its own logo again: two computers and the live wire between them, in the new colours. It
  takes the place of the MA monogram in the app, the installers and the website.
- Every screen, dialog and the tray panel were redrawn. One transfer is the subject of the screen, and
  every screen fits the smallest window without scrolling.
- Text has at least 4.5:1 contrast in both themes, every action works from the keyboard, and reduced
  motion takes effect the moment it is switched on.
  ([#82](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/82))
- On macOS the window buttons are on the left, in the usual order.
  ([#83](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/83))
- A code is ready ten seconds sooner on a network without internet.
- The app is built for speed instead of size. Transfers have about an eighth more room on a fast network,
  for 5 MB more on disk. ([#90](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/90))
- iroh 1.1.0, checked in both directions against Dropwire 1.1.0.
  ([#90](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/90))

### Fixed

- A damaged data store, which a power cut can cause, made the app hang at every start. It is recognised
  now and a new one is started.
- When the app went away while saving, or a receive was stopped just as its first file was saved, the
  next attempt saved the whole folder as "Photos (1)".
  ([#111](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/111))
- A device key that could not be read for a moment was replaced, which made the device a stranger to the
  ones that knew it.
- Cancel did nothing for up to 15 seconds while the sender was still being looked for.
- A full disk is called a full disk, whichever disk it is.
- The list of a folder with tens of thousands of files failed to load on a slow connection.
- Received data kept its size in the app's own storage after many small files.
- Quitting in the middle of a save left a half-written file.
- A malformed message in the network lookup could crash the app. The library that reads those messages
  now refuses it. ([RUSTSEC-2026-0715](https://rustsec.org/advisories/RUSTSEC-2026-0715))

The rest of the list is in [#106](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/106).

### For contributors

- The interface tests run on every pull request, in the two engines the app ships in.
- [Architecture](ARCHITECTURE.md) and [design](docs/DESIGN.md) are rewritten for 2.0, and every part of
  the app has [an epic](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues?q=is%3Aissue+label%3Aepic)
  with its history and its plans.

## [1.1.0] - 2026-12-21

- **Dependencies.** Updated the locked versions of cookie, curve25519-dalek, rustix, serde_json, url and pin-project-lite following RustSec and registry checks.
- **Desktop redesign.** The MA header, Inter and blue and cream palette
  carry through setup, Send, Receive and the tray.
  Use the arrow keys to switch tabs or the half-circle to switch themes.
  Auto follows the system appearance.
- **About.** Check the installed version, see Muhamad J. Akoum’s portrait
  and profile, or open the source code from the header or Settings.
- **Large transfers.** Preview shows 100 files at a time and keeps selections
  across pages. The count and total update after each choice. History also
  loads rows in batches. Live progress updates existing rows and keeps keyboard
  focus. Tray progress events carry only the display fields they need.
- **History and recovery.** History saves use buffered writes. Startup indexes
  completed transfers once and checks interrupted receives without copying or
  sorting the entire history. Each damaged catalog gets its own backup.
  Completing a different subset of a folder no longer discards partial data
  needed by an interrupted receive.
- **Transfer controls.** A late startup reply cannot bring back a finished
  transfer. Cancelling during startup waits for the transfer ID. After delivery,
  Stop sharing ends access for the receiving device. A completed receive shows
  any names changed to avoid overwriting existing files.
- **Nearby.** Late discovery results are discarded after sharing stops.
  Incoming offers wait for open dialogs. Remembering a device is tied to its
  own successful transfer. A declined preview cannot attach that peer to a
  later receive.

## [1.0.0] - 2026-11-09

The first stable release. 1.0 follows 0.3.0-beta.6 and is the result of an
end-to-end audit of every path a file takes: sending, receiving, nearby
devices, the desktop shell and the release pipeline. The 0.3.0 betas all
showed "0.3.0" in Settings; this build shows 1.0.0. Installers are still not
code-signed, and there is no in-app updater yet: get new versions from the
Releases page.

### Added
- **Several files and folders under one code.** Pick several files, or drop
  several on the window or the tray panel, and they all go under one code.
  Dropping five photos used to send only the first. One code holds up to
  100,000 files; a bigger selection is refused up front, before anything is
  hashed, instead of producing a code nobody can open.
- **Take a nearby offer back.** Tap the device you are asking again to
  withdraw the offer; cancelling a send withdraws its offer too, and the
  other device's dialog closes.
- **Resume failed receives too.** Resume in Activity now works for a receive
  that failed, not only one that was interrupted.
- Progress while a large send is being prepared, and Cancel stops the
  preparation (including listing a very large folder) instead of waiting.
- Opening Dropwire again while it runs in the tray brings the running window
  forward. A clear message when Dropwire cannot start, instead of nothing.
- Every release ships `SHA256SUMS` and a signed build-provenance attestation,
  so a download can be checked against what this repository's workflow built.

### Changed
- Failures are explained in plain words, and a used code, a code cut off in a
  chat, an offline sender, a full disk and a folder that cannot be written to
  are told apart instead of all reading "That code does not look right".
- Activity names a receive after what it holds, and shows its real size and
  duration. A send shows one progress bar for the whole transfer.
- A sender sees "Sent" only after a finished download, never after a preview,
  and is told when the receiver previews, leaves mid-transfer, or declines.
- Received files no longer stay in the app's data folder after they are
  saved, so a receive no longer needs twice its size on disk.
- This device's address is now really published to the Mainline DHT (it was
  never published before), so a code still works after the sender's relay or
  network changes. Only the relay address is published, never an IP.
- "Start at login" now adds Dropwire to the system's startup list (it only
  saved a preference before), and a login start opens quietly in the tray.
- Closing the window quits Dropwire when "Keep running in the tray" is off.
- Activity and the tray no longer redraw on every progress tick: updates are
  batched, and the tray icon changes only when its state does. Less CPU while
  transferring, and no tray-icon flicker on Windows.
- Linux packages are built on Ubuntu 22.04, so the `.deb` and AppImage run on
  Ubuntu 22.04+, Debian 12 and their relatives, not only the newest releases.
- The README and the website no longer claim a QR can be scanned, that nothing
  touches the network during setup, or that no server is involved at all.

### Fixed
- **Saving never overwrites an existing file**: a taken name is saved as
  "name (1)", and one file that cannot be written no longer stops the rest.
- A folder that cannot be saved to is refused before anything downloads, and
  Linux without a Downloads folder no longer falls back to "./Dropwire".
- **Resume**: a receive stays resumable when the connection drops, a partial
  selection resumes instead of starting over, Resume keeps the files you
  picked in the preview, and a redone receive leaves one history entry.
- Declining a preview, including closing it with Esc or a click outside it,
  reaches the sender at once and frees the code for the next device. The same
  goes for a nearby offer, so the sender is not left waiting out a timer.
- Cancelling a send stops a download already in progress, and sending the
  same files twice no longer breaks the first send.
- A receive can be cancelled while it is still reading the file list, and a
  sender that connects and then stops answering no longer leaves a preview,
  a receive or a decline waiting forever.
- Links inside a sent folder are kept, and an empty folder is refused instead
  of producing a code with nothing in it.
- Transfer history survives a record it cannot read, and settings are saved
  atomically, keeping a damaged file aside instead of resetting.
- Nearby: the send you tapped is the one offered; a declined or unreachable
  offer no longer cancels the send; a send with a receiver is never offered to
  a second device; devices stay listed after sharing is turned off and on; a
  device that stops sharing leaves other screens; a device name too long to
  advertise is refused and the old one kept.
- The frameless title bar can be dragged, minimized, maximized and closed on
  every platform, and the first window fits the screen with its title bar on it.
- The tray panel opens on the display whose icon was clicked, inside its work
  area, takes a dropped file, closes from its icon, and shows recent transfers
  as of when it was opened rather than as of launch.
- Renaming the device and clearing history work on macOS, where the system
  webview silently ignored the dialogs they used.
- First run saves each choice on its own: a name the engine refuses keeps setup
  open to fix it instead of skipping the other choices and turning Nearby on.
- Quitting shuts the engine down cleanly, so other devices stop listing this
  one right away. A second copy on the same data folder fails fast instead of
  hanging invisibly.
- Uninstalling on Windows removes the "Start at login" entry.

### Security
- Received files carry the "downloaded from the internet" mark (Mark of the Web
  on Windows, quarantine on macOS), so SmartScreen, Gatekeeper and Office
  Protected View treat them like any other download.
- Received file names are cleaned on every platform: reserved Windows names,
  colons and trailing dots, and now also invisible and direction-override
  characters, so a file cannot pose as `invoice.pdf` while being saved as an
  `.exe`. The preview shows the names exactly as they will be saved.
- File lists that are too large, or whose sizes overflow, are refused before
  the preview, so a crafted code cannot exhaust memory or fake a total.
- A code serves only its live send, and only to the device it is bound to; an
  offer whose code points at another device is declined.
- Nearby offers are shown only from devices seen on the local network, at most
  a few at a time, and stalled control connections are dropped. Names sent by
  other devices are cleaned before they are shown, and a host on the network
  can no longer take over another device's name or address in the list.
- With Nearby off, the app no longer browses the local network either.
- A file edited after it was shared is no longer served under its old code,
  and an edited local copy is never saved as a received file.
- Both windows run under a content security policy, the tray panel gets only
  the permissions it uses, Reveal never launches a file, and only https links
  open in the browser.
- "Send text" snippets are kept in the data folder and deleted once unused.
- The Windows installer adds its firewall rule without writing an elevated
  script to the temp folder.
- Release builds publish with least-privilege tokens, refuse to rebuild a
  release that is already public, and refuse a tag that does not match the
  app's version. CI now checks dependencies against the RustSec advisory
  database, and private vulnerability reporting is open.
- Dependencies: every RustSec advisory in the dependency tree is resolved.
  iroh 1.0.2, iroh-blobs 0.103.1 (0.103.0 was yanked), rustls 0.23.46,
  hickory-resolver 0.26.3 (DNSSEC and retry-loop fixes), h2 0.4.20, tokio
  1.54.1, webpki-roots 1.0.11 (distrusted emSign roots removed), quick-xml
  0.42 via plist 1.10, anyhow 1.0.104, crossbeam-epoch 0.9.21, ctutils 0.4.8,
  tauri-plugin-dialog 2.7.3, and tauri-action 1.0 for the release build.

## [0.3.0-beta.6] - 2026-09-04

Two ways to get stuck, both found on real hardware.

### Fixed
- **macOS: closing the window made Dropwire unreachable.** Close means
  "keep running so nearby devices can still find you", so the window hides
  rather than quitting. But nothing answered the dock icon, so the app was
  alive with no way back into it: it read as frozen, and the only way out
  was Cmd+Q. Clicking the dock icon now brings the window back.
- **First run could not be escaped.** The setup screen covered the whole
  window, and the window is frameless, so its own title bar was the only way
  to move or close the app and setup had hidden it. Sheets and the detail
  drawer captured the bar the same way. Overlays now start below the title
  bar and stop inside the window border, so the chrome stays live and the
  frame keeps its rounded corners.
- The tray panel's only button sat at its text width in the corner: it
  carried a class the stylesheet never defined.
- The select-all checkbox in the receive preview used the browser's default
  accent instead of the app's.
- Landing page: reversed showcase rows put the screenshot in the narrow
  column, so alternating rows showed the app at two different sizes.

### Changed
- The README and the landing page show the 0.3.0 interface. The captures
  they used were still from 0.2.

## [0.3.0-beta.5] - 2026-08-26

The interface rebuild. Dropwire now behaves like a desktop application rather
than a web page in a window: one fixed frame, its own chrome, and a layout that
never asks you to scroll or resize to finish a task.

### Added
- **Frameless window.** Dropwire draws its own title bar, window controls and
  12px corner on all three platforms, so the app looks the same everywhere
  instead of inheriting three different system frames.
- **One canvas, three segments.** The icon rail and four separate views are
  replaced by a `Send · Receive · Activity` switch. Activity carries a live
  count. Settings is a labelled control (or `Ctrl+,`), not an icon to guess at.
- **Activity.** Everything in flight and everything earlier, in one place, with
  a detail view on any row: peer, pairing code, route, start time, per-file
  breakdown, and the verified file list. History can now be cleared.
- **First-run setup.** Two screens: what Dropwire is, then name this device and
  choose whether to be visible. Nothing touches the network until you finish.
- **Trusted devices.** A device is remembered after a transfer with it
  completes. Optionally let trusted devices skip the consent dialog — they
  still confirm on their side, and you still see the file list before anything
  is written.
- **Tray.** A tray icon that reports state at a glance (idle, transferring,
  complete, needs attention) and a small panel to see what is running, drop
  something new, or paste a code. Closing the window keeps Dropwire running so
  nearby devices can still reach you.
- **Send text.** Send a snippet or your clipboard as a transfer. It travels the
  same encrypted path as any other file.
- **Notifications.** Three events, and only three: a transfer finished, an
  offer arrived while you were away, and a failure that needs a decision.
  Progress never notifies.
- Nearby devices now show their platform next to the hostname, which is the
  fastest way to tell two similarly named machines apart.

### Changed
- The share code is a one-line field you copy, with the full value one click
  away. It used to render every character at display size and push the rest of
  the screen out of view.
- Send and Receive collapse their entry area once a transfer starts, so the
  transfer is the subject of the screen rather than competing with a form.
- Nearby devices sit inside the send surface instead of a separate panel that
  fell below the fold.
- The wire is the only progress indicator in the app. Completion is green
  rather than lime, so "done" can no longer be mistaken for "still running", a
  dropped connection breaks the wire in red, and resuming is blue.
- Settings gained the theme picker, the device name, trusted devices, and the
  tray and startup options.

### Fixed
- Content no longer scrolls out of the window or hides behind the credit line.
- The pairing code is never truncated. Shortening it would quietly weaken the
  check two people make by reading it aloud.

## [0.3.0-beta.4] - 2026-08-25

### Fixed
- The consent dialog no longer stacks on top of the receive preview, and
  accepting an offer that has already expired says so instead of failing
  silently.

## [0.3.0-beta.3] - 2026-08-25

An end-to-end audit of the nearby feature before it shipped, and the fixes it
turned up.

### Fixed
- **macOS launch crash.** The always-on discovery threads could abort the whole
  app. The release profile now unwinds instead of aborting, locks recover
  rather than cascade, and panics are written to `panic.log` in the app data
  dir. The macOS bundle is also signed now, so the system treats it
  consistently across updates.
- **"Nearby sharing off" now means invisible.** Incoming offers are refused at
  the consent layer, not merely hidden. Previously anyone who knew this
  device's id could still raise a dialog, including from outside the network.
- **Pairing code strengthened.** It is derived from a hash of the whole
  identity instead of a short prefix that could be guessed at, and the receiver
  computes it from the authenticated connection rather than trusting what the
  sender claims.
- **Accepting a nearby offer** goes through the same verified preview as a code
  transfer, so the file names and sizes you approve are the ones that arrive.
- Nearby devices no longer disappear from the list about thirty seconds after
  they are found while still present.
- A crafted or colliding network name can no longer remove a different device
  from the nearby list.
- Incoming offers survive a burst instead of silently stopping for the rest of
  the session, a second "Send here" cannot cancel a transfer another device
  just accepted, a new offer no longer replaces the dialog while you are
  reading it, and an offer that lapses says so.
- **Windows firewall rules** are applied during install. The per-user installer
  could not add them before, so they silently did nothing.
- CI runs the nearby consent and relay suites, which were gated behind a
  feature the workflow never enabled, and now includes a macOS job.

## [0.3.0-beta.1] - 2026-08-23

### Added
- **Nearby devices with two-sided consent** (issue #2): Dropwire instances on
  the same network discover each other automatically over mDNS/DNS-SD and are
  offered as one-tap transfer targets. Nothing moves until BOTH sides confirm —
  the sender picks a device ("Send here") and waits, the receiver gets a consent
  dialog showing file count, total size, and a pairing fingerprint to compare.
  Declining notifies the sender instantly; with Nearby sharing off, the device
  is invisible to others. Bluetooth discovery/bootstrap is planned as the next
  transport behind the same flow.
- Engine: `irohcore` nearby module — mDNS advertise/browse (`_dropwire._udp.`),
  consent handshake over the control channel (`Offer`/`OfferAccept`/
  `OfferDecline` frames on the offer's own connection), one-to-one binding at
  offer time, and self-decline when an offer goes unanswered.
- Shell: `my_fingerprint`, `nearby_start`, `nearby_stop`, `nearby_list`,
  `nearby_offer`, `nearby_respond` commands + incoming-offer event pump.
- UI: "Nearby devices" panel (radar animation, device rows with pairing
  codes, share toggle) and the incoming-offer modal with a verify-your-pairing-
  code step between offer and accept.
- "See it in action" showcase with real Windows + macOS product screenshots,
  and a tap-to-zoom lightbox.
- Equal billing for Linux across the site (showcase, platform line, and
  AppImage / `.deb` / `.rpm` download notes).
- Production-ready SEO/GEO for the landing page: canonical + Open Graph/Twitter
  cards, JSON-LD (SoftwareApplication, FAQPage, Organization, WebSite),
  `robots.txt`, `sitemap.xml`, custom `404.html`, `llms.txt`, web manifest.
- `/guides/` section with four cornerstone articles (send large files free,
  free WeTransfer alternatives, share files Mac/Windows/Linux, what is P2P
  file transfer) plus an index.
- Issue templates and this changelog.

### Changed
- The project is now public and the landing page is live on GitHub Pages.
- Removed internal-only planning docs and the unused `dropwire.app` domain
  references; the site is GitHub-hosted.

## [0.2.3] - 2026-06-17

### Fixed
- macOS DMG: taller installer window so the background artwork isn't clipped.

## [0.2.2] - 2026-06-17

### Added
- Author and open-source credit (GitHub + LinkedIn) across the app and site.

### Fixed
- macOS DMG: tag the installer background at 72 DPI so it fills the window.

## [0.2.1] - 2026-06-17

### Added
- Branded, per-user Windows installer (NSIS) with custom header/sidebar art.
- 1200×630 `og.png` social card for link previews.

### Removed
- The WiX MSI installer (NSIS is now the Windows bundle).

## [0.2.0] - 2026-06-17

### Added
- **Preview before accept** — the receiver sees file names, sizes, and count
  and approves before any bytes download.
- **Selective download** — receive only the files you choose from a folder.
- **One-to-one** — a ticket is bound to the first device that connects; others
  are refused.
- **Two-way control channel** — live presence, instant decline, and a free
  side channel between the two devices.
- **Multiple transfers at once**, each with its own per-card live progress and
  a direct-vs-relayed badge.
- **Resend** a past send from history.
- Honest "sender offline / link expired" state.
- Relay-path transfer + resume proven on a single machine (test).
- Finalized logo system, regenerated icons, and a feature-complete landing page.

### Changed
- Seamless UI/UX pass: accessibility, contrast, finished states, and copy.

## [0.1.0] - 2026-06-16

### Added
- `irohcore` transfer engine on iroh 1.0 + iroh-blobs 0.103.
- Tauri v2 desktop app shell (commands, window, icons).
- Wire-themed desktop frontend.
- Optional self-hosted relay and DNS configs.
- Static landing page.
- CI (engine tests on Linux + Windows) and a cross-platform release workflow
  (Windows, macOS, Linux) that publishes downloads automatically.

[Unreleased]: https://github.com/muhamadjawdatsalemalakoum/dropwire/compare/v2.1.0...HEAD
[2.1.0]: https://github.com/muhamadjawdatsalemalakoum/dropwire/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/muhamadjawdatsalemalakoum/dropwire/compare/v1.1.0...v2.0.0
[1.1.0]: https://github.com/muhamadjawdatsalemalakoum/dropwire/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/muhamadjawdatsalemalakoum/dropwire/compare/v0.3.0-beta.6...v1.0.0
[0.3.0-beta.6]: https://github.com/muhamadjawdatsalemalakoum/dropwire/compare/v0.3.0-beta.5...v0.3.0-beta.6
[0.3.0-beta.5]: https://github.com/muhamadjawdatsalemalakoum/dropwire/compare/v0.3.0-beta.4...v0.3.0-beta.5
[0.3.0-beta.4]: https://github.com/muhamadjawdatsalemalakoum/dropwire/compare/v0.3.0-beta.3...v0.3.0-beta.4
[0.3.0-beta.3]: https://github.com/muhamadjawdatsalemalakoum/dropwire/compare/v0.3.0-beta.1...v0.3.0-beta.3
[0.3.0-beta.1]: https://github.com/muhamadjawdatsalemalakoum/dropwire/compare/v0.2.3...v0.3.0-beta.1
[0.2.3]: https://github.com/muhamadjawdatsalemalakoum/dropwire/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/muhamadjawdatsalemalakoum/dropwire/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/muhamadjawdatsalemalakoum/dropwire/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/muhamadjawdatsalemalakoum/dropwire/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/muhamadjawdatsalemalakoum/dropwire/releases/tag/v0.1.0
