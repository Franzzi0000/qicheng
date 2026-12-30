# 起承（Qicheng）

本地优先的 AI 小说写作工作台：作者手写为主、AI 辅助为辅，支持 Windows 与 Android。

**当前版本：v0.13.2**

## 功能概览

### 写作
- 所见即所得编辑器（TipTap）：段落、小标题、加粗、斜体、引用、无序 / 有序列表、撤销 / 重做
- 分卷与章节管理、目录面板、章节标题编辑、自动保存、字数统计
- 一键排版（每段首行缩进、段间空一行）、本章 / 全书搜索替换、专注模式、字数目标、正文排版设置
- TXT / Markdown / DOCX 导出（整部作品或单章）
- 不强行区分短篇 / 长篇，按作品自由组织篇章与卷

### 作品中心
- 统一管理大纲、人物、世界观、灵感、资料、伏笔
- 本书灵感与全局灵感库、回收站、章节历史快照、自动滚动备份
- 章节伏笔管理：埋设 / 计划回收 / 实际回收章节关联、待回收与过期提醒
- 自定义书籍封面，人物角色定位与世界观分类支持自定义

### AI 辅助
- 支持 OpenAI 兼容 API 与本地 Ollama，多套 API 配置快速切换，同一配置下可切换具体模型
- 润色、续写、对话修改、按思路成文、无思路逐步引导、按本章剧情写章、AI 起名
- 内置提示词库、可自定义行文偏好规则、选区 AI 工具栏与结果预览面板

### 同步与界面
- 局域网多设备同步 v1：设备码 + 一次性同步码配对、UDP 自动发现、端到端加密双向合并
- 深色 / 浅色主题，宽屏左侧栏与可折叠图标栏，手机横屏全页面适配
- 本地 SQLite 存储，Windows 单文件 exe（内嵌 WebView2Loader），Android arm64 Release APK

## 下载

前往 [Releases](https://github.com/Franzzi0000/qicheng/releases/latest) 下载 **v0.13.2**：

| 文件 | 说明 |
| --- | --- |
| `qicheng-v0.13.2-windows-x64.exe` | Windows x64 单文件版，约 31 MB；双击运行，需要系统已有 WebView2 Runtime（Win11 通常自带） |
| `qicheng-v0.13.2-arm64-release.apk` | Android 7.0+ arm64 正式签名版，约 32 MB |
| `qicheng-v0.13.2-source.zip` | 源码压缩包（不含签名密钥） |
| `*.sha256` | 对应文件的 SHA256 校验值 |

> Android 旧 debug 包与 release 包签名不同，覆盖安装前需先卸载旧包（会清空应用本地数据，请先备份）。发布签名密钥 `android-signing/` 不纳入仓库，后续版本升级需使用同一密钥。

## 技术栈

Tauri 2（Rust）+ React 19 + TypeScript + Vite + TipTap + SQLite（`tauri-plugin-sql`）

## 本地构建

```powershell
# Windows 单文件 exe
.\tools\build-windows.ps1

# Android release APK（需准备 JDK 21、Android SDK/NDK 与 android-signing/keystore.properties）
.\tools\build-android.ps1
```

构建产物输出到 `dist/`。Android 发布签名配置不随仓库分发，请自行保管 `android-signing/qicheng-release.jks`。

## 字体许可

内置字体 Inter、JetBrains Mono、Noto Sans SC、Noto Serif SC 均采用 SIL Open Font License，许可文本见 `apps/app/public/licenses/`。