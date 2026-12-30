package com.novelworkbench.app

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Log
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updateLayoutParams
import org.json.JSONObject
import java.io.File

class MainActivity : TauriActivity() {
  private var imeVisible = false
  private var webViewRef: WebView? = null
  private var multicastLock: WifiManager.MulticastLock? = null
  private var backupPicker: ActivityResultLauncher<Array<String>>? = null
  private val blurActiveFieldJs =
    "(function(){var el=document.activeElement;" +
      "if(el&&(el.tagName==='INPUT'||el.tagName==='TEXTAREA')){el.blur();}})();"
  private val handleBackJs =
    "(function(){try{return !!(window.__nwHandleBack&&window.__nwHandleBack());}" +
      "catch(e){return false;}})();"

  private fun saveToDownloads(filename: String, content: String, mime: String, chooserTitle: String): String {
    return try {
      val safeName = filename.replace(Regex("[\\\\/:*?\"<>|]"), "_")
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val values = ContentValues().apply {
          put(MediaStore.Downloads.DISPLAY_NAME, safeName)
          put(MediaStore.Downloads.MIME_TYPE, mime)
          put(
            MediaStore.Downloads.RELATIVE_PATH,
            Environment.DIRECTORY_DOWNLOADS + "/起承",
          )
        }
        val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
          ?: return ""
        contentResolver.openOutputStream(uri)?.use { out ->
          out.write(content.toByteArray(Charsets.UTF_8))
        } ?: return ""
        "下载/起承/$safeName"
      } else {
        val dir = File(cacheDir, "backups").apply { mkdirs() }
        val file = File(dir, safeName)
        file.writeText(content, Charsets.UTF_8)
        val uri = FileProvider.getUriForFile(
          this@MainActivity,
          "${packageName}.fileprovider",
          file,
        )
        val send = Intent(Intent.ACTION_SEND).apply {
          type = mime
          putExtra(Intent.EXTRA_STREAM, uri)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        runOnUiThread {
          startActivity(Intent.createChooser(send, chooserTitle))
        }
        "文件已生成，请在分享面板中保存"
      }
    } catch (e: Exception) {
      Log.e("Qicheng", "export file failed", e)
      ""
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // 默认深色：状态栏 / 导航栏透明，图标使用浅色
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
    val bg = Color.parseColor("#111418")
    window.setBackgroundDrawable(ColorDrawable(bg))
    window.decorView.setBackgroundColor(bg)

    // 局域网同步：部分手机的 Wi-Fi 驱动默认过滤广播/组播包，
    // 持有 MulticastLock 才能稳定收到 UDP 发现请求与应答。
    try {
      val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
      multicastLock = wifi.createMulticastLock("qicheng-lan-sync").apply {
        setReferenceCounted(false)
        acquire()
      }
    } catch (e: Exception) {
      Log.w("Qicheng", "acquire multicast lock failed", e)
    }

    // 导入备份：系统文件选择器，选完后把 JSON 文本回传给前端校验
    backupPicker = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
      if (uri == null) {
        deliverBackupPicked("")
        return@registerForActivityResult
      }
      Thread {
        val text = try {
          contentResolver.openInputStream(uri)?.use { input ->
            input.bufferedReader(Charsets.UTF_8).readText()
          } ?: ""
        } catch (e: Exception) {
          Log.e("Qicheng", "read backup failed", e)
          ""
        }
        deliverBackupPicked(text)
      }.start()
    }

    // 系统返回手势 / 返回键：先交给前端按页面栈处理（关弹层、回书架、退出设置等），
    // 前端没有可回退的页面时才交给系统退出应用。
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val wv = webViewRef
        if (wv == null) {
          isEnabled = false
          onBackPressedDispatcher.onBackPressed()
          isEnabled = true
          return
        }
        wv.evaluateJavascript(handleBackJs) { result ->
          if (result != "true") {
            isEnabled = false
            onBackPressedDispatcher.onBackPressed()
            isEnabled = true
          }
        }
      }
    })
  }

  private fun deliverBackupPicked(text: String) {
    val wv = webViewRef ?: return
    val quoted = JSONObject.quote(text)
    wv.post {
      wv.evaluateJavascript(
        "window.__nwBackupPicked&&window.__nwBackupPicked($quoted);",
        null,
      )
    }
  }

  /**
   * 取消沉浸全屏后，状态栏与导航栏保持系统默认显示，WebView 按系统栏安全区排布：
   * - 顶部按状态栏 + 挖孔高度让位，页面内容从状态栏下方开始，不再与时间/电量图标重叠；
   * - 左右按导航栏 / 挖孔让位（横屏三键导航可能在侧边）；
   * - 底部只给三键导航栏（tappableElement）和挖孔让位；手势导航底部不额外留白，
   *   侧栏底栏与编辑器工具栏直接贴到屏幕底边；
   * - 键盘弹出时按 IME 高度让位，底部工具栏和输入框待在键盘上方。
   */
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = webView
    webView.setBackgroundColor(Color.parseColor("#111418"))
    webView.addJavascriptInterface(object {
      @JavascriptInterface
      fun setLightTheme(light: Boolean) {
        runOnUiThread {
          val style = if (light) {
            SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
          } else {
            SystemBarStyle.dark(Color.TRANSPARENT)
          }
          enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
          val bg = Color.parseColor(if (light) "#f4f6f9" else "#111418")
          window.setBackgroundDrawable(ColorDrawable(bg))
          window.decorView.setBackgroundColor(bg)
          webView.setBackgroundColor(bg)
        }
      }
    }, "AndroidTheme")
    webView.addJavascriptInterface(object {
      @JavascriptInterface
      fun exportBackup(filename: String, content: String): String {
        return saveToDownloads(filename, content, "application/json", "保存或分享备份")
      }

      @JavascriptInterface
      fun exportFile(filename: String, content: String, mime: String): String {
        return saveToDownloads(filename, content, mime, "保存或分享文件")
      }

      @JavascriptInterface
      fun pickBackup() {
        runOnUiThread {
          try {
            val picker = backupPicker
            if (picker == null) {
              deliverBackupPicked("")
            } else {
              picker.launch(arrayOf("*/*"))
            }
          } catch (e: Exception) {
            Log.e("Qicheng", "pick backup failed", e)
            deliverBackupPicked("")
          }
        }
      }
    }, "AndroidBackup")
    webView.addJavascriptInterface(object {
      @JavascriptInterface
      fun requestLocalNetworkPermission() {
        // Android 16（API 36）起访问局域网属于运行时权限；
        // 更低版本系统没有此权限，调用后直接返回。
        if (Build.VERSION.SDK_INT >= 36) {
          val perm = "android.permission.ACCESS_LOCAL_NETWORK"
          if (checkSelfPermission(perm) != PackageManager.PERMISSION_GRANTED) {
            runOnUiThread {
              try {
                requestPermissions(arrayOf(perm), 4701)
              } catch (e: Exception) {
                Log.w("Qicheng", "request local network permission failed", e)
              }
            }
          }
        }
      }
    }, "AndroidLanSync")
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val cutout = insets.getInsets(WindowInsetsCompat.Type.displayCutout())
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val tappableBottom = insets.getInsets(WindowInsetsCompat.Type.tappableElement()).bottom
      val imeBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      val nowImeVisible = imeBottom > 0
      view.updateLayoutParams<ViewGroup.MarginLayoutParams> {
        leftMargin = maxOf(bars.left, cutout.left)
        rightMargin = maxOf(bars.right, cutout.right)
        topMargin = maxOf(bars.top, cutout.top)
        bottomMargin = if (nowImeVisible) imeBottom else maxOf(tappableBottom, cutout.bottom)
      }
      // 用户按返回键收起键盘后，WebView 仍会保留输入框焦点，
      // 再点题材等按钮会误把输入法重新唤起；这里在键盘收起时主动失焦。
      if (imeVisible && !nowImeVisible) {
        webView.evaluateJavascript(blurActiveFieldJs, null)
      }
      imeVisible = nowImeVisible
      insets
    }
    ViewCompat.requestApplyInsets(webView)
  }

  override fun onDestroy() {
    try {
      multicastLock?.let { if (it.isHeld) it.release() }
    } catch (e: Exception) {
      Log.w("Qicheng", "release multicast lock failed", e)
    }
    multicastLock = null
    super.onDestroy()
  }
}