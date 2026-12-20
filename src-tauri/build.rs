fn main() {
    // tauri_build does not watch the icons that it embeds in the executable
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
