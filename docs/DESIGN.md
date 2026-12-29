# Design

What Dropwire looks like, how it behaves, and the reasons. The values live in
[`ui/app.css`](../ui/app.css); this page says what they are for.

## The idea

Two computers and a line between them. That line is the only progress indicator in the app, and it
tells you more than a bar would:

- **Left to right** is how much has arrived.
- **Up** is how fast it was going at that point.

So a transfer leaves a picture of itself. A slow patch stays visible where it happened. A lost
connection leaves a mark, and the line carries on after it. Point at any part to read the speed there.
When everything has arrived the line turns green and the picture stays.

The names under its ends say who sends and who receives, so nobody has to work out which way it goes.

![A folder on its way: 61%, the speed so far drawn as a line, the time left, and the computers nearby](../www/screenshots/app-sending.webp)

## Rules

1. **One thing at a time.** Before you send, the screen is one place to drop files. Once you have, it
   is that transfer. What you need next is the largest thing on it.
2. **Say what is happening in words a person uses.** "Waiting for them to paste the code", not
   "Awaiting peer". A failure says what went wrong and what to do now, and the button does it.
3. **Never ask for something the app can work out.** Paste the whole message and it finds the code.
   Paste files from Explorer or Finder and it sends them. It checks the free space for you.
4. **Never surprise.** Nothing downloads before you have seen the list. Nothing is replaced on disk.
   What cannot be undone asks first, on the button itself.
5. **Nothing moves without a reason.** Motion shows what changed, and is over in under half a second.
   An idle window does no work at all, and a test keeps it that way.

There is one exception to the last rule: [opening the app](#opening).

## Colour

The palette is [akoum.me](https://akoum.me)'s: Ink on a pale canvas by day, Cream on navy by night,
and one blue. `Auto` follows the system.

| Token | Day | Night | For |
| --- | --- | --- | --- |
| `--canvas` | `#eef3fb` | `#07162c` | Behind everything |
| `--surface`, `-2`, `-3` | `#fff`, `#eff4fc`, `#dee7f4` | `#112342`, `#1a3153`, `#263c5e` | Cards, then what sits on them, then what is pressed or off |
| `--text`, `-muted`, `-faint` | `#0a2042`, `#465976`, `#536681` | `#fffdf4`, `#c0cee2`, `#a6b8d1` | What it says, what explains it, what can wait |
| `--accent` | `#145abc` | `#8ccaff` | Something live, and focus |
| `--success`, `--warning`, `--error` | `#086648`, `#885100`, `#ad2547` | `#82e1be`, `#ffcc74`, `#ff9da9` | Arrived, needs attention, failed. Never decoration, never without words |
| `--day`, `--cream`, `--ink`, `--amber` | `#1667d9`, `#fffdf4`, `#0a2042`, `#ffcc74` | the same | The blue field you drop files on, and the first screen |

Text has at least 4.5:1 contrast with what is behind it in both themes. The tests measure it.

## Type

Inter, bundled, one variable font. Numbers that change use tabular figures so they do not jitter.

- **Headings and the percentage** are large and tight (`.display`, up to 95 px, tracking -0.07em).
- **Everything else** is 13 to 17 px. Nothing is smaller than 11 px.
- **Monospace** is for what gets compared or copied: codes, pairing codes, versions.

## Shape and space

**No container has a border.** A card is a filled shape, one step away from what it lies on. Rows are
kept apart by space, and a list that goes on fades out where it ends. An outline means you can press
it or type in it: fields, switches and secondary buttons have one, nothing else does. The tests look
for borders on every screen.

Cards have 20 px corners, fields 14, buttons and pills are round. Shadows are for what floats above
the window (dialogs, messages). The window is 1280 by 840 and works down to 920 by 640, where every
screen still fits without scrolling. Only lists scroll.

While you drag, the place you are about to drop on lights up: the window goes darker, a device turns
amber.

## The window

The app draws its own frame, the same on every system, with the controls where that system has them.
Send, Receive, Activity and About are tabs: arrow keys move between them, and Activity shows how many
transfers are running. The whole window takes a drop, whatever is on it.

![Receive, before anything is pasted](../www/screenshots/app-receive.webp)

### Opening

Opening Dropwire is a moment of its own, with a short animation and a sound. It is the only thing here
that is there for its own sake, so it asks for nothing:

- **Once, for someone who opens the app.** Not when the window comes back from the tray, not at login, and
  not when Dropwire was opened to send a file.
- **Never on top of a wait.** The app starts under it. After a slow start it is left out.
- **Gone when you want it gone.** Any key or click ends it, and so does a request from a device nearby or a
  file held over the window. The window buttons stay in reach.
- **Off** with reduced motion, and with a switch in Settings.

**A transfer card** reads top to bottom: what it is and who with, how far it is and how long it will
take, the wire, and the code while it is still needed. The same card shows sending and receiving, and
every state:

| State | The big words | The wire |
| --- | --- | --- |
| Reading files | a percentage, then "Getting a code…" | fills up, without a speed |
| Waiting | "Pass it on." and the button that copies the message | dotted and still |
| Asking a device nearby | "Asking…" | dotted, with a pulse travelling along it |
| Moving | the percentage, speed and time left | draws the speed |
| Connection lost | the percentage it reached, "Trying again in 4 s" | amber, marked where it broke, looking for the other side |
| Paused | the percentage it reached, "Paused" | amber, still |
| Done | "Sent" or "Received", and how fast | green, the whole picture |
| Failed | "Stopped at 61%", "Not sent" | red up to where it got |

**Activity** is a list by day. A row is one line: what, with whom, how it ended. What you can still do
is on the row (Resume, Send again, Show in folder), the rest is a click away.

**The tray panel** is a small version of the same thing: drop files, or see what is on its way.

<img src="../www/screenshots/app-tray.webp" width="360" alt="The tray panel with a folder on its way and two earlier transfers" />

## Words

Plain, short, in the present. Sentence case everywhere. "Code", not "ticket". "This computer", not
"localhost". No exclamation marks, no "Oops", and no blame: "That code was cut off. Copy the whole
message and paste it again."

Times and sizes are rounded the way you would say them: "4 min left", not "3:52 remaining".

## For everyone

- Every action works from the keyboard, in reading order, with one visible focus ring. Dialogs keep
  focus inside and give it back when they close.
- The wire is a `progressbar` that says its percentage and speed in words. Status changes are
  announced once, politely.
- With reduced motion, everything appears in its final place. Turning it on takes effect at once.
- Forced colours (Windows contrast themes) drop every fill, so there containers do get an outline, and
  every state and focus ring stays.
- Pairing codes and names are never shortened where they are there to be compared.

## Brand

Dropwire has [its own logo](../branding/README.md): two computers and the live wire between them, in one
colour inside the app. Around it: Inter, the blue and cream palette, the amber period on display headings
over blue, and the portrait in About only.
