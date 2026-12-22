# Contributing

Thanks for looking. Bug reports, small fixes and ideas are all welcome.

## Where to start

- **Something broke?** [Open an issue](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues/new/choose) with
  what you did, what you expected and your version.
- **Want to write code?** The [good first issues](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
  are small and explained. For anything larger, say so on the issue first, so nobody does the work twice.
- **Wondering what exists and why?** Every part of the app has
  [an epic](https://github.com/muhamadjawdatsalemalakoum/dropwire/issues?q=is%3Aissue+label%3Aepic) with its history
  and its plans.
- **A question?** Ask in [Discussions](https://github.com/muhamadjawdatsalemalakoum/dropwire/discussions).
- **A security problem?** Please report it [privately](SECURITY.md).

## What Dropwire will not become

These are promises to the people who use it. A change that breaks one will not be merged, however good it is.

- **No accounts, telemetry or tracking.** Not even anonymous, not even opt-out.
- **No server we run.** The app has to work without any.
- **One sender, one receiver.** It is not a place to publish files.
- **Nothing without a yes.** Files are never downloaded, replaced or shown to others without being asked.
- **Works with older versions.** Someone else's computer may not have been updated.

## Working on it

[docs/DEVELOPING.md](docs/DEVELOPING.md) gets you from a clone to a running app. [ARCHITECTURE.md](ARCHITECTURE.md)
says where things live, and [docs/DESIGN.md](docs/DESIGN.md) how the interface thinks.

A few habits keep the code easy to change:

- Only `core/` may use `iroh` and `iroh-blobs`.
- The interface has no build step and no packages. Text from another device is set as text, never as HTML.
- A fix comes with a test that fails without it.
- Write messages for the person reading them: what happened, and what to do now.

Before you open a pull request, run what CI runs:

```sh
cargo fmt --all
cargo clippy --workspace --all-targets --features irohcore/test-utils --locked -- -D warnings
cargo test --workspace --features irohcore/test-utils --locked
node tests/ui.cjs
```

`test-utils` matters: without it the consent and relay suites are left out, and the run still reports success.

## Pull requests

- One change per pull request. Say what someone will notice, and how you checked it.
- Link the issue (`Closes #123`). If there is none, the description should explain the problem.
- Add a line to `CHANGELOG.md` under Unreleased when people will notice the change.
- Screenshots help for anything visible, in both themes.

By contributing you agree that your work is licensed like the rest of Dropwire, [MIT](LICENSE-MIT) or
[Apache-2.0](LICENSE-APACHE), and that you follow the [code of conduct](CODE_OF_CONDUCT.md).
