use std::path::PathBuf;
use std::process::Command;

fn main() {
    // Windows GNU 工具链下，桌面端不需要 cdylib 导出全部符号；禁用自动导出以避免 ld 导出序号溢出。
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu")
    {
        println!("cargo:rustc-link-arg-cdylib=-Wl,--exclude-all-symbols");

        // 编译 WebView2Loader 运行时转发垫片（纯 C，无额外依赖），直接作为目标文件链接进最终 exe。
        // 它提供与 WebView2Loader.dll 导入库同名的符号，避免 PE 导入表继续依赖外部 DLL。
        let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
        let shim_src = manifest_dir.join("src").join("webview2_loader_shim.c");
        let loader_dll = manifest_dir.join("resources").join("WebView2Loader.dll");
        let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
        let shim_obj = out_dir.join("webview2_loader_shim.o");
        let compiler = std::env::var("CC_x86_64_pc_windows_gnu")
            .or_else(|_| std::env::var("CC"))
            .unwrap_or_else(|_| "x86_64-w64-mingw32-gcc".to_string());

        let status = Command::new(&compiler)
            .arg("-O2")
            .arg("-c")
            .arg(&shim_src)
            .arg("-o")
            .arg(&shim_obj)
            .status()
            .unwrap_or_else(|e| panic!("无法启动 MinGW GCC({compiler}) 编译 WebView2 垫片：{e}"));
        assert!(
            status.success(),
            "编译 WebView2Loader 垫片失败（{compiler}）：{}",
            shim_src.display()
        );

        // bin 与 cdylib 都会链接该目标文件：cdylib 需要同样的符号解析，bin 才是最终 exe。
        println!("cargo:rustc-link-arg={}", shim_obj.display());
        println!("cargo:rerun-if-changed={}", shim_src.display());
        println!("cargo:rerun-if-changed={}", loader_dll.display());
    }
    tauri_build::build()
}