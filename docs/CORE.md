# The Rust core

`core/` is a Cargo workspace with one library, `vision-core`. It knows nothing about windows or Tauri, so it is tested on its own.

| Part | File | What it owns |
|---|---|---|
| Queue | `queue.rs` | waiting messages, `queues.json` |
| Presets | `presets.rs` | prompt library, `presets.json`, import and export |
| Diff | `diff.rs` | line diff (Myers), accepting and reverting one hunk, byte for byte |
| Conversations | `sessions.rs`, `model.rs` | reading, writing and closing chats after a crash |
| Stream parsing | `parse.rs` | what the AI programs print, turned into message parts |
| Files | `files.rs` | writes that never leave half a file, copies of damaged files |

`src-tauri/` holds the commands: thin functions that call the core off the UI thread. **Starting and stopping the AI programs stays in `src-tauri/src/engine`**, because it needs the app handle, permissions and Eye. It was Rust before and has no TypeScript twin.

## The contract

`core/vision-core/schema/ipc.json` is the only place where commands, events and their types are written down. This makes `src/lib/ipc.ts` and `core/vision-core/src/ipc.rs` from it:

```
cargo run --manifest-path core/Cargo.toml --bin gen_ipc
```

A core test fails when the files are not up to date, and an app test fails when a command of the schema is not registered.

Chats already had commands and events before the core existed. They keep their names, so the interface did not have to change:

| Asked for | In the app |
|---|---|
| `send`, `cancel` | `turn_start`, `turn_cancel` |
| `conversation_load` | `session_get` |
| `stream_delta` | `vc:turn` with `type: "text"`, `"thinking"` or `"tool"` |
| `stream_done`, `stream_error` | `vc:turn` with `type: "end"`; `message.status` is `done`, `cancelled` or `error` |
| `queue_updated`, `preset_changed` | `vc:queue`, `vc:presets` |
| `diff_result` | the answer of `diff_compute` |

## The switch

Settings, Updates, **Rust core** (`useRustCore`, on by default). It chooses who answers the queue, preset and diff commands: `vision-core`, or the TypeScript in `src/core/`. Both use the same files, and `src/lib/api.ts` is the only place that knows the difference.

Both must give the same answers to `core/fixtures/*.json`: `core/vision-core/tests/parity.rs` and `src/core/*.test.ts` read the same files. Change a rule by changing the fixture first. Remove `src/core/` only after one release with the switch on by default.

## Build and test

```
bun install --frozen-lockfile
cargo test   --manifest-path core/Cargo.toml
cargo clippy --manifest-path core/Cargo.toml --all-targets -- -D warnings
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test   --manifest-path src-tauri/Cargo.toml
bun test src
```

The app: `bun run tauri build`. It runs `bun run build` first (types, then `dist/`) and then `cargo build --release` in `src-tauri`, which puts `dist/` inside the program and links `vision-core` into it. The result is `target/release/conjunct.exe`. There is no separate core program to start or to find: the interface reaches it through Tauri's `invoke`.

`cargo build --release --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol` also works, but only after `bun run build`, and it names the program `conjunct.exe` as well. Without `custom-protocol` the program looks for the development server.

`cargo build --release --manifest-path core/Cargo.toml` builds the library alone.
