import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Paragraph from "@tiptap/extension-paragraph";
import { TextSelection } from "@tiptap/pm/state";
import { DOMParser as PMDOMParser, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { findDocMatches } from "./editorTools";
import { countWords } from "./db";
import { useAndroidBack } from "./backNav";
import { useSwipeDismiss } from "./useSwipeDismiss";
import {
  getActiveProfile,
  getProfileLabel,
  getProfileMissingFields,
  isModelConfigured,
  isProfileConfigured,
  getProfileModelName,
  loadModelSettings,
  saveModelSettings,
  subscribeModelSettings,
  withProfileModel,
  type ModelSettings,
} from "./modelConfig";
import { cancelChatCompletion, chatCompletionStream } from "./modelClient";
import ModelPickerSheet from "./ModelPickerSheet";
import LintHitsNotice from "./LintHitsNotice";
import {
  buildAiMessages,
  buildChatMessages,
  buildPreferenceRepairMessages,
  cleanAiText,
  type AiWritingContext,
} from "./aiWriting";
import { checkAiResult, buildConstraintInstruction, type AiResultCheck } from "./aiResultCheck";
import { loadTypography, subscribeTypography } from "./editorPrefs";
import { loadPromptLibrary, type PromptItem } from "./promptLibrary";
import type { WorkAsset } from "./db";
import {
  buildConsistencyMessages,
  buildDeAiMessages,
  buildDeAiRepairMessages,
  formatAssetsForPrompt,
  getSkill,
  parseConsistencyResult,
  selectAssetsForText,
  SKILLS,
  type ConsistencyResult,
  type SkillDef,
  type SkillId,
} from "./skills";
import {
  formatLintHits,
  lintTotal,
  shouldRepairAfterLint,
  type LintHit,
} from "./textLint";
import {
  buildStyleGuide,
  countDetectableStyleRules,
  lintStylePreferences,
  loadStyleRules,
  type StyleRule,
} from "./stylePreferences";

export type EditorChange = {
  html: string;
  plainText: string;
  wordCount: number;
};

type ToolbarButtonProps = {
  label: string;
  title: string;
  active?: boolean;
  disabled?: boolean;
  wide?: boolean;
  onClick: () => void;
};

function ToolbarButton({ label, title, active, disabled, wide, onClick }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      className={`tool-btn ${active ? "on" : ""} ${wide ? "wide" : ""}`}
      title={title}
      aria-label={title}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

const PUNCTUATION: { mark: string; title: string; back?: number }[] = [
  { mark: "，", title: "逗号" },
  { mark: "。", title: "句号" },
  { mark: "？", title: "问号" },
  { mark: "！", title: "感叹号" },
  { mark: "、", title: "顿号" },
  { mark: "；", title: "分号" },
  { mark: "：", title: "冒号" },
  { mark: "“”", title: "双引号", back: 1 },
  { mark: "‘’", title: "单引号", back: 1 },
  { mark: "（）", title: "圆括号", back: 1 },
  { mark: "《》", title: "书名号", back: 1 },
  { mark: "……", title: "省略号" },
  { mark: "——", title: "破折号" },
];

const MAX_SELECTION_CHARS = 6000;
const NO_MODEL_MESSAGE =
  "尚未配置模型。请返回书架，进入「设置 → AI 与模型」填写服务地址、API Key（如需要）和模型名，并测试连接。";

type AiSnapshot = {
  from: number;
  to: number;
  sourceText: string;
  context: AiWritingContext;
};

type HeldSelection = {
  from: number;
  to: number;
  text: string;
};

const TypesetParagraph = Paragraph.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      typeset: {
        default: null,
        parseHTML: (element) =>
          element.getAttribute("data-typeset") === "1" ? "1" : null,
        renderHTML: (attributes) =>
          attributes.typeset === "1" ? { "data-typeset": "1" } : {},
      },
    };
  },
});

const BLANK_TEXT_RE = /^[\s\u3000\u00A0]*$/;
const EDGE_SPACE_START_RE = /^[\s\u3000\u00A0]+/;
const EDGE_SPACE_END_RE = /[\s\u3000\u00A0]+$/;

function trimPmInlineNodes(
  nodes: ProseMirrorNode[],
  createText: (text: string, marks: ProseMirrorNode["marks"]) => ProseMirrorNode,
): ProseMirrorNode[] {
  const out = nodes.slice();
  while (out.length) {
    const first = out[0];
    if (!first.isText) break;
    const text = first.text ?? "";
    const stripped = text.replace(EDGE_SPACE_START_RE, "");
    if (!stripped) {
      out.shift();
      continue;
    }
    if (stripped !== text) out[0] = createText(stripped, first.marks);
    break;
  }
  while (out.length) {
    const last = out[out.length - 1];
    if (!last.isText) break;
    const text = last.text ?? "";
    const stripped = text.replace(EDGE_SPACE_END_RE, "");
    if (!stripped) {
      out.pop();
      continue;
    }
    if (stripped !== text) out[out.length - 1] = createText(stripped, last.marks);
    break;
  }
  return out;
}

export type SearchJump = {
  id: number;
  query: string;
  caseSensitive: boolean;
  matchIndex: number;
};

export type ChapterEditorHandle = {
  getHtml: () => string;
  applyTypeset: () => { paragraphs: number; removedBlank: number; changed: boolean };
  replaceAll: (query: string, replacement: string, caseSensitive: boolean) => number;
  replaceOne: (query: string, replacement: string, caseSensitive: boolean, matchIndex: number) => number;
  countMatches: (query: string, caseSensitive: boolean) => number;
  dismissSelection: () => void;
  appendContent: (html: string) => boolean;
  replaceContent: (html: string) => boolean;
};

function buildHeldSelectionDecorations(
  doc: ProseMirrorNode,
  from: number,
  to: number,
): Decoration[] {
  const decorations: Decoration[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText) return;
    const start = Math.max(from, pos);
    const end = Math.min(to, pos + node.nodeSize);
    if (end > start) {
      decorations.push(
        Decoration.inline(start, end, { class: "prose-held-selection" }),
      );
    }
  });
  return decorations;
}

type ChapterEditorProps = {
  header?: ReactNode;
  initialContent: string;
  onChange: (change: EditorChange) => void;
  workTitle?: string;
  chapterTitle?: string;
  workAssets?: WorkAsset[];
  /** 用于记录该章的光标与滚动位置；不传时不做跨章恢复。 */
  memoryKey?: string;
  onToast?: (message: string) => void;
  searchJump?: SearchJump | null;
  onSearchJumpConsumed?: () => void;
  /** 覆盖性写入（AI 结果应用）前同步触发，用于自动保存历史快照。 */
  onBeforeOverwrite?: () => void;
  /** 编辑器被其他页面（目录 / 伏笔 / 作品中心 / 工具页）覆盖时为 true：清掉选区与 AI 面板。 */
  suspended?: boolean;
};

type AiRunState = AiSnapshot & {
  id: number;
  prompt: PromptItem;
  phase: "generate" | "repair";
  status: "loading" | "done" | "error";
  result: string;
  /** “按偏好再修”前的上一版结果，用于版本对照与一键采用。 */
  previousResult?: string;
  thinking: string;
  modelNote: string;
  error: string;
  lintHits: LintHit[];
  /** 润色 / 纠错 / 去AI味结果的字数与新增内容校验；续写类动作不做校验。 */
  resultCheck: AiResultCheck | null;
};

/** 跨章节切换时保留每章的光标位置与滚动位置（同一编辑会话内）。 */
type EditorMemory = { from: number; to: number; scrollTop: number };
const editorMemory = new Map<string, EditorMemory>();

type ChatTurn = {
  id: number;
  instruction: string;
  status: "streaming" | "done" | "error";
  result: string;
  thinking: string;
  modelNote: string;
  error: string;
  lintHits: LintHit[];
};

type ChatState = AiSnapshot & {
  turns: ChatTurn[];
  input: string;
};

type SkillStage = {
  label: string;
  status: "pending" | "active" | "done" | "skipped" | "error";
  detail?: string;
};

type SkillRunState = AiSnapshot & {
  id: number;
  skill: SkillDef;
  status: "loading" | "done" | "error";
  stages: SkillStage[];
  result: string;
  report: ConsistencyResult | null;
  thinking: string;
  modelNote: string;
  streamedChars: number;
  error: string;
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 单行文本保持行内插入；多行或空行分隔的文本转成段落。 */
function aiTextToHtml(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized.includes("\n")) return escapeHtml(normalized);
  const paragraphs = normalized
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  return paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("");
}

function visibleCharCount(text: string): number {
  return text.replace(/\s+/g, "").length;
}

