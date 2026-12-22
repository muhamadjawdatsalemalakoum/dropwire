# Privacy

**Dropwire collects nothing.** No account, no analytics, no crash reports, no ads. The app connects to the
network to find the other computer and to move your files, and for nothing else.

## What stays on your computer

- **Your files.** They go to the other person and nowhere else. No copy is kept anywhere on the way.
- **Your history.** What Activity shows is a file on your computer. **Clear history** deletes it.
- **Your key.** It identifies this device to others and never leaves it.
- **Your clipboard.** Dropwire looks at it when you paste, and at no other time. Text and pictures you send
  from it are kept until nothing can use them any more, or until you clear the history.
- **Your settings** and the devices you chose to remember.

## What others can see

| Who | What they can see | What they can't |
| --- | --- | --- |
| **The person you send to** | The files you offer, your device's name (if you use Nearby), your IP address when the connection is direct | Anything else on your computer |
| **People on your network, while Nearby is on** | Your device's name, its public key and its operating system | What you send, to whom, or that you do |
| **The public DHT** | A signed record of your public key and the relay you can be reached at, while the app is open | Your IP address, your name, any file |
| **A relay, when no direct path can be made** | Both computers' IP addresses, and how much passes between them | Names or contents of files |

Relays are run by [n0](https://n0.computer), who make the networking library Dropwire is built on. Dropwire
runs no servers. The badge on every transfer says whether it is direct or relayed.

A code holds your device's public key and the addresses it can be reached at. Give it to the person it is
meant for.

Turn **Nearby** off and your device neither announces itself nor looks for others.

## Removing everything

Uninstall the app and delete its data folder:

| System | Folder |
| --- | --- |
| Windows | `%APPDATA%\app.dropwire.desktop` |
| macOS | `~/Library/Application Support/app.dropwire.desktop` |
| Linux | `~/.local/share/app.dropwire.desktop` |

There is no account to close.
