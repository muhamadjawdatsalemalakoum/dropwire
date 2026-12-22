<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="branding/wordmark-dark.svg" />
  <img src="branding/wordmark.svg" alt="Dropwire" width="300" />
</picture>

### Send any file straight to another computer.

No account, no size limit, no server holding your files.<br />
End-to-end encrypted, and it carries on when the connection drops.

[![CI](https://github.com/muhamadjawdatsalemalakoum/dropwire/actions/workflows/ci.yml/badge.svg)](https://github.com/muhamadjawdatsalemalakoum/dropwire/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/muhamadjawdatsalemalakoum/dropwire?label=release&color=1667D9&labelColor=0A2042)](https://github.com/muhamadjawdatsalemalakoum/dropwire/releases/latest)
![Windows, macOS and Linux](https://img.shields.io/badge/Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-1667D9?labelColor=0A2042)
[![MIT or Apache-2.0](https://img.shields.io/badge/license-MIT%20or%20Apache--2.0-1667D9?labelColor=0A2042)](#license)

[**Download**](https://github.com/muhamadjawdatsalemalakoum/dropwire/releases/latest) ·
[What's new in 2.0](https://akoum.me/blog/dropwire-2) ·
[How it works](ARCHITECTURE.md) ·
[Privacy](docs/PRIVACY.md) ·
[Roadmap](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues?q=is%3Aissue+is%3Aopen+label%3Aroadmap)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="www/screenshots/app-sending-dark.webp" />
  <img src="www/screenshots/app-sending.webp" width="900" alt="Dropwire sending a folder: 61 percent, the speed drawn as a line between the two computers, the time left, and the computers nearby" />
</picture>

</div>

## Send something

1. **Drop** files or folders anywhere in the window. Pasting them works too.
2. **Copy message** and send it in any chat. It holds the code and says where to get Dropwire.
3. They **paste the whole message** into Dropwire, look at the list of files, and press Receive.

On the same network you don't need a code: drop the files on the other computer under **Nearby**, and
they say yes.

## Why people use it

- **It arrives.** Close the lid, change Wi-Fi, lose the connection. Dropwire reconnects by itself and
  asks only for what is missing. Pause today, resume tomorrow.
- **It's between the two of you.** Files go directly from computer to computer. When no direct path can be
  made, an encrypted relay passes on bytes it cannot read. One code works for one receiver.
- **You see it before it's yours.** The names and sizes come first, and are proven by the code. Pick what
  you want. Nothing you already have is ever replaced.
- **You know what's going on.** The line between the computers draws the speed as it goes, with the time
  left next to it.
- **There's nothing to sign up for.** No account, no ads, no tracking, and no paid version.

**When something else is a better fit.** In the same room, [LocalSend](https://localsend.org) and AirDrop are
great. In a terminal, [croc](https://github.com/schollz/croc) and
[magic-wormhole](https://github.com/magic-wormhole/magic-wormhole) are. If the other person can't install
anything, use a service with a download link. Dropwire is for sending something big or private to one person,
anywhere, from a window that explains itself.

## Install

Get the file for your system from the [latest release](https://github.com/muhamadjawdatsalemalakoum/dropwire/releases/latest):

| System | File |
| --- | --- |
| Windows 10 and 11 | `Dropwire_<version>_x64-setup.exe` |
| macOS 10.15 and later, Apple silicon and Intel | `Dropwire_<version>_universal.dmg` |
| Ubuntu 22.04+, Debian 12+, Fedora and relatives | `.AppImage`, `.deb` or `.rpm` |

The installers are not code-signed yet ([#97](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/97)), so
the first start shows a warning. On Windows choose **More info**, then **Run anyway**. On macOS open **System
Settings → Privacy & Security** and choose **Open Anyway**.

You can check that a download was built by this repository:

```sh
gh attestation verify Dropwire_<version>_x64-setup.exe --repo muhamadjawdatsalemalakoum/dropwire
```

Dropwire 2 works with every 1.x version, so the other side can update later.

## A look around

**Receive.** Paste the message you got. You see what's in it, where it goes and whether it fits.

![The preview: six files with their sizes and a checkbox each, the folder they go to and the free space](www/screenshots/app-preview.webp)

**A connection that drops** is a mark on the line, not the end of the transfer.

![A transfer at 38 percent that lost its connection, trying again in a few seconds](www/screenshots/app-reconnecting.webp)

**Activity** keeps what you sent and received, on this computer only. Resume, send again or open the folder
from the row.

![Activity: transfers grouped by day, one running and one that can be resumed](www/screenshots/app-activity.webp)

**The tray panel** takes files and shows what's on its way, with the window closed.

<img src="www/screenshots/app-tray.webp" width="360" alt="The tray panel with a folder on its way and earlier transfers" />

## How it works

Every device has its own key, and a code names the sender's. The devices find each other through the public
Mainline DHT and connect over QUIC with TLS 1.3. The code also holds one BLAKE3 hash that covers every
name, size and byte, so each block is checked as it arrives and an interrupted transfer knows exactly what
it has. [iroh](https://iroh.computer) does the hard networking. [ARCHITECTURE.md](ARCHITECTURE.md) has the
whole story, with diagrams.

## Build it

You need [Rust](https://rustup.rs) and your system's C toolchain. There is no Node or JavaScript build step.

```sh
cargo run -p dropwire
```

[docs/DEVELOPING.md](docs/DEVELOPING.md) covers the prerequisites, the tests and the installers.

## Help out

Every part of the app has [an epic](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues?q=is%3Aissue+label%3Aepic)
that says what it does, how it got there and what comes next. A good place to start is a
[good first issue](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
Read [CONTRIBUTING.md](CONTRIBUTING.md) first, ask in
[Discussions](https://github.com/muhamadjawdatsalemalakoum/dropwire/discussions), and report security problems
[privately](SECURITY.md).

## License

[MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), whichever you prefer. Made by
[Muhamad J. Akoum](https://akoum.me).