const ChapterEditor = forwardRef<ChapterEditorHandle, ChapterEditorProps>(function ChapterEditor(
  {
    header,
    initialContent,
    onChange,
    workTitle = "",
    chapterTitle = "",
    workAssets = [],
    memoryKey,
    onToast,
    onBeforeOverwrite,
    searchJump = null,
    onSearchJumpConsumed,
    suspended = false,
  }: ChapterEditorProps,
  ref,
) {
  const [rev, setRev] = useState(0);
  const [prompts] = useState<PromptItem[]>(() => loadPromptLibrary());
  const [styleRules] = useState<StyleRule[]>(() => loadStyleRules());
  const styleGuide = useMemo(() => buildStyleGuide(styleRules), [styleRules]);
  const detectableRuleCount = useMemo(() => countDetectableStyleRules(styleRules), [styleRules]);
  const [aiState, setAiState] = useState<AiRunState | null>(null);
  const [chatState, setChatState] = useState<ChatState | null>(null);
  const [skillState, setSkillState] = useState<SkillRunState | null>(null);
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [moreAiOpen, setMoreAiOpen] = useState(false);
  const [modelSettings, setModelSettings] = useState<ModelSettings>(() => loadModelSettings());

  useEffect(() => subscribeModelSettings(() => setModelSettings(loadModelSettings())), []);
  // 打开模型 / 技能弹层时会清掉系统原生选区（避免手柄和浮动菜单盖住弹层），
  // 这里保留一份逻辑选区，用于底部预览框、自绘高亮以及继续执行 AI 动作。
  const [heldSelection, setHeldSelection] = useState<HeldSelection | null>(null);
  const [selectionPreviewExpanded, setSelectionPreviewExpanded] = useState(false);
  const heldSelectionRef = useRef<HeldSelection | null>(null);
  const typewriterRef = useRef(loadTypography().typewriter);
  useEffect(
    () =>
      subscribeTypography(() => {
        typewriterRef.current = loadTypography().typewriter;
      }),
    [],
  );
  const searchRangesRef = useRef<{ from: number; to: number; active: boolean }[]>([]);
  const editorInstanceRef = useRef<ReturnType<typeof useEditor> | null>(null);
  const onSearchJumpConsumedRef = useRef(onSearchJumpConsumed);
  onSearchJumpConsumedRef.current = onSearchJumpConsumed;
  const aiRunRef = useRef(0);
  const activeRequestIdRef = useRef<string | null>(null);
  const streamSeqRef = useRef(0);
  const chatTurnSeqRef = useRef(0);
  const resultRef = useRef<HTMLDivElement | null>(null);
  const thinkingRef = useRef<HTMLDivElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const moreAiSheetRef = useRef<HTMLDivElement | null>(null);
  const toolbarDragRef = useRef<{ pointerId: number; startX: number; startScroll: number; moved: boolean } | null>(null);
  const suppressToolbarClickRef = useRef(false);
  const { dragY: moreAiDragY, dragging: moreAiDragging } = useSwipeDismiss(
    moreAiSheetRef,
    moreAiOpen,
    () => setMoreAiOpen(false),
    ".ai-more-list",
  );

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          heading: { levels: [1, 2, 3] },
          paragraph: false,
        }),
        TypesetParagraph,
      ],
      content: initialContent || "",
      editorProps: {
        attributes: {
          class: "prose-editor",
          spellcheck: "false",
        },
        decorations: (state) => {
          const decorations: Decoration[] = [];
          const held = heldSelectionRef.current;
          if (
            held &&
            held.from >= 0 &&
            held.from < held.to &&
            held.to <= state.doc.content.size
          ) {
            decorations.push(...buildHeldSelectionDecorations(state.doc, held.from, held.to));
          }
          for (const range of searchRangesRef.current) {
            if (range.from < 0 || range.from >= range.to || range.to > state.doc.content.size) {
              continue;
            }
            decorations.push(
              Decoration.inline(range.from, range.to, {
                class: range.active ? "prose-search-hit is-current" : "prose-search-hit",
              }),
            );
          }
          return decorations.length ? DecorationSet.create(state.doc, decorations) : null;
        },
      },
      onUpdate: ({ editor: ed }) => {
        const plainText = ed.state.doc.textContent;
        onChangeRef.current({
          html: ed.getHTML(),
          plainText,
          wordCount: countWords(plainText),
        });
        rememberEditorPosition();
      },
      onTransaction: ({ transaction }) => {
        if (heldSelectionRef.current && (transaction.docChanged || transaction.selectionSet)) {
          heldSelectionRef.current = null;
          setHeldSelection(null);
          setSelectionPreviewExpanded(false);
        }
        if (transaction.docChanged && searchRangesRef.current.length) {
          searchRangesRef.current = [];
          queueMicrotask(() => refreshEditorDecorations());
        }
        if (transaction.selectionSet) rememberEditorPosition();
        if (transaction.docChanged || transaction.selectionSet) keepCaretCentered();
        setRev((v) => (v + 1) % 100000);
      },
    },
    [],
  );
  editorInstanceRef.current = editor;

  function rememberEditorPosition() {
    if (!memoryKey) return;
    const ed = editorInstanceRef.current;
    if (!ed || ed.isDestroyed) return;
    const scrollEl = ed.view.dom.closest(".editor-scroll");
    const sel = ed.state.selection;
    editorMemory.set(memoryKey, {
      from: sel.from,
      to: sel.to,
      scrollTop: scrollEl instanceof HTMLElement ? scrollEl.scrollTop : 0,
    });
  }

  /** 打字机滚动：光标所在行保持在可视区域约 40% 高度处。 */
  function keepCaretCentered() {
    if (!typewriterRef.current) return;
    const ed = editorInstanceRef.current;
    if (!ed || ed.isDestroyed) return;
    const sel = ed.state.selection;
    if (sel.from !== sel.to) return;
    const scrollEl = ed.view.dom.closest(".editor-scroll");
    if (!(scrollEl instanceof HTMLElement)) return;
    let top: number;
    try {
      top = ed.view.coordsAtPos(sel.from).top;
    } catch {
      return;
    }
    const rect = scrollEl.getBoundingClientRect();
    const delta = top - (rect.top + rect.height * 0.4);
    if (Math.abs(delta) < 4) return;
    scrollEl.scrollTop += delta;
  }

  function refreshEditorDecorations() {
    const ed = editorInstanceRef.current;
    if (!ed || ed.isDestroyed) return;
    const tr = ed.state.tr;
    tr.setMeta("decorationsRefresh", true);
    tr.setMeta("addToHistory", false);
    ed.view.dispatch(tr);
  }

  // 从其他章节切回来时恢复上次光标与滚动位置，避免每次回到文首。
  useEffect(() => {
    if (!editor || !memoryKey) return;
    const saved = editorMemory.get(memoryKey);
    if (!saved) return;
    const scrollEl = editor.view.dom.closest(".editor-scroll");
    const raf = window.requestAnimationFrame(() => {
      if (editor.isDestroyed) return;
      const maxPos = editor.state.doc.content.size;
      const from = Math.max(0, Math.min(saved.from, maxPos));
      const to = Math.max(0, Math.min(saved.to, maxPos));
      try {
        const sel =
          from === to
            ? TextSelection.near(editor.state.doc.resolve(from))
            : TextSelection.create(editor.state.doc, Math.min(from, to), Math.max(from, to));
        const tr = editor.state.tr.setSelection(sel).setMeta("addToHistory", false);
        editor.view.dispatch(tr);
      } catch {
        // 文档结构变化导致旧位置失效时保持默认光标
      }
      if (scrollEl instanceof HTMLElement) scrollEl.scrollTop = saved.scrollTop;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [editor, memoryKey]);

  useEffect(() => {
    if (!editor || !memoryKey) return;
    const scrollEl = editor.view.dom.closest(".editor-scroll");
    if (!(scrollEl instanceof HTMLElement)) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        rememberEditorPosition();
      });
    };
    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scrollEl.removeEventListener("scroll", onScroll);
      if (raf) window.cancelAnimationFrame(raf);
      rememberEditorPosition();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, memoryKey]);

  useEffect(() => {
    refreshEditorDecorations();
  }, [editor, heldSelection]);

  useEffect(() => {
    if (!editor || !searchJump) return;
    const matches = findDocMatches(editor.state.doc, searchJump.query, searchJump.caseSensitive);
    if (!matches.length) {
      searchRangesRef.current = [];
      refreshEditorDecorations();
      onSearchJumpConsumedRef.current?.();
      return;
    }
    const activeIndex = Math.min(Math.max(0, searchJump.matchIndex), matches.length - 1);
    searchRangesRef.current = matches.map((match, index) => ({
      from: match.from,
      to: match.to,
      active: index === activeIndex,
    }));
    refreshEditorDecorations();
    editor.commands.blur();
    const winSelection = window.getSelection();
    if (winSelection && winSelection.rangeCount > 0) winSelection.removeAllRanges();

    const timer = window.setTimeout(() => {
      if (editor.isDestroyed) return;
      const scrollEl = editor.view.dom.closest(".editor-scroll");
      if (scrollEl instanceof HTMLElement) {
        try {
          const coords = editor.view.coordsAtPos(matches[activeIndex].from);
          const rect = scrollEl.getBoundingClientRect();
          const targetTop =
            scrollEl.scrollTop + coords.top - rect.top - Math.max(72, scrollEl.clientHeight * 0.28);
          scrollEl.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
        } catch {
          // 定位失败时保持原滚动位置，不影响搜索高亮。
        }
      }
      onSearchJumpConsumedRef.current?.();
    }, 90);
    return () => window.clearTimeout(timer);
  }, [editor, searchJump?.id]);

  useImperativeHandle(
    ref,
    () => ({
      getHtml: () => editor?.getHTML() ?? "",
      applyTypeset: () => applyCurrentTypeset(),
      replaceAll: (query, replacement, caseSensitive) =>
        replaceAllCurrent(query, replacement, caseSensitive),
      replaceOne: (query, replacement, caseSensitive, matchIndex) =>
        replaceOneCurrent(query, replacement, caseSensitive, matchIndex),
      countMatches: (query, caseSensitive) => countCurrentMatches(query, caseSensitive),
      dismissSelection: () => dismissNativeTextSelection(),
      appendContent: (html: string) => appendCurrentContent(html),
      replaceContent: (html: string) => replaceCurrentContent(html),
    }),
    [editor],
  );

  useAndroidBack(() => {
    if (moreAiOpen) {
      setMoreAiOpen(false);
      return true;
    }
    if (modelPickerOpen) {
      setModelPickerOpen(false);
      return true;
    }
    if (skillPickerOpen) {
      setSkillPickerOpen(false);
      return true;
    }
    if (!aiState && !chatState && !skillState) return false;
    if (document.querySelector(".overlay, .dialog-overlay")) return false;
    if (skillState) closeSkill();
    else if (chatState) closeChat();
    else closeAi();
    return true;
  });

  useEffect(() => {
    if (!chatState) return;
    const el = chatScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatState]);

  useEffect(() => {
    if (aiState?.status !== "loading") return;
    if (aiState.result && resultRef.current) {
      resultRef.current.scrollTop = resultRef.current.scrollHeight;
    } else if (!aiState.result && thinkingRef.current) {
      thinkingRef.current.scrollTop = thinkingRef.current.scrollHeight;
    }
  }, [aiState?.status, aiState?.result, aiState?.thinking]);

  useEffect(() => {
    if (skillState?.status !== "loading") return;
    if (skillState.result && resultRef.current) {
      resultRef.current.scrollTop = resultRef.current.scrollHeight;
    }
  }, [skillState?.status, skillState?.result]);

  useEffect(() => {
    return () => {
      const reqId = activeRequestIdRef.current;
      activeRequestIdRef.current = null;
      if (reqId) void cancelChatCompletion(reqId);
    };
  }, []);

  function abortActiveRequest() {
    const reqId = activeRequestIdRef.current;
    activeRequestIdRef.current = null;
    if (reqId) void cancelChatCompletion(reqId);
  }

  function isAiGenerating(): boolean {
    return (
      aiState?.status === "loading" ||
      skillState?.status === "loading" ||
      (chatState?.turns.some((t) => t.status === "streaming") ?? false)
    );
  }

  function dismissNativeTextSelection() {
    // Android WebView 的文字选区手柄、系统浮动菜单（剪切/复制/AI 帮写）和键盘属于原生层，
    // 不受页面 z-index 控制。打开弹层前先让编辑器失焦并清掉 DOM 选区，避免它们盖在弹层上方。
    // 用 heldSelection 单独保存逻辑选区，底部预览框、自绘高亮和后续 AI 动作继续使用它。
    if (editor) {
      const { from, to } = editor.state.selection;
      if (from < to) {
        const text = editor.state.doc.textBetween(from, to, "\n");
        if (text.trim().length > 0) {
          const next: HeldSelection = { from, to, text };
          heldSelectionRef.current = next;
          setHeldSelection(next);
          setSelectionPreviewExpanded(false);
        }
      }
    }
    editor?.commands.blur();
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
    const winSelection = window.getSelection();
    if (winSelection && winSelection.rangeCount > 0) winSelection.removeAllRanges();
  }

  function clearSelection() {
    if (!editor) return;
    heldSelectionRef.current = null;
    setHeldSelection(null);
    setSelectionPreviewExpanded(false);
    const pos = selectionInfo?.from ?? editor.state.selection.from;
    const safePos = Math.max(1, Math.min(pos, Math.max(1, editor.state.doc.content.size - 1)));
    editor.chain().setTextSelection(safePos).blur().run();
    const winSelection = window.getSelection();
    if (winSelection && winSelection.rangeCount > 0) winSelection.removeAllRanges();
  }

  // 离开写作页（切到目录 / 伏笔 / 作品中心 / 工具页 / 记灵感）时清掉选区与 AI 面板，
  // 避免返回后弹出旧选区的 AI 面板，或把 AI 结果写进用户当下并没有选中的位置。
  useEffect(() => {
    if (!suspended) return;
    aiRunRef.current += 1;
    abortActiveRequest();
    setAiState(null);
    setChatState(null);
    setSkillState(null);
    setMoreAiOpen(false);
    setModelPickerOpen(false);
    setSkillPickerOpen(false);
    clearSelection();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suspended]);

  function openModelPickerIfIdle() {
    if (isAiGenerating()) {
      onToast?.("生成结束后可切换模型");
      return;
    }
    dismissNativeTextSelection();
    setModelPickerOpen(true);
  }

  function switchActiveModel(profileId: string) {
    const profile = modelSettings.profiles.find((p) => p.id === profileId);
    if (!profile || !isProfileConfigured(profile)) return;
    if (profileId === modelSettings.activeProfileId) {
      setModelPickerOpen(false);
      return;
    }
    const next: ModelSettings = { ...modelSettings, activeProfileId: profileId };
    setModelSettings(next);
    saveModelSettings(next);
    setModelPickerOpen(false);
    // 切换模型后清掉上一轮自动降级留下的提示，避免和新模型混淆。
    setAiState((prev) => (prev ? { ...prev, modelNote: "" } : prev));
    setSkillState((prev) => (prev ? { ...prev, modelNote: "" } : prev));
    setChatState((prev) =>
      prev
        ? { ...prev, turns: prev.turns.map((t) => ({ ...t, modelNote: "" })) }
        : prev,
    );
    onToast?.(`已切换到模型：${getProfileLabel(profile)}`);
  }

  function switchProfileModel(profileId: string, model: string) {
    const profile = modelSettings.profiles.find((p) => p.id === profileId);
    if (!profile) return;
    const nextModel = model.trim();
    if (!nextModel || nextModel === getProfileModelName(profile)) {
      setModelPickerOpen(false);
      return;
    }
    const next = withProfileModel(modelSettings, profileId, nextModel);
    setModelSettings(next);
    saveModelSettings(next);
    setModelPickerOpen(false);
    // 切换具体模型后清掉上一轮自动降级留下的提示，避免和新模型混淆。
    setAiState((prev) => (prev ? { ...prev, modelNote: "" } : prev));
    setSkillState((prev) => (prev ? { ...prev, modelNote: "" } : prev));
    setChatState((prev) =>
      prev
        ? { ...prev, turns: prev.turns.map((t) => ({ ...t, modelNote: "" })) }
        : prev,
    );
    const updated = next.profiles.find((p) => p.id === profileId) ?? profile;
    onToast?.(`已切换模型：${getProfileLabel(updated)}`);
  }

  function closeAi() {
    aiRunRef.current += 1;
    abortActiveRequest();
    setAiState(null);
  }

  function closeChat() {
    aiRunRef.current += 1;
    abortActiveRequest();
    setChatState(null);
  }

  function closeSkill() {
    aiRunRef.current += 1;
    abortActiveRequest();
    setSkillState(null);
  }

  function applyCurrentTypeset(): { paragraphs: number; removedBlank: number; changed: boolean } {
    if (!editor) return { paragraphs: 0, removedBlank: 0, changed: false };
    const { doc } = editor.state;
    const schema = editor.schema;
    type BlockEdit =
      | { kind: "delete"; from: number; to: number }
      | { kind: "replace"; from: number; to: number; node: ProseMirrorNode };
    const edits: BlockEdit[] = [];
    let paragraphs = 0;
    let removedBlank = 0;

    // 从后往前记录改动，保证前面段落的原始位置始终有效。
    doc.forEach((node, offset) => {
      if (node.type.name !== "paragraph") return;
      const plain = node.textContent;
      if (BLANK_TEXT_RE.test(plain)) {
        removedBlank += 1;
        edits.push({ kind: "delete", from: offset, to: offset + node.nodeSize });
        return;
      }
      const children: ProseMirrorNode[] = [];
      node.forEach((child) => children.push(child));
      const trimmed = trimPmInlineNodes(children, (text, marks) => schema.text(text, marks));
      if (trimmed.length === 0 || BLANK_TEXT_RE.test(trimmed.map((n) => n.textContent).join(""))) {
        removedBlank += 1;
        edits.push({ kind: "delete", from: offset, to: offset + node.nodeSize });
        return;
      }
      const next = node.type.create({ ...node.attrs, typeset: "1" }, trimmed);
      paragraphs += 1;
      if (!node.eq(next)) {
        edits.push({ kind: "replace", from: offset, to: offset + node.nodeSize, node: next });
      }
    });

    const changed = edits.length > 0;
    if (changed) {
      const oldSel = editor.state.selection;
      const tr = editor.state.tr;
      for (let i = edits.length - 1; i >= 0; i -= 1) {
        const edit = edits[i];
        if (edit.kind === "delete") tr.delete(edit.from, edit.to);
        else tr.replaceWith(edit.from, edit.to, edit.node);
      }
      // 映射原光标/选区位置，避免一键排版后跳回文首。
      const maxPos = tr.doc.content.size;
      const mappedFrom = Math.max(0, Math.min(tr.mapping.map(oldSel.from), maxPos));
      const mappedTo = Math.max(0, Math.min(tr.mapping.map(oldSel.to), maxPos));
      try {
        const nextSel =
          mappedFrom === mappedTo
            ? TextSelection.near(tr.doc.resolve(mappedFrom))
            : TextSelection.create(tr.doc, Math.min(mappedFrom, mappedTo), Math.max(mappedFrom, mappedTo));
        tr.setSelection(nextSel);
      } catch {
        tr.setSelection(TextSelection.near(tr.doc.resolve(0)));
      }
      editor.view.dispatch(tr);
    }
    return { paragraphs, removedBlank, changed };
  }

  function countCurrentMatches(query: string, caseSensitive: boolean): number {
    if (!editor || !query) return 0;
    return findDocMatches(editor.state.doc, query, caseSensitive).length;
  }

  function replaceAllCurrent(
    query: string,
    replacement: string,
    caseSensitive: boolean,
  ): number {
    if (!editor || !query) return 0;
    const matches = findDocMatches(editor.state.doc, query, caseSensitive);
    if (!matches.length) return 0;
    const tr = editor.state.tr;
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      tr.insertText(replacement, matches[i].from, matches[i].to);
    }
    editor.view.dispatch(tr);
    return matches.length;
  }

  function replaceOneCurrent(
    query: string,
    replacement: string,
    caseSensitive: boolean,
    matchIndex: number,
  ): number {
    if (!editor || !query) return 0;
    const matches = findDocMatches(editor.state.doc, query, caseSensitive);
    if (!matches.length) return 0;
    const index = Math.max(0, Math.min(matchIndex, matches.length - 1));
    const target = matches[index];
    const tr = editor.state.tr.insertText(replacement, target.from, target.to);
    editor.view.dispatch(tr);
    return 1;
  }

  if (!editor) {
    return (
      <div className="editor-shell">
        <div className="editor-scroll">
          {header}
          <div className="editor-loading">编辑器加载中…</div>
        </div>
      </div>
    );
  }

  void rev;
  const canUndo = editor.can().undo();
  const canRedo = editor.can().redo();
  const isEmpty = editor.isEmpty;

  const sel = editor.state.selection;
  const rawSelectedText = sel.empty ? "" : editor.state.doc.textBetween(sel.from, sel.to, "\n");
  const liveSelectionInfo =
    rawSelectedText.trim().length > 0
      ? { from: sel.from, to: sel.to, text: rawSelectedText }
      : null;
  const heldSelectionValid =
    heldSelection &&
    heldSelection.from >= 0 &&
    heldSelection.to <= editor.state.doc.content.size &&
    heldSelection.from < heldSelection.to &&
    editor.state.doc.textBetween(heldSelection.from, heldSelection.to, "\n") === heldSelection.text;
  const selectionInfo = heldSelection ? (heldSelectionValid ? heldSelection : null) : liveSelectionInfo;
  const selectionPreviewExpandable =
    selectionInfo !== null &&
    (selectionInfo.text.length > 42 || selectionInfo.text.includes("\n"));
  const quickPrompts = prompts.filter((item) => item.id === "polish" || item.id === "continue");
  const morePrompts = prompts.filter((item) => item.id !== "polish" && item.id !== "continue");

  function handleToolbarPointerDown(e: PointerEvent) {
    if (e.pointerType === "mouse") return;
    if (toolbarDragRef.current) return;
    const el = toolbarRef.current;
    if (!el) return;
    const state = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startScroll: el.scrollLeft,
      moved: false,
    };
    toolbarDragRef.current = state;

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== state.pointerId) return;
      const dx = ev.clientX - state.startX;
      if (!state.moved && Math.abs(dx) > 6) state.moved = true;
      if (!state.moved) return;
      el.scrollLeft = state.startScroll - dx;
      if (ev.cancelable) ev.preventDefault();
    };
    const finish = (ev?: PointerEvent) => {
      if (ev && ev.pointerId !== state.pointerId) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      if (toolbarDragRef.current === state) toolbarDragRef.current = null;
      if (state.moved) {
        suppressToolbarClickRef.current = true;
        window.setTimeout(() => {
          suppressToolbarClickRef.current = false;
        }, 80);
      }
    };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  }

  function insertPunctuation(mark: string, cursorBack = 0) {
    const { from } = editor!.state.selection;
    editor!.chain().focus().insertContent(mark).run();
    if (cursorBack > 0) {
      const pos = Math.min(
        editor!.state.doc.content.size,
        Math.max(1, from + mark.length - cursorBack),
      );
      editor!.chain().focus().setTextSelection(pos).run();
    }
  }

  function parseGeneratedHtml(html: string): ProseMirrorNode | null {
    if (!editor || !html.trim()) return null;
    const dom = new window.DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    try {
      return PMDOMParser.fromSchema(editor.schema).parse(dom.body);
    } catch {
      return null;
    }
  }

  function appendCurrentContent(html: string): boolean {
    if (!editor) return false;
    const parsed = parseGeneratedHtml(html);
    if (!parsed || !parsed.content.size) return false;
    const doc = editor.state.doc;
    const tr = editor.state.tr;
    if (!doc.textContent.trim()) {
      tr.replaceWith(0, doc.content.size, parsed.content);
      tr.setSelection(TextSelection.atStart(tr.doc));
    } else {
      const insertPos = doc.content.size;
      tr.insert(insertPos, parsed.content);
    }
    editor.view.dispatch(tr);
    return true;
  }

  function replaceCurrentContent(html: string): boolean {
    if (!editor) return false;
    const parsed = parseGeneratedHtml(html);
    if (!parsed || !parsed.content.size) return false;
    const tr = editor.state.tr;
    tr.replaceWith(0, editor.state.doc.content.size, parsed.content);
    tr.setSelection(TextSelection.atStart(tr.doc));
    editor.view.dispatch(tr);
    return true;
  }

  function takeSnapshot(): AiSnapshot | null {
    if (!editor || !selectionInfo) return null;
    const { from, to, text } = selectionInfo;
    if (text.length > MAX_SELECTION_CHARS) {
      onToast?.(`选区太长（${text.length} 字），请控制在 ${MAX_SELECTION_CHARS} 字以内`);
      return null;
    }
    const docSize = editor.state.doc.content.size;
    const beforeRaw = editor.state.doc.textBetween(Math.max(0, from - 1800), from, "\n");
    const afterRaw = editor.state.doc.textBetween(to, Math.min(docSize, to + 900), "\n");
    return {
      from,
      to,
      sourceText: text,
      context: {
        workTitle,
        chapterTitle,
        selectedText: text,
        contextBefore: beforeRaw.slice(-1400),
        contextAfter: afterRaw.slice(0, 700),
      },
    };
  }

  function startAiAction(prompt: PromptItem) {
    if (!editor) return;
    const snapshot = takeSnapshot();
    if (!snapshot) return;
    // 收起键盘和系统选区，把屏幕空间留给结果面板；选区保存在快照与 heldSelection 中。
    dismissNativeTextSelection();
    void runAi(prompt, snapshot);
  }

  function openMoreAi() {
    if (!editor) return;
    dismissNativeTextSelection();
    setMoreAiOpen(true);
  }

  function openChat() {
    if (!editor) return;
    const snapshot = takeSnapshot();
    if (!snapshot) return;
    dismissNativeTextSelection();
    aiRunRef.current += 1;
    abortActiveRequest();
    setAiState(null);
    setSkillState(null);
    setChatState({ ...snapshot, turns: [], input: "" });
  }

  function lintByStyleRules(text: string): LintHit[] {
    return lintStylePreferences(text, styleRules);
  }

  async function runAi(prompt: PromptItem, snapshot: AiSnapshot) {
    const runId = ++aiRunRef.current;
    abortActiveRequest();
    setChatState(null);
    setSkillState(null);
    setAiState({
      id: runId,
      prompt,
      phase: "generate",
      ...snapshot,
      status: "loading",
      result: "",
      thinking: "",
      modelNote: "",
      error: "",
      lintHits: [],
      resultCheck: null,
    });

    const settings = loadModelSettings();
    if (!isModelConfigured(settings)) {
      setAiState((prev) =>
        prev && prev.id === runId
          ? { ...prev, status: "error", error: NO_MODEL_MESSAGE }
          : prev,
      );
      return;
    }

    const requestId = `nw-${Date.now().toString(36)}-${++streamSeqRef.current}`;
    activeRequestIdRef.current = requestId;
    try {
      // 纠错只做机械修正，不注入行文偏好；其余动作（润色、续写、去AI味、自定义动作）统一注入。
      const guide = prompt.builtin && prompt.id === "proofread" ? "" : styleGuide;
      const messages = buildAiMessages(prompt, snapshot.context, guide);
      const raw = await chatCompletionStream(settings, messages, {
        temperature: prompt.temperature,
        requestId,
        onDelta: (delta) => {
          if (aiRunRef.current !== runId) return;
          setAiState((prev) =>
            prev && prev.id === runId ? { ...prev, result: prev.result + delta } : prev,
          );
        },
        onReasoning: (delta) => {
          if (aiRunRef.current !== runId) return;
          setAiState((prev) =>
            prev && prev.id === runId ? { ...prev, thinking: prev.thinking + delta } : prev,
          );
        },
        onFallback: (info) => {
          if (aiRunRef.current !== runId) return;
          setAiState((prev) =>
            prev && prev.id === runId
              ? {
                  ...prev,
                  thinking: "",
                  result: "",
                  modelNote: `「${info.fromName}」调用失败（${info.reason}），本次实际使用「${info.toName}」生成。`,
                }
              : prev,
          );
        },
      });
      if (aiRunRef.current !== runId) return;
      const result = cleanAiText(raw);
      if (!result) throw new Error("模型返回了空内容，请重新生成或更换模型。");
      const lintHits = lintByStyleRules(result);
      const resultCheck = prompt.preferInsert
        ? null
        : checkAiResult(
            snapshot.sourceText,
            result,
            `${snapshot.context?.contextBefore ?? ""}${snapshot.context?.contextAfter ?? ""}`,
          );
      setAiState((prev) =>
        prev && prev.id === runId
          ? { ...prev, status: "done", result, error: "", lintHits, resultCheck }
          : prev,
      );
    } catch (err) {
      if (aiRunRef.current !== runId) return;
      const message = err instanceof Error ? err.message : String(err);
      setAiState((prev) =>
        prev && prev.id === runId
          ? { ...prev, status: "error", error: message, result: prev.result.trim() }
          : prev,
      );
    } finally {
      if (activeRequestIdRef.current === requestId) activeRequestIdRef.current = null;
    }
  }

  /** 普通写作动作完成后，按当前行文偏好对结果再做一轮定向修正。 */
  async function repairAiByPreferences() {
    if (!aiState || aiState.status !== "done") return;
    const previous = aiState.result.trim();
    if (!previous) return;
    if (!styleGuide) {
      onToast?.("行文偏好里没有已启用的条目");
      return;
    }
    const hits = lintByStyleRules(previous);
    if (hits.length === 0) {
      onToast?.("当前结果未命中已启用的行文偏好");
      return;
    }
    const snapshot: AiSnapshot = {
      from: aiState.from,
      to: aiState.to,
      sourceText: aiState.sourceText,
      context: aiState.context,
    };
    const prompt = aiState.prompt;
    const runId = ++aiRunRef.current;
    abortActiveRequest();
    setAiState((prev) =>
      prev
        ? {
            ...prev,
            id: runId,
            prompt,
            ...snapshot,
            phase: "repair",
            status: "loading",
            result: "",
            previousResult: previous,
            thinking: "",
            modelNote: "",
            error: "",
            lintHits: [],
            resultCheck: null,
          }
        : prev,
    );

    const settings = loadModelSettings();
    if (!isModelConfigured(settings)) {
      setAiState((prev) =>
        prev && prev.id === runId
          ? { ...prev, status: "error", error: NO_MODEL_MESSAGE }
          : prev,
      );
      return;
    }

    const requestId = `nw-${Date.now().toString(36)}-${++streamSeqRef.current}`;
    activeRequestIdRef.current = requestId;
    try {
      const messages = buildPreferenceRepairMessages(
        snapshot.context,
        previous,
        formatLintHits(hits),
        styleGuide,
      );
      const raw = await chatCompletionStream(settings, messages, {
        temperature: 0.6,
        requestId,
        onDelta: (delta) => {
          if (aiRunRef.current !== runId) return;
          setAiState((prev) =>
            prev && prev.id === runId ? { ...prev, result: prev.result + delta } : prev,
          );
        },
        onReasoning: (delta) => {
          if (aiRunRef.current !== runId) return;
          setAiState((prev) =>
            prev && prev.id === runId ? { ...prev, thinking: prev.thinking + delta } : prev,
          );
        },
        onFallback: (info) => {
          if (aiRunRef.current !== runId) return;
          setAiState((prev) =>
            prev && prev.id === runId
              ? {
                  ...prev,
                  thinking: "",
                  result: "",
                  modelNote: `「${info.fromName}」调用失败（${info.reason}），本次实际使用「${info.toName}」生成。`,
                }
              : prev,
          );
        },
      });
      if (aiRunRef.current !== runId) return;
      const result = cleanAiText(raw);
      if (!result) throw new Error("模型返回了空内容，请重新生成或更换模型。");
      const lintHits = lintByStyleRules(result);
      const resultCheck = prompt.preferInsert
        ? null
        : checkAiResult(
            snapshot.sourceText,
            result,
            `${snapshot.context?.contextBefore ?? ""}${snapshot.context?.contextAfter ?? ""}`,
          );
      setAiState((prev) =>
        prev && prev.id === runId
          ? { ...prev, status: "done", result, error: "", lintHits, resultCheck }
          : prev,
      );
    } catch (err) {
      if (aiRunRef.current !== runId) return;
      const message = err instanceof Error ? err.message : String(err);
      setAiState((prev) =>
        prev && prev.id === runId
          ? { ...prev, status: "error", error: message, result: prev.result.trim() }
          : prev,
      );
    } finally {
      if (activeRequestIdRef.current === requestId) activeRequestIdRef.current = null;
    }
  }

  function adoptPreviousAi() {
    if (!aiState || !aiState.previousResult) return;
    const previous = aiState.previousResult;
    setAiState({
      ...aiState,
      result: previous,
      previousResult: undefined,
      status: "done",
      phase: "generate",
      error: "",
      lintHits: lintByStyleRules(previous),
    });
    onToast?.("已恢复首轮版本");
  }

  function updateChatTurn(runId: number, turnId: number, update: (turn: ChatTurn) => ChatTurn) {
    if (aiRunRef.current !== runId) return;
    setChatState((prev) =>
      prev
        ? { ...prev, turns: prev.turns.map((t) => (t.id === turnId ? update(t) : t)) }
        : prev,
    );
  }

  async function requestChatTurn(
    instructionRaw: string,
    history: { instruction: string; result: string }[],
    replaceTurnId?: number,
  ) {
    const state = chatState;
    const instruction = instructionRaw.trim();
    if (!state || !instruction) return;
    const runId = ++aiRunRef.current;
    abortActiveRequest();
    const turnId = replaceTurnId ?? ++chatTurnSeqRef.current;
    const newTurn: ChatTurn = {
      id: turnId,
      instruction,
      status: "streaming",
      result: "",
      thinking: "",
      modelNote: "",
      error: "",
      lintHits: [],
    };
    setChatState((prev) => {
      if (!prev) return prev;
      if (replaceTurnId) {
        return {
          ...prev,
          turns: prev.turns.map((t) => (t.id === replaceTurnId ? newTurn : t)),
        };
      }
      return { ...prev, input: "", turns: [...prev.turns, newTurn] };
    });

    const settings = loadModelSettings();
    if (!isModelConfigured(settings)) {
      updateChatTurn(runId, turnId, (t) => ({ ...t, status: "error", error: NO_MODEL_MESSAGE }));
      return;
    }

    const requestId = `nw-${Date.now().toString(36)}-${++streamSeqRef.current}`;
    activeRequestIdRef.current = requestId;
    try {
      const messages = buildChatMessages(state.context, history, instruction, styleGuide);
      const raw = await chatCompletionStream(settings, messages, {
        temperature: 0.65,
        requestId,
        onDelta: (delta) => {
          updateChatTurn(runId, turnId, (t) => ({ ...t, result: t.result + delta }));
        },
        onReasoning: (delta) => {
          updateChatTurn(runId, turnId, (t) => ({ ...t, thinking: t.thinking + delta }));
        },
        onFallback: (info) => {
          updateChatTurn(runId, turnId, (t) => ({
            ...t,
            thinking: "",
            result: "",
            modelNote: `「${info.fromName}」调用失败（${info.reason}），本次实际使用「${info.toName}」生成。`,
          }));
        },
      });
      if (aiRunRef.current !== runId) return;
      const result = cleanAiText(raw);
      if (!result) throw new Error("模型返回了空内容，请重新生成或更换模型。");
      const lintHits = lintByStyleRules(result);
      updateChatTurn(runId, turnId, (t) => ({ ...t, status: "done", result, error: "", lintHits }));
    } catch (err) {
      if (aiRunRef.current !== runId) return;
      const message = err instanceof Error ? err.message : String(err);
      updateChatTurn(runId, turnId, (t) => ({
        ...t,
        status: "error",
        error: message,
        result: t.result.trim(),
      }));
    } finally {
      if (activeRequestIdRef.current === requestId) activeRequestIdRef.current = null;
    }
  }

  function sendChat() {
    if (!chatState) return;
    const instruction = chatState.input.trim();
    if (!instruction) return;
    const history = chatState.turns
      .filter((t) => t.status === "done" && t.result.trim())
      .map((t) => ({ instruction: t.instruction, result: t.result.trim() }));
    void requestChatTurn(instruction, history);
  }

  function retryChatTurn(turn: ChatTurn) {
    if (!chatState) return;
    const index = chatState.turns.findIndex((t) => t.id === turn.id);
    if (index < 0) return;
    const history = chatState.turns
      .slice(0, index)
      .filter((t) => t.status === "done" && t.result.trim())
      .map((t) => ({ instruction: t.instruction, result: t.result.trim() }));
    void requestChatTurn(turn.instruction, history, turn.id);
  }

  function stopChatStreaming() {
    const current = chatState;
    if (!current || !current.turns.some((t) => t.status === "streaming")) return;
    aiRunRef.current += 1;
    abortActiveRequest();
    setChatState((prev) => {
      if (!prev) return prev;
      let restored = prev.input;
      const turns: ChatTurn[] = [];
      for (const t of prev.turns) {
        if (t.status !== "streaming") {
          turns.push(t);
          continue;
        }
        const partial = t.result.trim();
        if (partial) {
          turns.push({ ...t, status: "done", result: partial, error: "", lintHits: lintByStyleRules(partial) });
        } else if (!restored) {
          restored = t.instruction;
        }
      }
      return { ...prev, turns, input: restored };
    });
  }

  function regenerate() {
    if (!aiState) return;
    void runAi(aiState.prompt, {
      from: aiState.from,
      to: aiState.to,
      sourceText: aiState.sourceText,
      context: aiState.context,
    });
  }

  /** 结果字数跑偏或擅自新增内容时，带上量化约束重新生成一次。 */
  function retryAiWithConstraint() {
    if (!aiState || aiState.status !== "done") return;
    const check = aiState.resultCheck;
    if (!check || !check.warn) return;
    const base = aiState.prompt;
    const prompt: PromptItem = {
      ...base,
      instruction: `${base.instruction}\n\n${buildConstraintInstruction(check)}`,
    };
    void runAi(prompt, {
      from: aiState.from,
      to: aiState.to,
      sourceText: aiState.sourceText,
      context: aiState.context,
    });
  }

  async function copyAiResult() {
    const text = aiState?.result?.trim() ?? "";
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      onToast?.("已复制结果");
      return;
    } catch {
      // WebView 剪贴板不可用时退回 execCommand。
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "true");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    onToast?.(ok ? "已复制结果" : "复制失败，请手动选中复制");
  }

  function applyTextResult(
    source: { from: number; to: number; sourceText: string },
    result: string,
    mode: "replace" | "insert",
  ): boolean {
    if (!editor || !result.trim()) return false;
    const { from, to, sourceText } = source;
    const current = editor.state.doc.textBetween(from, to, "\n");
    if (current !== sourceText) {
      onToast?.("原文已变化，请放弃本次结果后重新选择文字");
      return false;
    }
    onBeforeOverwrite?.();
    const html = aiTextToHtml(result);
    const ok =
      mode === "replace"
        ? editor.chain().focus().insertContentAt({ from, to }, html).run()
        : editor.chain().focus().insertContentAt(to, html).run();
    if (!ok) {
      onToast?.("应用到正文失败，请重试");
      return false;
    }
    return true;
  }

  function applyAi(mode: "replace" | "insert") {
    if (!aiState || !aiState.result) return;
    if (!applyTextResult(aiState, aiState.result, mode)) return;
    aiRunRef.current += 1;
    setAiState(null);
    onToast?.(mode === "replace" ? "已替换为 AI 结果" : "已插入 AI 结果");
  }

  function applySkill(mode: "replace" | "insert") {
    if (!skillState || !skillState.result) return;
    if (!applyTextResult(skillState, skillState.result, mode)) return;
    aiRunRef.current += 1;
    abortActiveRequest();
    setSkillState(null);
    onToast?.(mode === "replace" ? "已替换为 AI 结果" : "已插入 AI 结果");
  }

  function applyChat(mode: "replace" | "insert") {
    if (!chatState) return;
    const latest = [...chatState.turns]
      .reverse()
      .find((t) => t.status !== "streaming" && t.result.trim());
    if (!latest) return;
    if (!applyTextResult(chatState, latest.result.trim(), mode)) return;
    aiRunRef.current += 1;
    abortActiveRequest();
    setChatState(null);
    onToast?.(mode === "replace" ? "已替换为 AI 结果" : "已插入 AI 结果");
  }

  function updateSkillState(runId: number, update: (prev: SkillRunState) => SkillRunState) {
    if (aiRunRef.current !== runId) return;
    setSkillState((prev) => (prev && prev.id === runId ? update(prev) : prev));
  }

  function failSkill(runId: number, message: string) {
    updateSkillState(runId, (prev) => ({
      ...prev,
      status: "error",
      error: message,
      result: prev.result.trim(),
      stages: prev.stages.map((st) =>
        st.status === "active"
          ? { ...st, status: "error", detail: st.detail ? `${st.detail} · 中断` : "已中断" }
          : st,
      ),
    }));
  }

  function startSkill(skillId: SkillId) {
    if (!editor) return;
    const snapshot = takeSnapshot();
    if (!snapshot) return;
    setSkillPickerOpen(false);
    dismissNativeTextSelection();
    const skill = getSkill(skillId);
    if (skill.id === "consistency" && workAssets.length === 0) {
      setSkillPickerOpen(false);
      onToast?.("还没有作品资料，请先点右上角「资料」添加人物或设定");
      return;
    }
    const runId = ++aiRunRef.current;
    abortActiveRequest();
    setAiState(null);
    setChatState(null);
    if (skill.id === "consistency") void runConsistencySkill(runId, skill, snapshot);
    else void runDeAiSkill(runId, skill, snapshot);
  }

  function retrySkill() {
    if (!skillState) return;
    const skill = skillState.skill;
    const snapshot: AiSnapshot = {
      from: skillState.from,
      to: skillState.to,
      sourceText: skillState.sourceText,
      context: skillState.context,
    };
    const runId = ++aiRunRef.current;
    abortActiveRequest();
    if (skill.id === "consistency") void runConsistencySkill(runId, skill, snapshot);
    else void runDeAiSkill(runId, skill, snapshot);
  }

  function stopSkill() {
    const current = skillState;
    if (!current || current.status !== "loading") return;
    aiRunRef.current += 1;
    abortActiveRequest();
    setSkillState((prev) => {
      if (!prev) return prev;
      const partial = prev.skill.mode === "rewrite" ? prev.result.trim() : "";
      const activeStopped = prev.stages.map((st) =>
        st.status === "active"
          ? { ...st, status: "error" as const, detail: "已手动停止" }
          : st,
      );
      if (prev.skill.mode === "rewrite" && partial) {
        return {
          ...prev,
          status: "done",
          result: partial,
          error: "",
          stages: prev.stages.map((st) =>
            st.status === "active"
              ? { ...st, status: "done" as const, detail: "已手动停止，保留已生成部分" }
              : st,
          ),
        };
      }
      return { ...prev, status: "error", error: "已取消生成。", stages: activeStopped };
    });
  }

  async function runDeAiSkill(runId: number, skill: SkillDef, snapshot: AiSnapshot) {
    const preHits = lintByStyleRules(snapshot.context.selectedText);
    const preTotal = lintTotal(preHits);
    const preEmptyDetail =
      detectableRuleCount > 0 ? "未发现明显命中" : "未启用可检测的行文偏好规则";
    const haystack = `${snapshot.context.selectedText}\n${snapshot.context.contextBefore.slice(-700)}\n${snapshot.context.contextAfter.slice(0, 400)}`;
    const assetSel = selectAssetsForText(workAssets, haystack, { includeStyles: true });
    const assetsText = formatAssetsForPrompt(assetSel.selected);
    const assetDetail = assetSel.selected.length
      ? `已参考 ${assetSel.selected.length} 条资料`
      : "未匹配到人物或文风资料";
    setSkillState({
      id: runId,
      skill,
      ...snapshot,
      status: "loading",
      stages: [
        {
          label: "本地检测",
          status: "done",
          detail: preHits.length
            ? `${preHits.length} 类 / ${preTotal} 处疑似偏好命中`
            : preEmptyDetail,
        },
        {
          label: "模型改写",
          status: "active",
          detail: `${assetDetail}${styleGuide ? " · 已注入行文偏好" : ""}`,
        },
        { label: "本地复查", status: "pending" },
        { label: "二次修正", status: "pending" },
      ],
      result: "",
      report: null,
      thinking: "",
      modelNote: "",
      streamedChars: 0,
      error: "",
    });

    const settings = loadModelSettings();
    if (!isModelConfigured(settings)) {
      failSkill(runId, NO_MODEL_MESSAGE);
      return;
    }

    try {
      const messages = buildDeAiMessages(snapshot.context, preHits, assetsText, styleGuide);
      const requestId = `nw-${Date.now().toString(36)}-${++streamSeqRef.current}`;
      activeRequestIdRef.current = requestId;
      let raw = "";
      try {
        raw = await chatCompletionStream(settings, messages, {
          temperature: 0.65,
          requestId,
          onDelta: (delta) => {
            updateSkillState(runId, (prev) => ({ ...prev, result: prev.result + delta }));
          },
          onReasoning: (delta) => {
            updateSkillState(runId, (prev) => ({ ...prev, thinking: prev.thinking + delta }));
          },
          onFallback: (info) => {
            updateSkillState(runId, (prev) => ({
              ...prev,
              thinking: "",
              result: "",
              modelNote: `「${info.fromName}」调用失败（${info.reason}），本次实际使用「${info.toName}」生成。`,
            }));
          },
        });
      } finally {
        if (activeRequestIdRef.current === requestId) activeRequestIdRef.current = null;
      }
      if (aiRunRef.current !== runId) return;
      const firstResult = cleanAiText(raw);
      if (!firstResult) throw new Error("模型返回了空内容，请重试或更换模型。");

      const postHits = lintByStyleRules(firstResult);
      const postTotal = lintTotal(postHits);
      const needRepair = shouldRepairAfterLint(postHits);
      updateSkillState(runId, (prev) => ({
        ...prev,
        result: firstResult,
        stages: [
          prev.stages[0],
          { ...prev.stages[1], status: "done", detail: `已生成 ${visibleCharCount(firstResult)} 字` },
          {
            label: "本地复查",
            status: "done",
            detail: postHits.length
              ? `仍有 ${postHits.length} 类 / ${postTotal} 处`
              : "未再发现明显命中",
          },
          needRepair
            ? { label: "二次修正", status: "active", detail: "残留较多，自动再修一轮" }
            : { label: "二次修正", status: "skipped", detail: "残留较少，无需二次修正" },
        ],
      }));
      if (!needRepair) {
        updateSkillState(runId, (prev) => ({ ...prev, status: "done", error: "" }));
        return;
      }

      updateSkillState(runId, (prev) => ({
        ...prev,
        result: "",
        thinking: "",
        modelNote: "",
      }));
      const repairMessages = buildDeAiRepairMessages(
        snapshot.context,
        firstResult,
        postHits,
        assetsText,
        styleGuide,
      );
      const requestId2 = `nw-${Date.now().toString(36)}-${++streamSeqRef.current}`;
      activeRequestIdRef.current = requestId2;
      let raw2 = "";
      try {
        raw2 = await chatCompletionStream(settings, repairMessages, {
          temperature: 0.6,
          requestId: requestId2,
          onDelta: (delta) => {
            updateSkillState(runId, (prev) => ({ ...prev, result: prev.result + delta }));
          },
          onReasoning: (delta) => {
            updateSkillState(runId, (prev) => ({ ...prev, thinking: prev.thinking + delta }));
          },
          onFallback: (info) => {
            updateSkillState(runId, (prev) => ({
              ...prev,
              thinking: "",
              result: "",
              modelNote: `「${info.fromName}」调用失败（${info.reason}），本次实际使用「${info.toName}」生成。`,
            }));
          },
        });
      } finally {
        if (activeRequestIdRef.current === requestId2) activeRequestIdRef.current = null;
      }
      if (aiRunRef.current !== runId) return;
      const finalResult = cleanAiText(raw2);
      if (!finalResult) throw new Error("二次修正返回了空内容，请重试。");
      const finalHits = lintByStyleRules(finalResult);
      const finalTotal = lintTotal(finalHits);
      updateSkillState(runId, (prev) => ({
        ...prev,
        status: "done",
        result: finalResult,
        error: "",
        stages: [
          prev.stages[0],
          prev.stages[1],
          prev.stages[2],
          {
            label: "二次修正",
            status: "done",
            detail: finalHits.length
              ? `复查仍有 ${finalHits.length} 类 / ${finalTotal} 处，可手工微调`
              : "复查未再发现明显命中",
          },
        ],
      }));
    } catch (err) {
      if (aiRunRef.current !== runId) return;
      const message = err instanceof Error ? err.message : String(err);
      failSkill(runId, message);
    }
  }

  async function runConsistencySkill(runId: number, skill: SkillDef, snapshot: AiSnapshot) {
    const haystack = `${snapshot.context.selectedText}\n${snapshot.context.contextBefore.slice(-700)}\n${snapshot.context.contextAfter.slice(0, 400)}`;
    const assetSel = selectAssetsForText(workAssets, haystack, { includeAllIfNone: true });
    const assetsText = formatAssetsForPrompt(assetSel.selected);
    const hasAssets = workAssets.length > 0 && Boolean(assetsText);
    setSkillState({
      id: runId,
      skill,
      ...snapshot,
      status: "loading",
      stages: [
        {
          label: "检索作品资料",
          status: "done",
          detail: !workAssets.length
            ? "未找到作品资料"
            : assetSel.matched
              ? `匹配到 ${assetSel.selected.length} 条相关资料`
              : `未匹配到名字，已带入 ${assetSel.selected.length} 条资料`,
        },
        hasAssets
          ? { label: "对照资料检查", status: "active" }
          : { label: "对照资料检查", status: "error", detail: "请先添加作品资料" },
        { label: "整理问题清单", status: hasAssets ? "pending" : "skipped" },
      ],
      result: "",
      report: null,
      thinking: "",
      modelNote: "",
      streamedChars: 0,
      error: "",
    });

    if (!hasAssets) {
      failSkill(
        runId,
        "这部作品还没有资料。请先点写作页右上角「资料」，添加主要人物、核心设定或大纲后再试。",
      );
      return;
    }

    const settings = loadModelSettings();
    if (!isModelConfigured(settings)) {
      failSkill(runId, NO_MODEL_MESSAGE);
      return;
    }

    try {
      const messages = buildConsistencyMessages(snapshot.context, assetsText);
      const requestId = `nw-${Date.now().toString(36)}-${++streamSeqRef.current}`;
      activeRequestIdRef.current = requestId;
      let raw = "";
      try {
        raw = await chatCompletionStream(settings, messages, {
          temperature: 0.2,
          requestId,
          onDelta: (delta) => {
            updateSkillState(runId, (prev) => ({
              ...prev,
              streamedChars: prev.streamedChars + delta.length,
            }));
          },
          onReasoning: (delta) => {
            updateSkillState(runId, (prev) => ({ ...prev, thinking: prev.thinking + delta }));
          },
          onFallback: (info) => {
            updateSkillState(runId, (prev) => ({
              ...prev,
              thinking: "",
              result: "",
              modelNote: `「${info.fromName}」调用失败（${info.reason}），本次实际使用「${info.toName}」生成。`,
            }));
          },
        });
      } finally {
        if (activeRequestIdRef.current === requestId) activeRequestIdRef.current = null;
      }
      if (aiRunRef.current !== runId) return;
      const parsed = parseConsistencyResult(raw);
      updateSkillState(runId, (prev) => ({
        ...prev,
        status: "done",
        report: parsed,
        error: "",
        stages: [
          prev.stages[0],
          { label: "对照资料检查", status: "done", detail: `已检查 ${visibleCharCount(snapshot.sourceText)} 字` },
          {
            label: "整理问题清单",
            status: "done",
            detail: parsed.rawText
              ? "模型未按 JSON 返回，已展示原文"
              : parsed.issues.length
                ? `发现 ${parsed.issues.length} 处疑似问题`
                : "未发现明显冲突",
          },
        ],
      }));
    } catch (err) {
      if (aiRunRef.current !== runId) return;
      const message = err instanceof Error ? err.message : String(err);
      failSkill(runId, message);
    }
  }

  const meta = aiState
    ? {
        loading: `正在${aiState.prompt.name}`,
        doneLabel: `${aiState.prompt.name}结果`,
      }
    : null;
  const selectionCount = selectionInfo ? visibleCharCount(selectionInfo.text) : 0;
  const aiCount = aiState ? visibleCharCount(aiState.sourceText) : 0;
  const thinkingCount = aiState ? aiState.thinking.length : 0;
  const insertPrimary = aiState?.prompt.preferInsert ?? false;
  const chatStreaming = chatState?.turns.some((t) => t.status === "streaming") ?? false;
  const chatLatest = chatState
    ? [...chatState.turns].reverse().find((t) => t.status !== "streaming" && t.result.trim())
    : null;
  const lastChatTurn = chatState?.turns[chatState.turns.length - 1] ?? null;
  const skillCharCount = skillState ? visibleCharCount(skillState.sourceText) : 0;
  const activeModelProfile = getActiveProfile(modelSettings);
  const activeModelMissing = getProfileMissingFields(activeModelProfile);
  const activeModelShortName = getProfileModelName(activeModelProfile) || "未填模型";

  return (
    <div className="editor-shell">
      <div className="editor-scroll">
        {header}
        <div className="editor-wrap">
          {isEmpty ? (
            <div className="editor-placeholder" aria-hidden="true">
              开始写正文…
            </div>
          ) : null}
          <EditorContent editor={editor} />
        </div>
      </div>

      {aiState && meta ? (
        <div className="ai-panel" role="dialog" aria-label="AI 写作辅助">
          <div className="ai-panel-head">
            <div className="ai-panel-title">
              <span className="ai-tag">AI</span>
              <span>
                {aiState.status === "loading"
                  ? aiState.phase === "repair"
                    ? "正在按行文偏好修正中"
                    : `${meta.loading}中`
                  : meta.doneLabel}{" "}
                · 已选 {aiCount} 字
              </span>
            </div>
            <div className="ai-panel-head-right">
              <button
                type="button"
                className={`ai-model-btn${activeModelMissing.length ? " warn" : ""}`}
                title={`当前模型：${getProfileLabel(activeModelProfile)}`}
                onClick={openModelPickerIfIdle}
              >
                {activeModelMissing.length ? "模型未完整" : `模型：${activeModelShortName}`}
                <span aria-hidden="true"> ▾</span>
              </button>
              {aiState.status === "loading" ? (
                <button type="button" className="ai-text-btn" onClick={closeAi}>
                  取消
                </button>
              ) : (
                <button type="button" className="ai-text-btn" onClick={regenerate}>
                  重新生成
                </button>
              )}
            </div>
          </div>

          {aiState.thinking ? (
            <details className="ai-thinking">
              <summary>
                {aiState.status === "loading" && !aiState.result ? (
                  <>
                    <span className="ai-spinner" aria-hidden="true" />
                    模型正在思考…（{thinkingCount} 字）
                  </>
                ) : (
                  <>查看模型思考过程（{thinkingCount} 字）</>
                )}
              </summary>
              <div className="ai-thinking-body" ref={thinkingRef}>
                {aiState.thinking}
              </div>
            </details>
          ) : null}

          {aiState.modelNote ? (
            <div className="ai-fallback-note">{aiState.modelNote}</div>
          ) : null}

          {aiState.status === "loading" ? (
            aiState.result ? (
              <div className="ai-result ai-result-streaming" ref={resultRef}>
                {aiState.result}
                <span className="ai-stream-cursor" aria-hidden="true" />
              </div>
            ) : !aiState.thinking ? (
              <div className="ai-panel-loading">
                <span className="ai-spinner" aria-hidden="true" />
                <span>
                  {aiState.phase === "repair"
                    ? "正在按行文偏好修正，请稍候…"
                    : `${meta.loading}中，请稍候…`}
                </span>
              </div>
            ) : null
          ) : null}

          {aiState.status === "error" ? (
            <>
              <div className="ai-panel-error">{aiState.error}</div>
              {aiState.result.trim() ? (
                <>
                  <div className="ai-result" ref={resultRef}>
                    {aiState.result}
                  </div>
                  <div className="ai-panel-actions">
                    <button type="button" className="ghost" onClick={closeAi}>
                      放弃
                    </button>
                    <button
                      type="button"
                      className={insertPrimary ? "primary" : "ghost"}
                      onClick={() => applyAi("insert")}
                    >
                      插入到选区后
                    </button>
                    <button
                      type="button"
                      className={insertPrimary ? "ghost" : "primary"}
                      onClick={() => applyAi("replace")}
                    >
                      替换选区
                    </button>
                  </div>
                </>
              ) : (
                <div className="ai-panel-actions">
                  <button type="button" className="ghost" onClick={closeAi}>
                    关闭
                  </button>
                  <button type="button" className="primary" onClick={regenerate}>
                    重试
                  </button>
                </div>
              )}
            </>
          ) : null}

          {aiState.status === "done" ? (
            <>
              {aiState.previousResult ? (
                <div className="ai-version-bar">
                  <span>
                    当前为按偏好修正版 · 首轮 {visibleCharCount(aiState.previousResult)} 字 / 当前{" "}
                    {visibleCharCount(aiState.result)} 字
                  </span>
                  <button type="button" className="ghost" onClick={adoptPreviousAi}>
                    采用首轮版本
                  </button>
                </div>
              ) : null}
              <div className="ai-result" ref={resultRef}>
                {aiState.result}
              </div>
              {aiState.previousResult ? (
                <details className="ai-version-compare">
                  <summary>对照首轮版本（修改前）</summary>
                  <div className="ai-result ai-version-previous">{aiState.previousResult}</div>
                </details>
              ) : null}
              {aiState.resultCheck?.warn ? (
                <div className="ai-result-check">
                  <span>⚠ {aiState.resultCheck.message}</span>
                  <button type="button" className="ghost" onClick={retryAiWithConstraint}>
                    按约束重试
                  </button>
                </div>
              ) : null}
              {aiState.lintHits.length > 0 ? (
                <LintHitsNotice
                  hits={aiState.lintHits}
                  onRepair={() => void repairAiByPreferences()}
                  repairLabel="按偏好再修一轮"
                />
              ) : (
                <div className="lint-clean-note">
                  {aiState.phase === "repair"
                    ? "已完成一轮按偏好修正，本地复查未再命中。"
                    : `本地检测：${detectableRuleCount} 条可检测规则 0 命中`}
                </div>
              )}
              <div className="ai-panel-actions">
                <button type="button" className="ghost" onClick={closeAi}>
                  放弃
                </button>
                <button type="button" className="ghost" onClick={() => void copyAiResult()}>
                  复制
                </button>
                <button
                  type="button"
                  className={insertPrimary ? "primary" : "ghost"}
                  onClick={() => applyAi("insert")}
                >
                  插入到选区后
                </button>
                <button
                  type="button"
                  className={insertPrimary ? "ghost" : "primary"}
                  onClick={() => applyAi("replace")}
                >
                  替换选区
                </button>
              </div>
            </>
          ) : null}
        </div>
      ) : null}

      {chatState ? (
        <div className="ai-panel ai-chat-panel" role="dialog" aria-label="AI 对话修改">
          <div className="ai-panel-head">
            <div className="ai-panel-title">
              <span className="ai-tag">AI</span>
              <span>对话修改 · 原文 {visibleCharCount(chatState.sourceText)} 字</span>
            </div>
            <div className="ai-panel-head-right">
              <button
                type="button"
                className={`ai-model-btn${activeModelMissing.length ? " warn" : ""}`}
                title={`当前模型：${getProfileLabel(activeModelProfile)}`}
                onClick={openModelPickerIfIdle}
              >
                {activeModelMissing.length ? "模型未完整" : `模型：${activeModelShortName}`}
                <span aria-hidden="true"> ▾</span>
              </button>
              <button type="button" className="ai-text-btn" onClick={closeChat}>
                关闭
              </button>
            </div>
          </div>

          <div className="ai-chat-history" ref={chatScrollRef}>
            {chatState.turns.length === 0 ? (
              <div className="ai-chat-empty">
                告诉 AI 想怎么改，例如：「这段节奏再紧张一点」「对话更口语化」「删掉解释性旁白」。可以多轮继续提意见，满意后再替换选区。
              </div>
            ) : null}
            {chatState.turns.map((turn) => {
              const isLast = lastChatTurn?.id === turn.id;
              return (
                <div className="ai-chat-turn" key={turn.id}>
                  <div className="ai-chat-user">
                    <span className="ai-chat-role">你</span>
                    <p>{turn.instruction}</p>
                  </div>
                  {turn.thinking ? (
                    <details className="ai-thinking">
                      <summary>
                        {turn.status === "streaming" && !turn.result ? (
                          <>
                            <span className="ai-spinner" aria-hidden="true" />
                            模型正在思考…（{turn.thinking.length} 字）
                          </>
                        ) : (
                          <>查看模型思考过程（{turn.thinking.length} 字）</>
                        )}
                      </summary>
                      <div className="ai-thinking-body">{turn.thinking}</div>
                    </details>
                  ) : null}
                  {turn.modelNote ? (
                    <div className="ai-fallback-note">{turn.modelNote}</div>
                  ) : null}
                  {turn.result ? (
                    <div
                      className={`ai-chat-assistant${turn.status === "streaming" ? " ai-result-streaming" : ""}`}
                    >
                      {turn.result}
                      {turn.status === "streaming" ? (
                        <span className="ai-stream-cursor" aria-hidden="true" />
                      ) : null}
                    </div>
                  ) : turn.status === "streaming" && !turn.thinking ? (
                    <div className="ai-chat-loading">
                      <span className="ai-spinner" aria-hidden="true" />
                      <span>正在按意见修改…</span>
                    </div>
                  ) : null}
                  {turn.status === "done" && turn.lintHits.length > 0 ? (
                    <LintHitsNotice hits={turn.lintHits} compact />
                  ) : null}
                  {turn.status === "error" ? (
                    <div className="ai-chat-error">
                      <div className="ai-panel-error">{turn.error}</div>
                      {isLast ? (
                        <div className="ai-panel-actions">
                          <button
                            type="button"
                            className="ghost"
                            onClick={() => retryChatTurn(turn)}
                          >
                            重试这一步
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>

          {chatLatest && !chatStreaming ? (
            <div className="ai-panel-actions ai-chat-apply">
              <button type="button" className="ghost" onClick={closeChat}>
                放弃
              </button>
              <button type="button" className="ghost" onClick={() => applyChat("insert")}>
                插入到选区后
              </button>
              <button type="button" className="primary" onClick={() => applyChat("replace")}>
                替换选区
              </button>
            </div>
          ) : null}

          <div className="ai-chat-input-row">
            <input
              type="text"
              className="ai-chat-input"
              value={chatState.input}
              maxLength={500}
              placeholder={
                chatState.turns.length > 0
                  ? "继续提修改意见…"
                  : "告诉 AI 想怎么改，例如：更紧张一点"
              }
              onChange={(e) =>
                setChatState((prev) => (prev ? { ...prev, input: e.target.value } : prev))
              }
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (!chatStreaming) sendChat();
                }
              }}
            />
            {chatStreaming ? (
              <button type="button" className="ghost ai-chat-send" onClick={stopChatStreaming}>
                停止
              </button>
            ) : (
              <button
                type="button"
                className="primary ai-chat-send"
                disabled={!chatState.input.trim()}
                onClick={sendChat}
              >
                发送
              </button>
            )}
          </div>
        </div>
      ) : null}

      {skillState ? (
        <div className="ai-panel skill-panel" role="dialog" aria-label="AI 技能">
          <div className="ai-panel-head">
            <div className="ai-panel-title">
              <span className="ai-tag skill-tag">SKILL</span>
              <span>
                {skillState.skill.name} · 已选 {skillCharCount} 字
              </span>
            </div>
            <div className="ai-panel-head-right">
              <button
                type="button"
                className={`ai-model-btn${activeModelMissing.length ? " warn" : ""}`}
                title={`当前模型：${getProfileLabel(activeModelProfile)}`}
                onClick={openModelPickerIfIdle}
              >
                {activeModelMissing.length ? "模型未完整" : `模型：${activeModelShortName}`}
                <span aria-hidden="true"> ▾</span>
              </button>
              {skillState.status === "loading" ? (
                <button type="button" className="ai-text-btn" onClick={stopSkill}>
                  取消
                </button>
              ) : (
                <button type="button" className="ai-text-btn" onClick={retrySkill}>
                  重新运行
                </button>
              )}
            </div>
          </div>

          <div className="skill-stages" aria-label="技能执行步骤">
            {skillState.stages.map((stage, idx) => (
              <div className={`skill-stage ${stage.status}`} key={`${stage.label}-${idx}`}>
                <span className="skill-stage-dot" aria-hidden="true">
                  {stage.status === "done"
                    ? "✓"
                    : stage.status === "error"
                      ? "!"
                      : stage.status === "skipped"
                        ? "–"
                        : idx + 1}
                </span>
                <div className="skill-stage-text">
                  <span className="skill-stage-label">{stage.label}</span>
                  {stage.detail ? <span className="skill-stage-detail">{stage.detail}</span> : null}
                </div>
              </div>
            ))}
          </div>

          {skillState.thinking ? (
            <details className="ai-thinking">
              <summary>
                {skillState.status === "loading" && !skillState.result ? (
                  <>
                    <span className="ai-spinner" aria-hidden="true" />
                    模型正在思考…（{skillState.thinking.length} 字）
                  </>
                ) : (
                  <>查看模型思考过程（{skillState.thinking.length} 字）</>
                )}
              </summary>
              <div className="ai-thinking-body">{skillState.thinking}</div>
            </details>
          ) : null}

          {skillState.modelNote ? (
            <div className="ai-fallback-note">{skillState.modelNote}</div>
          ) : null}

          {skillState.skill.mode === "rewrite" ? (
            <>
              {skillState.status === "loading" ? (
                skillState.result ? (
                  <div className="ai-result ai-result-streaming" ref={resultRef}>
                    {skillState.result}
                    <span className="ai-stream-cursor" aria-hidden="true" />
                  </div>
                ) : !skillState.thinking ? (
                  <div className="ai-panel-loading">
                    <span className="ai-spinner" aria-hidden="true" />
                    <span>正在改写，请稍候…</span>
                  </div>
                ) : null
              ) : null}

              {skillState.status === "error" ? (
                <>
                  <div className="ai-panel-error">{skillState.error}</div>
                  {skillState.result.trim() ? (
                    <>
                      <div className="ai-result" ref={resultRef}>
                        {skillState.result}
                      </div>
                      <div className="ai-panel-actions">
                        <button type="button" className="ghost" onClick={closeSkill}>
                          放弃
                        </button>
                        <button
                          type="button"
                          className="ghost"
                          onClick={() => applySkill("insert")}
                        >
                          插入到选区后
                        </button>
                        <button
                          type="button"
                          className="primary"
                          onClick={() => applySkill("replace")}
                        >
                          替换选区
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="ai-panel-actions">
                      <button type="button" className="ghost" onClick={closeSkill}>
                        关闭
                      </button>
                      <button type="button" className="primary" onClick={retrySkill}>
                        重试
                      </button>
                    </div>
                  )}
                </>
              ) : null}

              {skillState.status === "done" ? (
                <>
                  <div className="ai-result" ref={resultRef}>
                    {skillState.result}
                  </div>
                  <div className="ai-panel-actions">
                    <button type="button" className="ghost" onClick={closeSkill}>
                      放弃
                    </button>
                    <button type="button" className="ghost" onClick={() => applySkill("insert")}>
                      插入到选区后
                    </button>
                    <button type="button" className="primary" onClick={() => applySkill("replace")}>
                      替换选区
                    </button>
                  </div>
                </>
              ) : null}
            </>
          ) : (
            <>
              {skillState.status === "loading" && !skillState.thinking ? (
                <div className="ai-panel-loading">
                  <span className="ai-spinner" aria-hidden="true" />
                  <span>
                    正在对照资料检查…
                    {skillState.streamedChars > 0 ? `（已收到 ${skillState.streamedChars} 字）` : ""}
                  </span>
                </div>
              ) : null}

              {skillState.status === "error" ? (
                <>
                  <div className="ai-panel-error">{skillState.error}</div>
                  <div className="ai-panel-actions">
                    <button type="button" className="ghost" onClick={closeSkill}>
                      关闭
                    </button>
                    <button type="button" className="primary" onClick={retrySkill}>
                      重试
                    </button>
                  </div>
                </>
              ) : null}

              {skillState.status === "done" && skillState.report ? (
                <div className="skill-report">
                  <div
                    className={`skill-report-summary ${skillState.report.issues.length ? "warn" : "ok"}`}
                  >
                    {skillState.report.summary}
                  </div>
                  {skillState.report.rawText ? (
                    <div className="ai-result skill-raw-result">{skillState.report.rawText}</div>
                  ) : null}
                  {skillState.report.issues.map((issue, idx) => (
                    <div
                      className={`skill-issue sev-${issue.severity === "高" ? "high" : issue.severity === "低" ? "low" : "mid"}`}
                      key={idx}
                    >
                      <div className="skill-issue-head">
                        <span className="skill-sev">{issue.severity}</span>
                        <span className="skill-type">{issue.type}</span>
                      </div>
                      {issue.quote ? <div className="skill-quote">「{issue.quote}」</div> : null}
                      {issue.problem ? (
                        <div className="skill-issue-row">
                          <b>问题</b>
                          <span>{issue.problem}</span>
                        </div>
                      ) : null}
                      {issue.suggestion ? (
                        <div className="skill-issue-row">
                          <b>建议</b>
                          <span>{issue.suggestion}</span>
                        </div>
                      ) : null}
                    </div>
                  ))}
                  {skillState.report.issues.length === 0 && !skillState.report.rawText ? (
                    <div className="skill-no-issue">没有发现需要修改的设定冲突，可以放心继续写。</div>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {skillPickerOpen ? (
        <div className="dialog-overlay skill-picker-overlay" onClick={() => setSkillPickerOpen(false)}>
          <div className="dialog skill-picker" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="选择 AI 技能">
            <h3>选择 AI 技能</h3>
            <p className="skill-picker-hint">
              技能会按步骤调用本地规则、作品资料与模型，比单次提示词更稳。先选中正文再使用。
            </p>
            <div className="skill-picker-list">
              {SKILLS.map((skill) => {
                const blocked = skill.id === "consistency" && workAssets.length === 0;
                return (
                  <button
                    type="button"
                    key={skill.id}
                    className={`skill-option${blocked ? " blocked" : ""}`}
                    onClick={() => startSkill(skill.id)}
                  >
                    <span className="skill-option-head">
                      <span className="skill-option-name">{skill.name}</span>
                      <span className="skill-option-tag">{skill.tagline}</span>
                    </span>
                    <span className="skill-option-desc">{skill.description}</span>
                    {blocked ? (
                      <span className="skill-option-warn">
                        还没有作品资料：请先关闭本窗口，点右上角「资料」添加人物或设定
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            <div className="dialog-actions">
              <button type="button" className="ghost" onClick={() => setSkillPickerOpen(false)}>
                取消
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {moreAiOpen && selectionInfo ? (
        <div className="overlay ai-more-overlay" onClick={() => setMoreAiOpen(false)}>
          <div
            ref={moreAiSheetRef}
            className={`sheet ai-more-sheet${moreAiDragging ? " dragging" : ""}`}
            style={{ transform: `translateY(${moreAiDragY}px)` }}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="更多 AI 动作"
          >
            <div className="sheet-handle" />
            <div className="tool-sheet-head">
              <h2>更多 AI</h2>
              <button type="button" className="ghost" onClick={() => setMoreAiOpen(false)}>
                完成
              </button>
            </div>
            <p className="tool-note">已选 {selectionCount} 字，选择动作后会把当前选区带入处理，不会自动改正文。</p>
            <div className="ai-more-list">
              <section className="ai-more-group">
                <h3>检查与改写</h3>
                <div className="ai-more-grid">
                  {morePrompts.map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      className="ai-more-action"
                      onClick={() => {
                        setMoreAiOpen(false);
                        startAiAction(item);
                      }}
                    >
                      <span className="ai-more-action-name">{item.name}</span>
                      <span className="ai-more-action-desc">{item.description}</span>
                    </button>
                  ))}
                </div>
              </section>
              <section className="ai-more-group">
                <h3>AI 技能</h3>
                <div className="ai-more-grid">
                  {SKILLS.map((skill) => (
                    <button
                      type="button"
                      key={skill.id}
                      className="ai-more-action"
                      onClick={() => {
                        setMoreAiOpen(false);
                        startSkill(skill.id);
                      }}
                    >
                      <span className="ai-more-action-name">{skill.name}</span>
                      <span className="ai-more-action-desc">{skill.tagline}</span>
                    </button>
                  ))}
                </div>
              </section>
            </div>
          </div>
        </div>
      ) : null}

      <ModelPickerSheet
        open={modelPickerOpen}
        settings={modelSettings}
        onSelect={switchActiveModel}
        onSelectModel={switchProfileModel}
        onClose={() => setModelPickerOpen(false)}
      />

      {selectionInfo && !aiState && !chatState && !skillState ? (
        <div className="ai-selection-bar" role="toolbar" aria-label="AI 写作辅助">
          <div className="ai-selection-top">
            <span className="ai-selection-count">已选 {selectionCount} 字</span>
            <button
              type="button"
              className={`ai-model-chip${activeModelMissing.length ? " warn" : ""}`}
              title={`当前模型：${getProfileLabel(activeModelProfile)}`}
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => e.preventDefault()}
              onClick={openModelPickerIfIdle}
            >
              {activeModelMissing.length
                ? "模型未完整 ▾"
                : `模型：${getProfileLabel(activeModelProfile)} ▾`}
            </button>
          </div>
          <div
            className={`ai-selection-preview${selectionPreviewExpanded ? " expanded" : ""}`}
            aria-label="已选文字预览"
          >
            <div className="ai-selection-preview-text">{selectionInfo.text}</div>
            <div className="ai-selection-preview-tools">
              {selectionPreviewExpandable ? (
                <button
                  type="button"
                  className="ai-selection-preview-btn"
                  aria-expanded={selectionPreviewExpanded}
                  onMouseDown={(e) => e.preventDefault()}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => setSelectionPreviewExpanded((v) => !v)}
                >
                  {selectionPreviewExpanded ? "收起" : "展开全文"}
                </button>
              ) : null}
              <button
                type="button"
                className="ai-selection-preview-btn is-danger"
                onMouseDown={(e) => e.preventDefault()}
                onPointerDown={(e) => e.preventDefault()}
                onClick={clearSelection}
              >
                取消选区
              </button>
            </div>
          </div>
          <div className="ai-selection-actions">
            {quickPrompts.map((item) => (
              <button
                type="button"
                key={item.id}
                className="ai-chip"
                title={item.description || item.name}
                onMouseDown={(e) => e.preventDefault()}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => startAiAction(item)}
              >
                {item.name}
              </button>
            ))}
            <button
              type="button"
              className="ai-chip chat"
              title="用对话方式多轮修改选区"
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => e.preventDefault()}
              onClick={openChat}
            >
              对话修改
            </button>
            <button
              type="button"
              className="ai-chip more"
              title="查看纠错、去AI味、AI 技能和其他动作"
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => e.preventDefault()}
              onClick={openMoreAi}
            >
              更多 AI
            </button>
          </div>
        </div>
      ) : null}

      <div
        ref={toolbarRef}
        className="editor-toolbar"
        role="toolbar"
        aria-label="格式与标点工具栏"
        onPointerDown={(e) => handleToolbarPointerDown(e.nativeEvent)}
        onClickCapture={(e) => {
          if (suppressToolbarClickRef.current) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        <div className="editor-toolbar-inner">
          <ToolbarButton
            label="↶"
            title="撤销"
            disabled={!canUndo}
            onClick={() => editor.chain().focus().undo().run()}
          />
          <ToolbarButton
            label="↷"
            title="重做"
            disabled={!canRedo}
            onClick={() => editor.chain().focus().redo().run()}
          />
          <span className="toolbar-sep" />
          <ToolbarButton
            label="H2"
            title="小标题"
            active={editor.isActive("heading", { level: 2 })}
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          />
          <ToolbarButton
            label="B"
            title="加粗"
            active={editor.isActive("bold")}
            onClick={() => editor.chain().focus().toggleBold().run()}
          />
          <ToolbarButton
            label="I"
            title="斜体"
            active={editor.isActive("italic")}
            onClick={() => editor.chain().focus().toggleItalic().run()}
          />
          <span className="toolbar-sep" />
          <ToolbarButton
            label="引用"
            title="引用"
            wide
            active={editor.isActive("blockquote")}
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
          />
          <ToolbarButton
            label="•"
            title="无序列表"
            active={editor.isActive("bulletList")}
            onClick={() => editor.chain().focus().toggleBulletList().run()}
          />
          <ToolbarButton
            label="1."
            title="有序列表"
            active={editor.isActive("orderedList")}
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
          />
          <ToolbarButton
            label="正文"
            title="正文段落"
            wide
            onClick={() => editor.chain().focus().setParagraph().run()}
          />
          <span className="toolbar-sep" />
          {PUNCTUATION.map((p) => (
            <button
              type="button"
              key={p.mark}
              className="punct-btn"
              title={p.title}
              aria-label={p.title}
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => insertPunctuation(p.mark, p.back ?? 0)}
            >
              {p.mark}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
});

export default ChapterEditor;
