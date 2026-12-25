<p align="center"><img src="public/icon.svg" width="104" alt="Conjunct logo"></p>

<h1 align="center">Conjunct</h1>

<p align="center"><b>All your AIs in one Windows app, for chatting and for coding on real projects.</b></p>

![A code session in Conjunct, with the project's files beside the chat](docs/images/code.jpg)

*Conjunct* means "joined together". Bring the AI plans and API keys you already have, and use them side by side.

## Features

| | |
|---|---|
| **Your own AIs** | ChatGPT (through Codex), Claude Code, OpenCode and Antigravity with your own sign-ins, or any compatible service with your own API key. Local models work too. |
| **Two AIs in one chat** | Both get every message and answer side by side. |
| **Prompt queue** | Keep typing while an AI answers. Waiting messages can be sent now, edited, reordered or deleted. |
| **Prompt library** | Ready-made and your own system prompts, used in any chat with one click. |
| **Watch it work** | Thoughts, commands with their output and every change appear as they happen, or folded into one line. |
| **Question cards** | When an AI needs a decision, you choose from cards with the mouse or the number keys. |
| **Agents at work** | Helpers an AI starts by itself appear below its chat in the sidebar, each with its own live view. |
| **Code sessions** | Files, search, changes, terminal and preview next to the chat. |
| **You stay in control** | Four modes, from *Plan* (changes nothing) to *Full access*, plus your own rules for commands, files and sites. |
| **Restore points** | The project is saved before each AI turn, separately from your own Git history. |
| **Vault** | Markdown notes per project, shared by every AI and compatible with Obsidian. See them as a galaxy, with a colour for every kind of note. |
| **Agents** | Give an AI a role and instructions, then use it in any chat. |
| **Automations** | Run prompts on a schedule, at launch or when files change. |
| **Eye** | A built-in browser. Pages an AI makes open here, beside the chat. Ask about one page or compare several tabs, and save pages to the Vault. An AI can control it only after you turn that on, and each chat asks first. |
| **Friends** | Add people by username and see who is online and what they are building. You choose what they see. |
| **Phone companion** | Read replies, answer questions, write to your AIs and switch models from your phone, while Conjunct runs on your PC in the same Wi-Fi. |
| **AI leaderboard** | Live scores for reasoning, coding, images and video with prices, and a tip when another of your AIs ranks better for a task. |
| **Agents board** | Every chat that is working, needs you or is finished, on one page. |
| **Plugins** | Search and add tools for your AIs. |
| **Familiar replies** | Answers look the way they do in Claude, ChatGPT, Antigravity and OpenCode, or all the same if you prefer. |
| **Share a chat** | Turn a conversation into a picture, with a warning when it seems to hold a key or an address. |
| **Year in review** | Your year with AIs and achievements, on your profile. |
| **Profile** | Your token activity, streaks and most used AIs, plus your GitHub account. Share it as a card with your own picture, GIF, video or music behind it. |
| **Transfer** | Bring conversations in from OpenCode, Antigravity and Claude, and export them again. |

![The start screen in Conjunct](docs/images/home.jpg)

<p align="center">
<img src="docs/images/phone-chats.jpg" width="250" alt="The list of chats on a phone">
<img src="docs/images/phone-chat.jpg" width="250" alt="Answering an AI's question on a phone">
<img src="docs/images/phone-models.jpg" width="250" alt="Choosing an AI and its thinking level on a phone">
</p>

![Notes in the Vault as a galaxy of coloured stars](docs/images/galaxy.jpg)

![The AI leaderboard](docs/images/leaderboard.jpg)

![The friends window](docs/images/friends.jpg)

![Asking about several open tabs in the built-in browser](docs/images/browser.jpg)

![The profile page with token activity](docs/images/profile.jpg)

![The share card with a moving background and music](docs/images/share-card.jpg)

<sub>Screenshots show sample data.</sub>

## Privacy

- Chats and settings are stored on your PC.
- You sign in to each AI in that company's own window. Conjunct never sees your password.
- API keys are kept in Windows Credential Manager.
- The app asks GitHub now and then whether a new version is out. Nothing about you is sent.
- If you put a GitHub account on your profile, only its public information is read.
- Friends is optional. If you join, your username, name, picture, status and what you choose to show are stored on an online service (Supabase). Only friends you accepted see your status. Chats and files are never part of it, and you can delete your profile there at any time.
- The phone companion is off until you turn it on. Messages between phone and PC are encrypted and stay in your home network.
- The leaderboard loads public lists from Arena (through Hugging Face) and OpenRouter. Nothing about you is sent.

## Install and update

1. Download `Conjunct-Setup.exe` from the [newest release](https://github.com/jenaissant1e/Conjunct/releases/latest) and run it.
2. The app isn't signed yet, so Windows may say "unknown publisher". If you downloaded it from the link above, choose **More info**, then **Run anyway**.
3. When a new version is out, an **Update** button appears at the top of the app. Your chats and settings stay.

## Requirements

Windows 11, or Windows 10 with Microsoft Edge WebView2, and at least one AI account or API key.

## Build from source

Needs [Bun](https://bun.sh) and [Rust](https://rustup.rs) with the Visual Studio C++ build tools.

```powershell
./make-setup.ps1
```

The installer is written to `release\Conjunct Setup.exe`.

## Develop

```powershell
bun install
bun run dev      # the interface only, in a browser, with sample data
bun run test     # interface tests
cargo test --manifest-path core/Cargo.toml        # shared core
cargo test --manifest-path src-tauri/Cargo.toml   # desktop app
```

| Folder | What is in it |
|---|---|
| `src` | Interface: React, TypeScript, Vite |
| `src-tauri` | Desktop app: Rust, Tauri 2 |
| `core` | Shared Rust core without a window: chats, queue, prompt library ([details](docs/CORE.md)) |
| `installer` | The setup window |

## Contributors

| | |
|---|---|
| [<img src="https://github.com/jenaissant1e.png?size=64" width="32" alt="">](https://github.com/jenaissant1e) | **[jenaissant1e](https://github.com/jenaissant1e)**: idea, design and direction |
| [<img src="https://github.com/claude.png?size=64" width="32" alt="">](https://claude.com/claude-code) | **[Claude](https://claude.com/claude-code)** by Anthropic: code |

## Coming from VisionCode

Conjunct is the new name for VisionCode. It keeps using your existing data folder, so chats, settings and API keys carry over.
