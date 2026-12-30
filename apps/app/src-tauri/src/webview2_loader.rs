//! Windows 桌面端内置 WebView2Loader.dll，实现单文件 exe 分发。
//!
//! Windows GNU 工具链默认把 `WebView2Loader.dll` 写进 exe 导入表，必须与 exe 放在同一目录。
//! 这里把 DLL 作为字节数组编译进 exe，启动时释放到当前用户的 LocalAppData 独立目录并用
//! `LoadLibraryW` 预先加载；同时链接 `webview2_loader_shim.c` 提供的同名转发函数，接管
//! `webview2-com-sys` 发出的调用。这样下载单个 exe 即可直接运行，不再需要旁边放扩展文件。

#[cfg(all(windows, target_env = "gnu"))]
mod imp {
    use std::os::windows::ffi::OsStrExt;
    use std::path::PathBuf;

    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::System::LibraryLoader::LoadLibraryW;

    const LOADER_DLL: &[u8] = include_bytes!("../resources/WebView2Loader.dll");
    const LOADER_FILE_NAME: &str = "WebView2Loader.dll";

    fn loader_dir() -> PathBuf {
        let base = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        base.join("com.novelworkbench.app")
            .join("WebView2Loader")
            .join(env!("CARGO_PKG_VERSION"))
    }

    /// 释放内置 WebView2Loader.dll 并加载到当前进程；失败时返回中文可读错误。
    pub fn prepare() -> Result<(), String> {
        let dir = loader_dir();
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("无法创建 WebView2 组件目录 {}：{e}", dir.display()))?;
        let path = dir.join(LOADER_FILE_NAME);

        let needs_write = match std::fs::metadata(&path) {
            Ok(meta) => meta.len() != LOADER_DLL.len() as u64,
            Err(_) => true,
        };
        if needs_write {
            std::fs::write(&path, LOADER_DLL)
                .map_err(|e| format!("无法释放内置 WebView2 组件 {}：{e}", path.display()))?;
        }

        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let module = unsafe { LoadLibraryW(wide.as_ptr()) };
        if module.is_null() {
            let code = unsafe { GetLastError() };
            return Err(format!(
                "无法加载内置 WebView2 组件 {}（错误码 {code}）",
                path.display()
            ));
        }
        // 模块随进程存活，句柄保持加载状态即可，无需 FreeLibrary。
        Ok(())
    }
}

#[cfg(not(all(windows, target_env = "gnu")))]
mod imp {
    pub fn prepare() -> Result<(), String> {
        Ok(())
    }
}

pub use imp::prepare;