// VISION_PAYLOAD: the NSIS setup to carry. VISION_APP_EXE: the app it installs, for its exact size.
// Without them the window still builds, but says it carries no app.
use std::{env, fs, path::Path};
fn main() {
    for k in ["VISION_PAYLOAD", "VISION_APP_EXE"] { println!("cargo:rerun-if-env-changed={k}"); }
    let out = Path::new(&env::var("OUT_DIR").unwrap()).join("payload.bin");
    let size = match (env::var("VISION_PAYLOAD"), env::var("VISION_APP_EXE")) {
        (Ok(p), Ok(a)) => {
            println!("cargo:rerun-if-changed={p}");
            fs::copy(&p, &out).expect("VISION_PAYLOAD cannot be read");
            fs::metadata(&a).expect("VISION_APP_EXE cannot be read").len()
        }
        _ => { fs::write(&out, []).unwrap(); 0 }
    };
    println!("cargo:rustc-env=VISION_APP_SIZE={size}");
    tauri_build::build();
}
