//! Ensures `frontend/dist` exists before rust-embed runs, so `cargo build`
//! never fails when the frontend has not been built yet. Only creates a
//! placeholder when the directory is entirely missing; a real frontend
//! build (or a partially-populated dist) is never touched.
use std::path::PathBuf;

fn main() {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|_| ".".into()));
    let dist = manifest_dir.join("frontend").join("dist");
    if !dist.exists() {
        let _ = std::fs::create_dir_all(&dist);
        let index = dist.join("index.html");
        if !index.exists() {
            let placeholder = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">\
<title>DSD</title></head><body><div id=\"root\">DSD frontend not built yet. \
Run the frontend build, or start the backend in dev mode.</div></body></html>";
            let _ = std::fs::write(&index, placeholder);
        }
    }
    println!("cargo:rerun-if-changed=frontend/dist");
}
