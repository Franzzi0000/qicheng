/*
 * Windows GNU 工具链接入垫片：把 WebView2Loader.dll 从“导入表硬依赖”改为“运行时加载”。
 *
 * 背景：webview2-com-sys 在非 MSVC 工具链下会链接 WebView2Loader.dll 的导入库，导致 exe
 * 必须和 DLL 放在同一目录。这里提供同名导出函数，调用时再转发到已经由 Rust 启动代码通过
 * LoadLibraryW 从应用数据目录加载好的 WebView2Loader.dll；导入库中的同名符号因此不会被链接器拉入，
 * 产物 exe 不再在 PE 导入表里依赖 WebView2Loader.dll，实现真正的单文件分发。
 */
#include <windows.h>
#include <objbase.h>

#ifndef E_FAIL
#define E_FAIL ((HRESULT)0x80004005L)
#endif

static HMODULE qc_webview2_loader_module(void) {
    HMODULE module = GetModuleHandleW(L"WebView2Loader.dll");
    if (module == NULL) {
        module = LoadLibraryW(L"WebView2Loader.dll");
    }
    return module;
}

typedef HRESULT(__stdcall* qc_CompareBrowserVersions_fn)(LPCWSTR, LPCWSTR, int*);
typedef HRESULT(__stdcall* qc_CreateCoreWebView2Environment_fn)(void*);
typedef HRESULT(__stdcall* qc_CreateCoreWebView2EnvironmentWithOptions_fn)(LPCWSTR, LPCWSTR, void*, void*);
typedef HRESULT(__stdcall* qc_GetAvailableCoreWebView2BrowserVersionString_fn)(LPCWSTR, LPWSTR*);
typedef HRESULT(__stdcall* qc_GetAvailableCoreWebView2BrowserVersionStringWithOptions_fn)(LPCWSTR, void*, LPWSTR*);

HRESULT __stdcall CompareBrowserVersions(LPCWSTR version1, LPCWSTR version2, int* result) {
    HMODULE module = qc_webview2_loader_module();
    if (module == NULL) return E_FAIL;
    qc_CompareBrowserVersions_fn fn =
        (qc_CompareBrowserVersions_fn)GetProcAddress(module, "CompareBrowserVersions");
    if (fn == NULL) return E_FAIL;
    return fn(version1, version2, result);
}

HRESULT __stdcall CreateCoreWebView2Environment(void* environment_created_handler) {
    HMODULE module = qc_webview2_loader_module();
    if (module == NULL) return E_FAIL;
    qc_CreateCoreWebView2Environment_fn fn =
        (qc_CreateCoreWebView2Environment_fn)GetProcAddress(module, "CreateCoreWebView2Environment");
    if (fn == NULL) return E_FAIL;
    return fn(environment_created_handler);
}

HRESULT __stdcall CreateCoreWebView2EnvironmentWithOptions(
    LPCWSTR browser_executable_folder,
    LPCWSTR user_data_folder,
    void* environment_options,
    void* environment_created_handler) {
    HMODULE module = qc_webview2_loader_module();
    if (module == NULL) return E_FAIL;
    qc_CreateCoreWebView2EnvironmentWithOptions_fn fn =
        (qc_CreateCoreWebView2EnvironmentWithOptions_fn)GetProcAddress(
            module, "CreateCoreWebView2EnvironmentWithOptions");
    if (fn == NULL) return E_FAIL;
    return fn(browser_executable_folder, user_data_folder, environment_options, environment_created_handler);
}

HRESULT __stdcall GetAvailableCoreWebView2BrowserVersionString(
    LPCWSTR browser_executable_folder,
    LPWSTR* version_info) {
    HMODULE module = qc_webview2_loader_module();
    if (module == NULL) return E_FAIL;
    qc_GetAvailableCoreWebView2BrowserVersionString_fn fn =
        (qc_GetAvailableCoreWebView2BrowserVersionString_fn)GetProcAddress(
            module, "GetAvailableCoreWebView2BrowserVersionString");
    if (fn == NULL) return E_FAIL;
    return fn(browser_executable_folder, version_info);
}

HRESULT __stdcall GetAvailableCoreWebView2BrowserVersionStringWithOptions(
    LPCWSTR browser_executable_folder,
    void* environment_options,
    LPWSTR* version_info) {
    HMODULE module = qc_webview2_loader_module();
    if (module == NULL) return E_FAIL;
    qc_GetAvailableCoreWebView2BrowserVersionStringWithOptions_fn fn =
        (qc_GetAvailableCoreWebView2BrowserVersionStringWithOptions_fn)GetProcAddress(
            module, "GetAvailableCoreWebView2BrowserVersionStringWithOptions");
    if (fn == NULL) return E_FAIL;
    return fn(browser_executable_folder, environment_options, version_info);
}