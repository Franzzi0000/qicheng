fn main() {
    // 本地补丁版（见 src/lib.rs）：非 MSVC 工具链不再链接 WebView2Loader.dll 导入库，
    // WebView2Loader 导出函数由项目内的 webview2_loader_shim.c 在运行时转发到内嵌释放的 DLL。
    // 因此这里只需保留原 crate 的 advapi32 系统库依赖，不再复制各架构的 DLL / LIB 文件。
    println!("cargo:rustc-link-lib=advapi32");
}