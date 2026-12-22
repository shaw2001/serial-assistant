fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap() != "windows" {
        return;
    }
    for f in ["app.rc", "app.manifest", "../assets/icon/icon.ico"] {
        println!("cargo:rerun-if-changed={f}")
    }
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    let msvc = std::env::var("CARGO_CFG_TARGET_ENV").unwrap() == "msvc";
    let path = out.join(if msvc { "app.res" } else { "app.o" });
    let status = if msvc {
        std::process::Command::new("rc.exe")
            .arg("/nologo")
            .arg("/fo")
            .arg(&path)
            .arg("app.rc")
            .status()
    } else {
        std::process::Command::new("x86_64-w64-mingw32-windres")
            .args(["app.rc", "-O", "coff", "-o"])
            .arg(&path)
            .status()
    };
    assert!(
        status
            .expect("Windows resource compiler required")
            .success()
    );
    println!(
        "cargo:rustc-link-arg-bin=serial-assistant={}",
        path.display()
    );
}
