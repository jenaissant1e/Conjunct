//! Conjunct without a window. Everything here is plain, blocking Rust with no Tauri in it: the app calls it from
//! its background threads, and the tests run it directly.
pub mod diff;
pub mod files;
pub mod ipc;
pub mod model;
pub mod parse;
pub mod presets;
pub mod queue;
pub mod schema;
pub mod sessions;
