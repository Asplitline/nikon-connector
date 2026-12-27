use std::{env, process::Command};

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").unwrap() != "ios" {
        return;
    }
    let target = env::var("TARGET").unwrap();
    let simulator = target.ends_with("-sim") || target.starts_with("x86_64");
    let sdk = if simulator { "iphonesimulator" } else { "iphoneos" };
    let arch = if target.starts_with("x86_64") { "x86_64" } else { "arm64" };
    let suffix = if simulator { "-simulator" } else { "" };
    let out = env::var("OUT_DIR").unwrap();
    let object = format!("{out}/Remote.o");
    let triple = format!("{arch}-apple-ios13.0{suffix}");
    assert!(Command::new("xcrun")
        .args(["--sdk", sdk, "clang", "-target", &triple, "-fobjc-arc", "-c", "Remote.m", "-o", &object])
        .status().unwrap().success());
    assert!(Command::new("xcrun")
        .args(["ar", "rcs", &format!("{out}/libRemote.a"), &object])
        .status().unwrap().success());
    println!("cargo:rerun-if-changed=Remote.m");
    println!("cargo:rustc-link-search=native={out}");
    println!("cargo:rustc-link-lib=static=Remote");
    println!("cargo:rustc-link-lib=framework=CoreBluetooth");
}
