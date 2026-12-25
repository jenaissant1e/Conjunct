#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    // Started by an AI's program as its browser tool: no window then.
    if conjunct_lib::browser_tool() {
        return;
    }
    conjunct_lib::run()
}
