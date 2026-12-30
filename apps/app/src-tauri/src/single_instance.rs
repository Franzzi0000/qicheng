//! 启动前的单实例保护（Windows 桌面端）。
//!
//! 背景：WebView2 把界面侧数据（主题、排版、模型配置、提示词库、行文偏好等 localStorage）
//! 存在 `%LOCALAPPDATA%\com.novelworkbench.app\EBWebView`。同一个用户数据目录同时只能被一个
//! WebView2 浏览器进程持有：如果旧版本的窗口还开着，再启动新版本时创建 WebView2 会失败并返回
//! HRESULT 0x800700AA（请求的资源在使用中），Tauri 在初始化阶段直接 panic / abort，
//! 表现为双击没反应或闪退（Windows 事件日志 BEX64 / 0xc0000409）。
//!
//! 这里在 Tauri 初始化之前先检查是否已有《起承》进程在运行：
//! - 已经有一个同版本窗口：不再创建新窗口，直接把已有窗口切到前台（等价单实例）；
//! - 已经有一个不同版本的窗口（例如旧版还没关）：切到那个窗口并弹窗说明，让用户先关掉它，
//!   避免第二个窗口去抢 WebView2 目录而崩溃；
//! - 同时在 `run()` 里挂 panic 钩子和错误处理，万一还有意外失败，至少给用户一个中文提示框，
//!   而不是静默闪退。

#[cfg(windows)]
mod imp {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use std::path::{Path, PathBuf};

