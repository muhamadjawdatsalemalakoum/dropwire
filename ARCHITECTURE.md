# Architecture

How Dropwire 2.0 works, from the drop on the window to the file on the other computer. Where this
page and the code differ, the code is right, and that is a bug in this page.

- [The shape of it](#the-shape-of-it)
- [A transfer, step by step](#a-transfer-step-by-step)
- [The engine](#the-engine)
- [When something goes wrong](#when-something-goes-wrong)
- [Nearby devices](#nearby-devices)
- [The desktop shell](#the-desktop-shell)
- [The interface](#the-interface)
- [What is on disk](#what-is-on-disk)
- [Security model](#security-model)
- [Compatibility](#compatibility)
- [How it is tested](#how-it-is-tested)

## The shape of it

```mermaid
flowchart TB
  ui["<b>ui/</b><br/>window and tray panel<br/>plain HTML, CSS and JavaScript"]
  shell["<b>src-tauri/</b> · crate <code>dropwire</code><br/>window, tray, dialogs, clipboard, settings"]
  core["<b>core/</b> · crate <code>irohcore</code><br/>send, receive, resume, consent, saving"]
  iroh["iroh and iroh-blobs<br/>QUIC, hole punching, BLAKE3-verified streams"]
  peer(["the other computer"])
  ui -- "commands" --> shell
  shell -- "progress events" --> ui
  shell --> core
  core --> iroh
  iroh <-. "direct, or through an encrypted relay" .-> peer
```

Three rules hold it together:

1. **Only `core/` may use iroh.** `iroh-blobs` is not at 1.0 yet and changes often. Nothing above
   the engine names one of its types, so when it changes, one crate changes.
2. **The shell is thin.** It owns what needs an operating system: the window, the tray, file
   dialogs, the clipboard, keeping the computer awake. It decides nothing about a transfer.
3. **The interface has no build step.** What is in `ui/` is what ships and what the tests open.

There is no server in the picture because there isn't one. Devices find each other through the
public Mainline DHT, and when no direct path can be made they use n0's public relays, which forward
encrypted packets they cannot read.

## A transfer, step by step

```mermaid
sequenceDiagram
  autonumber
  participant S as Sender
  participant R as Receiver
  S->>S: Hash the files where they are (no copy)
  S-->>R: The code, by chat, QR or nearby offer
  R->>S: Connect to the device the code names
  S->>S: First device to ask takes the code
  R->>S: Ask for the names and sizes
  S-->>R: The list, checked against the code
  R->>R: Preview. Nothing downloads before "Receive"
  R->>S: Ask for the chosen files
  S-->>R: Content, verified block by block
  R->>R: Save under a hidden name, then rename
```

**The code** is a `BlobTicket`: the sender's public key, where it can be reached, and one BLAKE3
hash. That hash covers a list of every file's name and hash. The names, sizes and contents are all
committed to by the code, so a sender cannot show one thing in the preview and deliver another.

**One code, one receiver.** The first device that asks for anything takes the code. Everyone else is
refused, and so is everything that is not a live send: ended sends, files this device received, a
single file fetched by its own hash. The gate denies by default ([`send.rs`](core/src/send.rs)).

**Choosing files.** A receive asks for exactly the files that were ticked. What it leaves out never
crosses the network.

## The engine

`irohcore` exposes one handle, `Core`. It starts one endpoint, one store and one router, and keeps
them for as long as the app runs.

| Module | What it is responsible for |
| --- | --- |
| [`send.rs`](core/src/send.rs) | Listing what was chosen, hashing it in place, the code, the one-receiver gate, noticing a file that was edited after it was shared |
| [`receive.rs`](core/src/receive.rs) | Preview, download, pausing, reconnecting, and how a receive ends |
| [`export.rs`](core/src/export.rs) | Turning a sender's names into safe paths, and saving without replacing anything |
| [`find.rs`](core/src/find.rs) | Finding a code inside whatever was pasted, wrapped or quoted |
| [`offer.rs`](core/src/offer.rs), [`control.rs`](core/src/control.rs) | The question and answer between nearby devices, and an instant "declined" |
| [`discover.rs`](core/src/discover.rs) | Finding devices on the local network (mDNS) |
| [`store.rs`](core/src/store.rs) | The blob store, what it keeps and for how long, and recovering from a damaged one |
| [`catalog.rs`](core/src/catalog.rs) | The history shown in Activity |
| [`fail.rs`](core/src/fail.rs) | Turning a failure into a sentence and a code the app can act on |
| [`identity.rs`](core/src/identity.rs), [`endpoint.rs`](core/src/endpoint.rs) | This device's key, and how it connects |

Everything a transfer does comes back as a stream of `Progress` events
([`progress.rs`](core/src/progress.rs)): `importing`, `ready`, `peerJoined`, `transferring`,
`reconnecting`, `paused`, `done`, `error` and a few more. Every stream ends with exactly one ending,
and the engine forgets the transfer before it sends it, so whatever the ending triggers (Resume, say)
finds the way clear.

**Sending does not copy.** Files over 16 KiB are read from where they are. The price is that they can
change while they are shared, so each request checks size and modification time first and refuses a
file that was edited, rather than send bytes that fail the check on the other side.

**Limits.** One code lists at most 100,000 files, and its list of names is at most 16 MB. Both sides
enforce both.

## When something goes wrong

Most of the engine is this part.

| What happens | What Dropwire does |
| --- | --- |
| The connection drops | Tries again after 1, 2, 4, 8, 15 and then every 30 seconds, for up to 30 minutes since the last byte. What arrived is kept, and only the rest is asked for. |
| The computer sleeps | It is kept awake while something is moving. If it sleeps anyway, the receive reconnects when it wakes. |
| You pause, quit or lose power | The receive is Interrupted and can be resumed, today or next week, while the sender still shares. |
| The app dies while saving | Files are written under a hidden name and renamed at the end. A note of the one being written is kept, and the next start removes what is left of it. |
| The disk fills up | Free space is checked before a receive starts. If it still runs out, the message says so and what arrived is kept. |
| A name is taken | Nothing is ever replaced. The file or folder is saved as "name (1)", and the end of the transfer says so. |
| The sender edits a file mid-send | The request is refused and both sides are told which file. |
| The store is damaged | It is checked before it is opened. A damaged one is set aside and a new one started, so the app always opens. |

A stopped receive ends in one of three ways, and the difference matters: **paused** and
**interrupted** keep what arrived, **cancelled** lets go of it.

## Nearby devices

While nearby is on, the app announces itself as `_dropwire._udp.local.` with its key, name and
operating system, and lists the others that do. Turning it off stops both, and offers that arrive
are refused.

Being seen grants nothing. Tapping a device sends it an offer that carries the code. The other person
sees who asks, how much, and a 12-character pairing code made from the sender's key, to compare aloud
when it matters. Accepting opens the same preview any code would. The offer is answered on the
connection it came in on, expires after two minutes, and can be taken back.

A remembered device can skip the question if its owner allows it. It can never skip the preview.

## The desktop shell

[`src-tauri/`](src-tauri/src) is a [Tauri 2](https://tauri.app) app with two windows: the main one and
a small panel under the tray icon.

- [`activity.rs`](src-tauri/src/activity.rs) follows every transfer in Rust, because a hidden window's
  timers are throttled. It keeps the computer awake while something moves, shows progress on the
  taskbar or dock, and asks before a quit that would cut something off.
- [`space.rs`](src-tauri/src/space.rs) works out what a receive needs. On file systems that can clone
  (APFS), saving takes no second copy.
- [`clipboard.rs`](src-tauri/src/clipboard.rs) reads files and pictures copied in Explorer, Finder or a
  browser, at the moment someone pastes and never before.
- [`snippets.rs`](src-tauri/src/snippets.rs) turns text and pasted pictures into files that are deleted
  when nothing can use them any more.
- [`settings.rs`](src-tauri/src/settings.rs) keeps preferences in `settings.json`.

Each window may call only the commands granted to it in
[`capabilities/`](src-tauri/capabilities). The tray panel has five. A test compares the handler, the
declaration and the grants, so a command cannot be added to one and forgotten in another.

## The interface

| File | What it is |
| --- | --- |
| [`index.html`](ui/index.html), [`app.js`](ui/app.js) | The window: Send, Receive, Activity, About, and the dialogs |
| [`tray.html`](ui/tray.html), [`tray.js`](ui/tray.js) | The tray panel |
| [`wire.js`](ui/wire.js) | The wire: a transfer's progress, speed and state in one drawing |
| [`ident.js`](ui/ident.js), [`ident-art.js`](ui/ident-art.js) | The launch animation: when it plays and what ends it, and what it looks and sounds like |
| [`shared.js`](ui/shared.js) | What both windows need: sizes, times, themes, talking to the shell |
| [`app.css`](ui/app.css) | One stylesheet, both themes |

The content security policy allows nothing inline and nothing from the network. Text from another
device is set as text, never as HTML. The design itself is described in
[docs/DESIGN.md](docs/DESIGN.md).

## What is on disk

Everything is in one folder, `app.dropwire.desktop/dropwire` in the system's usual place for app data
(`DROPWIRE_DATA_DIR` moves it), and never leaves the device.

| Path | What it holds |
| --- | --- |
| `node.key` | This device's identity. Readable by its owner only, and never replaced if it cannot be read |
| `transfers.json` | The history. Written to a temporary file and renamed |
| `settings.json` | Preferences and remembered devices |
| `blobs/` | What a receive has so far, until its files are saved or it is cancelled |
| `saving/` | A note of the file being written right now, for cleaning up after a crash |
| `sent-text/` | Text and pictures sent from the clipboard, while something can still use them |

A file that cannot be read is set aside with the date in its name, so a fresh start never destroys
the only copy.

## Security model

- **Encryption.** QUIC with TLS 1.3 between the two devices. Each authenticates with its key, and the
  code names the sender's key, so nobody can stand in for the sender.
- **Integrity.** Every block is checked against the BLAKE3 hash in the code as it arrives.
- **The code is the key.** Whoever has it first can take what it holds. Treat it like a one-time
  password.
- **A sender is not trusted with your disk.** Names are cleaned by Windows' rules on every system, so
  `../`, device names and stream names never reach a path. Received files carry the mark browsers give
  downloads, so Windows and macOS warn about them the same way.
- **What others can see.** The DHT holds a signed record of this device's key and its relay, never an
  IP address. A relay sees who talks to whom and how much, not what. See
  [docs/PRIVACY.md](docs/PRIVACY.md).

Reporting a problem: [SECURITY.md](SECURITY.md).

## Compatibility

Dropwire 2 sends to and receives from every 1.x version, in both directions. The code format and the
two protocols (`iroh-blobs` and `dropwire/ctrl/1`) are unchanged since 1.0. Anything new between
devices has to be optional for the side that does not know it.

`iroh` and `iroh-blobs` are pinned exactly in [`Cargo.toml`](Cargo.toml). An update is tested against
the last release before it is merged.

## How it is tested

- **The engine**, on Windows, macOS and Linux: two real engines on one machine, with real sockets and
  real files. Connections are cut in the middle, disks are filled, databases are damaged, processes
  end while saving.
- **The shell**, on the same three systems: the parts that decide something, and a full build against
  each platform's libraries.
- **The interface**, in Chromium (what Windows shows it in) and WebKit (macOS and Linux): every
  screen in the shipped files against a scripted shell.
- **Dependencies**, against the RustSec advisories, and the engine on the oldest Rust we promise.

[docs/DEVELOPING.md](docs/DEVELOPING.md) says how to run them. What was decided and why is in the
[issues](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues?q=is%3Aissue+label%3Aepic),
one epic per part of the app.
