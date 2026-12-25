# Memory use

Measured on 25 December 2026, Windows 11 Pro 10.0.22631, WebView2 159, release build (`cargo build --release --features tauri/custom-protocol` after `bun run build`), an empty profile with 29 chats and every AI switched off, so that only the app itself counts. A Rust build was running on the same PC during the start screen and 2,000-message measurements; whether one ran during the idle run was not recorded.

## How it was measured

- The app is seven processes: its own, and six of WebView2 (browser, page, graphics, network, storage, crash reports). All of them are counted, found by following parent processes.
- **Private** is `WorkingSetPrivate`: memory that nobody else uses, the "Memory" column of Task Manager. **Working set** is the sum of `WorkingSet64`. It counts the WebView2 files that all six share once per process, so it is much higher than what the PC really gives.
- Heap: a headless Edge with the development build and the scripted AI of `src/lib/mock.ts` (its waiting times removed). Before each number the garbage collector ran three times; message objects were counted with `Runtime.queryObjects`. The scripted AI keeps its own copy of each message on the same heap, so two objects per message are expected.

## Results

| | Private | Working set, summed |
|---|---|---|
| App process alone | 5 MB | 27 MB |
| Start screen after 30 s | 116 MB | 374 MB |
| Chat with 2,000 messages open, 30 s after start | 172 MB | 437 MB |
| Idle, 1 minute after start | 132 MB | 393 MB |
| Idle, 2 minutes | 123 MB | 390 MB |
| Idle, 11 minutes | 125 MB | 392 MB |
| Idle, 21 minutes | 65 MB | 331 MB |
| Idle, 30 minutes | 77 MB | 345 MB |

**The goal was 180 MB or less when idle. It is met in private memory (116 to 132 MB), and not met when the working sets are added up (374 to 393 MB).** The second number is out of reach with WebView2: the same window showing nothing but an icon takes 386 MB summed and 121 MB private (test build, which takes 384 and 127 MB with the start screen). The six WebView2 processes are nearly all of it, and the app cannot choose to have fewer.

### 30 minutes idle

Start screen, window not minimised, one sample a minute (31 in all). **The goal was to grow by 5 MB or less. Memory in use went down, so it is met by that measure.** Windows took unused pages back after 11 and 16 minutes, which hides growth, so committed memory (`PrivateBytes`) was recorded too:

| Minute | All processes | Graphics process | Page | App process |
|---|---|---|---|---|
| 1 | 249.4 MB | 132.7 MB | 54.6 MB | 6.3 MB |
| 2 | 218.1 MB | 110.4 MB | 48.3 MB | 6.3 MB |
| 11 | 214.4 MB | 104.8 MB | 50.6 MB | 6.3 MB |
| 26 | 218.6 MB | 111.1 MB | 48.9 MB | 6.3 MB |
| 27 | 226.8 MB | 116.2 MB | 51.8 MB | 6.3 MB |
| 28 | 242.9 MB | 132.3 MB | 51.6 MB | 6.3 MB |
| 30 | 242.0 MB | 131.5 MB | 51.6 MB | 6.3 MB |

Committed memory was level for 26 minutes and then stepped up by 24 MB within two, nearly all of it in WebView2's graphics process, back to about what it had in the first minute. The cause was not found; something that made the window draw again would fit. Counted from minute 2 it ends 24 MB higher, so by committed memory the goal is **not** met. The app process did not grow, and the page grew by 3 MB.

An earlier run was thrown away: it was the first start of a new profile, went from 153 to 168 MB private in five minutes, and then dropped to about 30 MB, as the app does when its window is minimised. The window state was not recorded in that run.

### 100 messages sent and answered

| | Heap | Message objects | Messages | Page elements |
|---|---|---|---|---|
| Before | 18.9 MB | 39 | 35 | 637 |
| 20 | 22.9 MB | 138 | 76 | 1,121 |
| 40 | 23.5 MB | 223 | 116 | 1,121 |
| 60 | 23.2 MB | 298 | 156 | 1,121 |
| 80 | 22.5 MB | 380 | 196 | 1,121 |
| 100 | 23.1 MB | 458 | 236 | 1,121 |
| The 100 removed again | 22.8 MB | 41 | 35 | 1,103 |

Objects grow only with the messages that are really in the chat, and go when they go.

### A chat with 2,000 messages

At most 26 messages were on the page during 300 scroll steps (the visible ones and ten on each side), with no empty frame and no jump. While four long answers streamed in, 11 to 14 were there, and the heap went from 20.1 to 24.4 MB. Find builds up to 300 more while it is open, because it marks the words on the page.

## Caps

All of them are in `src/lib/limits.ts`. `src/lib/lru.ts` drops what was used longest ago. Its test checks that neither the number of entries nor the bytes go over the cap. Pictures are counted by file size, not by their size once decoded.

Not capped, because they hold one small entry for each thing the user has open: documents and terminals (a terminal keeps 5,000 lines), list positions, half-written commit messages per folder.

## The overlay

Ctrl+Alt+D in a development build (`bun run tauri dev`) shows the app process, the app with its web view (summed working sets), the JavaScript heap, how many messages are built, and how full each cache is. The installed app contains neither the overlay nor its command.
