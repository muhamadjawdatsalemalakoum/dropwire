# Security

Dropwire moves private files between people who trust it to. Reports are taken seriously, and credited if you like.

## Reporting a problem

**Please don't open a public issue.** Use
[private vulnerability reporting](https://github.com/muhamadjawdatsalemalakoum/dropwire/security/advisories/new)
(*Security → Report a vulnerability*). Say what you found, how to reproduce it and which version you used. You
should hear back within a few days, and you will be kept up to date until a fix is out.

If you can't use that form, start a [discussion](https://github.com/muhamadjawdatsalemalakoum/dropwire/discussions)
that only says you have a security report. Leave the details out. A maintainer will invite you to a private
advisory.

## Supported versions

| Version | Supported |
| --- | --- |
| 2.x, the latest release | Yes |
| 1.x and earlier | No. Please update; 2.x works with 1.x on the other side |

Fixes go into the next release. There is no automatic update yet
([#79](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/79)), so watch the repository's releases if you
depend on it.

## What Dropwire protects

- **Contents.** Files are encrypted between the two devices with QUIC and TLS 1.3. A relay, when one is needed,
  passes on bytes it cannot read.
- **Identity.** A code names the sender's key, and the connection is only made to that key.
- **Integrity.** Names, sizes and contents are covered by the BLAKE3 hash in the code, and checked block by block.
- **The receiver's disk.** Names from the sender are cleaned, nothing is replaced, and nothing is downloaded before
  it is accepted. Received files carry the system's "from the internet" mark.
- **The sender's disk.** Only what was chosen is served, to one device, while it is shared. Links that point outside
  a chosen folder are left out.

## What it does not

- **A code is a key.** Whoever uses it first can take what it holds. Send it the way you would send a password.
- **Being online is visible.** This device's public key and relay are in the public DHT while the app is open. See
  [docs/PRIVACY.md](docs/PRIVACY.md).
- **Nobody independent has audited it.** The TLS and QUIC libraries are widely used. Dropwire's own code and iroh's
  relay protocol have not had an outside review.
- **The installers are not signed yet** ([#97](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/97)).
  Every release has checksums and a build attestation instead:

```sh
gh attestation verify <file> --repo muhamadjawdatsalemalakoum/dropwire
```

## Known advisories

CI checks the dependencies against the RustSec database on every change. One entry is open and does not apply:
`glib` 0.18, which Tauri uses on Linux, has a flaw in `VariantStrIter`
([GHSA-wrw7-89jp-8q8g](https://github.com/advisories/GHSA-wrw7-89jp-8q8g)). Nothing in Dropwire or its dependencies
calls it. It goes away when Tauri moves to a newer GTK.