    use windows_sys::Win32::Foundation::{CloseHandle, HWND, INVALID_HANDLE_VALUE, LPARAM};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible, MessageBoxW,
        SetForegroundWindow, ShowWindow, MB_ICONERROR, MB_ICONINFORMATION, MB_OK, MB_SETFOREGROUND,
        MB_TOPMOST, SW_RESTORE,
    };

    const APP_CAPTION: &str = "起承";

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn exe_path_of(pid: u32) -> Option<PathBuf> {
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return None;
            }
            let mut buf = vec![0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len);
            CloseHandle(handle);
            if ok == 0 || len == 0 {
                return None;
            }
            Some(PathBuf::from(OsString::from_wide(&buf[..len as usize])))
        }
    }

    fn file_name_lower(path: &Path) -> String {
        path.file_name()
            .map(|n| n.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default()
    }

    struct RunningInstance {
        pid: u32,
        path: PathBuf,
    }

    /// 查找是否已有《起承》/ 旧《小说工作台》进程在运行（任意版本，排除自己）。
    fn find_running_instance() -> Option<RunningInstance> {
        let self_pid = std::process::id();
        let self_path = std::env::current_exe().ok()?;
        let self_dir = self_path.parent().map(|p| p.to_path_buf());
        let self_name = file_name_lower(&self_path);

        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot.is_null() || snapshot == INVALID_HANDLE_VALUE {
                return None;
            }
            let mut entry = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            let mut found: Option<RunningInstance> = None;
            if Process32FirstW(snapshot, &mut entry) != 0 {
                loop {
                    let pid = entry.th32ProcessID;
                    if pid != 0 && pid != self_pid {
                        let name_len = entry
                            .szExeFile
                            .iter()
                            .position(|&c| c == 0)
                            .unwrap_or(entry.szExeFile.len());
                        let name = String::from_utf16_lossy(&entry.szExeFile[..name_len])
                            .to_ascii_lowercase();
                        // 发行包是 qicheng-*.exe（兼容旧名 novel-workbench-*.exe）；开发构建（app.exe）只在同目录下算同一应用
                        let is_release_exe = (name.starts_with("qicheng") || name.starts_with("novel-workbench"))
                            && name.ends_with(".exe");
                        let is_dev_exe = name == self_name && name == "app.exe";
                        if is_release_exe || is_dev_exe {
                            if let Some(path) = exe_path_of(pid) {
                                let same_dir = match (path.parent(), self_dir.as_deref()) {
                                    (Some(a), Some(b)) => {
                                        a.to_string_lossy().to_lowercase()
                                            == b.to_string_lossy().to_lowercase()
                                    }
                                    _ => false,
                                };
                                if is_release_exe || same_dir {
                                    found = Some(RunningInstance { pid, path });
                                    break;
                                }
                            }
                        }
                    }
                    if Process32NextW(snapshot, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snapshot);
            found
        }
    }

    /// 把指定进程的主窗口恢复并切到前台。
    fn focus_main_window(pid: u32) -> bool {
        struct Context {
            pid: u32,
            hwnd: HWND,
        }

        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> i32 {
            let ctx = unsafe { &mut *(lparam as *mut Context) };
            let mut owner = 0u32;
            unsafe { GetWindowThreadProcessId(hwnd, &mut owner) };
            if owner == ctx.pid && unsafe { IsWindowVisible(hwnd) } != 0 {
                let mut title = [0u16; 256];
                let len = unsafe { GetWindowTextW(hwnd, title.as_mut_ptr(), title.len() as i32) };
                if len > 0 {
                    ctx.hwnd = hwnd;
                    return 0; // 找到带标题的可见窗口，停止枚举
                }
            }
            1
        }

        let mut ctx = Context {
            pid,
            hwnd: std::ptr::null_mut(),
        };
        unsafe {
            EnumWindows(Some(enum_proc), &mut ctx as *mut Context as LPARAM);
            if ctx.hwnd.is_null() {
                return false;
            }
            ShowWindow(ctx.hwnd, SW_RESTORE);
            SetForegroundWindow(ctx.hwnd) != 0
        }
    }

    fn message_box(text: &str, icon: u32, topmost: bool) {
        let body = to_wide(text);
        let caption = to_wide(APP_CAPTION);
        let style = MB_OK | icon | MB_SETFOREGROUND | if topmost { MB_TOPMOST } else { 0 };
        unsafe {
            MessageBoxW(std::ptr::null_mut(), body.as_ptr(), caption.as_ptr(), style);
        }
    }

    /// 是否已有同应用实例在运行。发现时切到已有窗口 / 弹窗说明，并返回 true；
    /// 调用方拿到 true 后应立刻退出当前进程，不要再初始化 Tauri / WebView2。
    pub fn guard_existing_instance() -> bool {
        let Some(existing) = find_running_instance() else {
            return false;
        };
        let self_path = std::env::current_exe().unwrap_or_default();
        let same_build = existing.path.to_string_lossy().to_lowercase()
            == self_path.to_string_lossy().to_lowercase();

        let _ = focus_main_window(existing.pid);

        if !same_build {
            let name = existing
                .path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "未知版本".to_string());
            let text = format!(
                "《{APP_CAPTION}》已经有一个窗口在运行：\n{name}\n\n\
                 同一个应用同时只能打开一个窗口：新旧两个窗口会共用同一份界面数据，第二个窗口直接打开会闪退。\n\n\
                 已经帮你切到正在运行的那个窗口。请先关闭它，再重新打开当前版本。"
            );
            message_box(&text, MB_ICONINFORMATION, true);
        }
        true
    }

    /// 启动失败 / 崩溃时的兜底提示，让用户看到中文原因而不是静默闪退。
    pub fn report_startup_failure(message: &str) {
        let brief = message.lines().take(3).collect::<Vec<_>>().join("\n");
        let text = format!(
            "《{APP_CAPTION}》启动失败，即将退出。\n\n\
             技术信息：\n{brief}\n\n\
             常见原因与处理：\n\
             1. 已有另一个《{APP_CAPTION}》窗口在运行（可能是旧版本），请先关闭它再重新打开；\n\
             2. 系统的 WebView2 运行库异常，可尝试重启电脑后再打开。"
        );
        message_box(&text, MB_ICONERROR, true);
    }

    /// 安装 panic 钩子：release 配置 panic = abort，默认会直接闪退，这里先弹个提示框再退出。
    pub fn install_panic_hook() {
        let default_hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            default_hook(info);
            let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
                s.to_string()
            } else if let Some(s) = info.payload().downcast_ref::<String>() {
                s.clone()
            } else {
                String::new()
            };
            let mut message = payload;
            if let Some(loc) = info.location() {
                message.push_str(&format!("\n位置：{}:{}", loc.file(), loc.line()));
            }
            report_startup_failure(&message);
        }));
    }
}

#[cfg(windows)]
pub use imp::{guard_existing_instance, install_panic_hook, report_startup_failure};

#[cfg(not(windows))]
pub fn guard_existing_instance() -> bool {
    false
}

#[cfg(not(windows))]
pub fn install_panic_hook() {}

#[cfg(not(windows))]
pub fn report_startup_failure(message: &str) {
    eprintln!("启动失败：{message}");
}