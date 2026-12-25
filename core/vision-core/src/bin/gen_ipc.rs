//! Writes src/ipc.rs here and src/lib/ipc.ts of the app from schema/ipc.json.
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let (s, root) = (vision_core::schema::read()?, std::path::Path::new(env!("CARGO_MANIFEST_DIR")));
    std::fs::write(root.join("src/ipc.rs"), s.rust())?;
    std::fs::write(root.join("../../src/lib/ipc.ts"), s.ts())?;
    Ok(())
}
