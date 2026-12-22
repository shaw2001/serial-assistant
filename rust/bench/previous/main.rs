#![cfg_attr(windows, windows_subsystem = "windows")]
#[cfg(windows)]
mod desktop;
#[cfg(windows)]
fn main() {
    if let Err(e) = desktop::run() {
        rfd::MessageDialog::new()
            .set_title("SerialAssistant")
            .set_description(format!("启动失败，请检查 WebView2 Runtime。\n{e}"))
            .show();
    }
}
#[cfg(not(windows))]
fn main() {
    eprintln!("Desktop UI requires Windows. Run cargo test for the portable core.")
}
