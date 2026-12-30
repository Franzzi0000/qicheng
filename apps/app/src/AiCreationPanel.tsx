import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ModelPickerSheet from "./ModelPickerSheet";
import ConfirmDialog from "./ConfirmDialog";
import LintHitsNotice from "./LintHitsNotice";
import { useAndroidBack } from "./backNav";
import {
  getActiveProfile,
  getContextBudget,
  getProfileLabel,
  getProfileMissingFields,
  isModelConfigured,
  isProfileConfigured,
  loadModelSettings,
  saveModelSettings,
  subscribeModelSettings,
  withProfileModel,
  getProfileModelName,
  type ModelSettings,
} from "./modelConfig";
import { cancelChatCompletion, chatCompletionStream, type ChatMessage } from "./modelClient";
import {
  buildStyleGuideReport,
  lintStylePreferences,
  loadStyleRules,
} from "./stylePreferences";
import { formatLintHits } from "./textLint";
import type { AssetKind, Foreshadowing, InspirationRecord, OutlineNode, WorkAsset } from "./db";
import { namingAssetTarget } from "./workCenter";
import type { SearchableChapter } from "./editorTools";
import { loadAiSession, saveAiSession } from "./db";
import {
  buildChapterMessages,
  buildCreationContext,
  buildDraftRepairMessages,
  buildGuideQuestionMessages,
  buildNamingMessages,
  buildPlanMessages,
  buildRevisionChunkMessages,
  buildRevisionMessages,
  DEFAULT_REFS,
  DEFAULT_TARGET_WORDS,
  hasMeaningfulSession,
  htmlToPlainText,
  joinRevisionChunks,
  makeInitialGuideTurn,
  NAMING_CATEGORIES,
  namingCategoryMeta,
  parseChapterResult,
  parseGuideReply,
  parseNamingResult,
  parsePlan,
  splitRevisionChunks,
  textToChapterHtml,
  type ChapterCatalogItem,
  type CreationMode,
  type CreationReferenceOptions,
  type CreationSessionData,
  type CreationSource,
  type GuideTurn,
  type NamingCategory,
  type NamingItem,
  type NamingState,
} from "./aiCreation";

export type CreationApplyAction = "write" | "append" | "replace" | "new";

export type CreationApplyPayload = {
  action: CreationApplyAction;
  title: string;
  body: string;
  html: string;
};

export type CreationOutlineInput = {
  title: string;
  content: string;
  summary?: string;
  beats?: string[];
};

export type CreationAssetInput = {
  kind: AssetKind;
  title: string;
  content: string;
  summary?: string;
  category?: string;
  meta?: Record<string, string>;
  source?: string;
};

export type CreationOutlineSaveResult = "created" | "updated" | false;

type AiCreationPanelProps = {
  workId: string;
  mode: CreationMode;
  workTitle: string;
  workIntro: string;
  genres: string[];
  assets: WorkAsset[];
  outlineNodes: OutlineNode[];
  inspirations: InspirationRecord[];
  foreshadowings: Foreshadowing[];
  activeChapterId: string | null;
  activeChapterTitle: string;
  getCreationChapters: () => SearchableChapter[];
  getChapterCatalog: () => ChapterCatalogItem[];
  getCurrentHtml: () => string;
  onToast: (msg: string) => void;
  onBusyChange: (busy: boolean) => void;
  onCloseTools: () => void;
  onApplyChapter: (payload: CreationApplyPayload) => Promise<boolean>;
  onSaveOutline: (input: CreationOutlineInput) => Promise<CreationOutlineSaveResult>;
  onAddAsset: (input: CreationAssetInput) => Promise<boolean>;
};

const DEFAULT_NAMING: NamingState = {
  category: "character",
  customCategory: "",
  styleHint: "",
  avoidChars: "",
  extra: "",
  items: [],
  previousNames: [],
};

const WORD_PRESETS = [800, 1500, 2500, 3500];
const NO_MODEL_MESSAGE = "尚未配置模型。请到「设置 → AI 与模型」填写配置。";

function defaultData(mode: CreationMode): CreationSessionData {
  return {
    version: 1,
    mode,
    step: mode === "guide" ? "guide" : mode === "naming" ? "naming" : "setup",
    input: "",
    title: "",
    targetWords: DEFAULT_TARGET_WORDS,
    pov: "auto",
    usePlanFirst: mode === "idea",
    refs: { ...DEFAULT_REFS },
    planTitle: "",
    planText: "",
    resultTitle: "",
    resultBody: "",
    followUp: "",
    guideMessages: [],
    guidedInput: "",
    naming: { ...DEFAULT_NAMING, items: [], previousNames: [] },
  };
}

function normalizeLoadedSession(parsed: Partial<CreationSessionData>, mode: CreationMode): CreationSessionData {
  const base = defaultData(mode);
  const refs: CreationReferenceOptions = { ...base.refs!, ...(parsed.refs ?? {}) };
  const naming: NamingState = {
    ...base.naming!,
    ...(parsed.naming ?? {}),
    items: Array.isArray(parsed.naming?.items) ? parsed.naming!.items : [],
    previousNames: Array.isArray(parsed.naming?.previousNames) ? parsed.naming!.previousNames : [],
  };
  let step = parsed.step ?? base.step;
  if (mode === "guide") {
    if (step !== "plan" && step !== "chapter") step = "guide";
    if (step === "plan" && !parsed.planText) step = "guide";
    if (step === "chapter" && !parsed.resultBody) step = parsed.planText ? "plan" : "guide";
  } else if (mode === "naming") {
    step = "naming";
  } else {
    if (step === "plan" && !parsed.planText) step = "setup";
    if (step === "chapter" && !parsed.resultBody) step = parsed.planText ? "plan" : "setup";
    if (step !== "setup" && step !== "plan" && step !== "chapter") step = "setup";
  }
  return {
    ...base,
    ...parsed,
    version: 1,
    mode,
    step,
    refs,
    naming,
    guideMessages: Array.isArray(parsed.guideMessages) ? parsed.guideMessages : [],
    targetWords:
      typeof parsed.targetWords === "number" && parsed.targetWords >= 300
        ? Math.min(8000, Math.round(parsed.targetWords))
        : DEFAULT_TARGET_WORDS,
    pov: parsed.pov === "first" || parsed.pov === "third" ? parsed.pov : "auto",
  };
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 继续使用兼容回退
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export default function AiCreationPanel({
  workId,
  mode,
  workTitle,
  workIntro,
  genres,
  assets,
  outlineNodes,
  inspirations,
  foreshadowings,
  activeChapterId,
  activeChapterTitle,
  getCreationChapters,
  getChapterCatalog,
  getCurrentHtml,
  onToast,
  onBusyChange,
  onCloseTools,
  onApplyChapter,
  onSaveOutline,
  onAddAsset,
}: AiCreationPanelProps) {
  const [data, setData] = useState<CreationSessionData>(() => defaultData(mode));
  const [hydrated, setHydrated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [applyBusy, setApplyBusy] = useState(false);
  const [phaseText, setPhaseText] = useState("");
  const [streamText, setStreamText] = useState("");
  const [reasoningText, setReasoningText] = useState("");
  const [error, setError] = useState("");
  const [modelNote, setModelNote] = useState("");
  const [modelSettings, setModelSettings] = useState<ModelSettings>(() => loadModelSettings());

  useEffect(() => subscribeModelSettings(() => setModelSettings(loadModelSettings())), []);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [outlineSaving, setOutlineSaving] = useState(false);
  const [namingBusy, setNamingBusy] = useState(false);
  const [customWordsDraft, setCustomWordsDraft] = useState("");
  const retryRef = useRef<(() => void) | null>(null);
  const runTokenRef = useRef(0);
  const streamSeqRef = useRef(0);
  const activeReqRef = useRef<string | null>(null);
  const cancelRequestedRef = useRef(false);
  const dataRef = useRef(data);
  dataRef.current = data;
  const hydratedRef = useRef(hydrated);
  hydratedRef.current = hydrated;
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const styleRules = useMemo(() => loadStyleRules(), []);
  const styleGuideReport = useMemo(() => buildStyleGuideReport(styleRules), [styleRules]);
  const styleGuide = styleGuideReport.text;
  const activeModelProfile = getActiveProfile(modelSettings);
  const activeModelMissing = getProfileMissingFields(activeModelProfile);
  const contextBudget = useMemo(() => getContextBudget(activeModelProfile), [activeModelProfile]);

  const refs = useMemo<CreationReferenceOptions>(
    () => ({ ...DEFAULT_REFS, ...(data.refs ?? {}) }),
    [data.refs],
  );

  function buildSource(): CreationSource {
    return {
      workTitle,
      workIntro,
      genres,
      chapters: getCreationChapters(),
      assets,
      outlineNodes,
      inspirations,
      foreshadowings,
      chapterCatalog: getChapterCatalog(),
      styleGuide,
    };
  }

  const builtContext = useMemo(() => {
    const src: CreationSource = {
      workTitle,
      workIntro,
      genres,
      chapters: getCreationChapters(),
      assets,
      outlineNodes,
      inspirations,
      foreshadowings,
      chapterCatalog: getChapterCatalog(),
      styleGuide,
    };
    return buildCreationContext(src, refs, data.input ?? "", {
      maxChars: contextBudget.maxContextChars,
    });
    // getCreationChapters / getChapterCatalog 会在调用时读取编辑器最新正文与章节标题，不需要作为重建依据
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workTitle, workIntro, genres, assets, outlineNodes, inspirations, foreshadowings, styleGuide, refs, data.input, activeChapterId, contextBudget.maxContextChars]);

  const draftLintHits = useMemo(
    () => lintStylePreferences(data.resultBody ?? "", styleRules),
    [data.resultBody, styleRules],
  );
  const revisionChunkCount = useMemo(() => {
    const body = (data.resultBody ?? "").trim();
    if (!body || body.length <= contextBudget.revisionChunkChars) return 1;
    return Math.max(2, splitRevisionChunks(body, contextBudget.revisionChunkChars).length);
  }, [data.resultBody, contextBudget.revisionChunkChars]);

  const creationChapters = getCreationChapters();
  const currentEntry = creationChapters.find((c) => c.isCurrent) ?? null;
  const currentLiveHtml = getCurrentHtml() || currentEntry?.content || "";
  const hasCurrentContent = Boolean(htmlToPlainText(currentLiveHtml).trim());
  const hasActiveChapter = Boolean(activeChapterId);

  const guideMessages = data.guideMessages ?? [];
  const naming = data.naming ?? DEFAULT_NAMING;
  const step = data.step ?? (mode === "guide" ? "guide" : mode === "naming" ? "naming" : "setup");
  const working = busy || applyBusy;

  useEffect(() => {
    onBusyChange(working);
  }, [working, onBusyChange]);

  useEffect(() => {
    return () => onBusyChange(false);
  }, [onBusyChange]);

  // 进入时读取当前章节、当前模式的草稿。
  useEffect(() => {
    let cancelled = false;
    setHydrated(false);
    (async () => {
      try {
        const rec = await loadAiSession(workId, activeChapterId, mode);
        if (cancelled) return;
        if (rec) {
          const parsed = JSON.parse(rec.state) as Partial<CreationSessionData>;
          if (parsed && parsed.version === 1 && parsed.mode === mode) {
            const loaded = normalizeLoadedSession(parsed, mode);
            setData(loaded);
            const words = loaded.targetWords ?? DEFAULT_TARGET_WORDS;
            setCustomWordsDraft(WORD_PRESETS.includes(words) ? "" : String(words));
          } else {
            const fresh = defaultData(mode);
            setData(fresh);
            setCustomWordsDraft("");
          }
        } else {
          setData(defaultData(mode));
          setCustomWordsDraft("");
        }
      } catch {
        if (!cancelled) setData(defaultData(mode));
      } finally {
        if (!cancelled) setHydrated(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workId, activeChapterId, mode]);

  // 引导模式没有历史消息时，先放一个本地开场问题，避免一进来就等待模型。
  useEffect(() => {
    if (!hydrated || mode !== "guide") return;
    if ((dataRef.current.guideMessages?.length ?? 0) > 0) return;
    setData((prev) => ({
      ...prev,
      step: "guide",
      guideMessages: [makeInitialGuideTurn(buildSource())],
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, mode]);

  // 自动保存草稿（关闭弹层或 App 后仍可继续）。
  useEffect(() => {
    if (!hydrated) return;
    if (!hasMeaningfulSession(data)) return;
    const timer = window.setTimeout(() => {
      void saveAiSession({
        workId,
        chapterId: activeChapterId,
        mode,
        state: JSON.stringify(data),
      }).catch(() => {});
    }, 350);
    return () => window.clearTimeout(timer);
  }, [data, hydrated, workId, activeChapterId, mode]);

  useEffect(() => {
    return () => {
      if (hydratedRef.current && hasMeaningfulSession(dataRef.current)) {
        void saveAiSession({
          workId,
          chapterId: activeChapterId,
          mode,
          state: JSON.stringify(dataRef.current),
        }).catch(() => {});
      }
    };
  }, [workId, activeChapterId, mode]);

  useEffect(() => {
    if (!chatScrollRef.current) return;
    chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
  }, [guideMessages.length, busy]);

  useAndroidBack(() => {
    if (modelPickerOpen) {
      setModelPickerOpen(false);
      return true;
    }
    if (confirmReplace) {
      if (!applyBusy) setConfirmReplace(false);
      return true;
    }
    return false;
  });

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
    setModelNote("");
    onToast(`已切换到模型：${getProfileLabel(profile)}`);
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
    setModelNote("");
    const updated = next.profiles.find((p) => p.id === profileId) ?? profile;
    onToast(`已切换模型：${getProfileLabel(updated)}`);
  }

  function openModelPicker() {
    if (busy || applyBusy) {
      onToast("生成结束后可切换模型");
      return;
    }
    setModelPickerOpen(true);
  }

  function updateData(patch: Partial<CreationSessionData>) {
    setData((prev) => ({ ...prev, ...patch }));
  }

  function updateNaming(patch: Partial<NamingState>) {
    setData((prev) => ({
      ...prev,
      naming: { ...(prev.naming ?? DEFAULT_NAMING), ...patch },
    }));
  }

  async function streamCompletion(
    messages: ChatMessage[],
    temperature: number,
    label: string,
  ): Promise<{ raw: string; cancelled: boolean }> {
    const settings = loadModelSettings();
    setModelSettings(settings);
    if (!isModelConfigured(settings)) throw new Error(NO_MODEL_MESSAGE);
    const runId = ++runTokenRef.current;
    cancelRequestedRef.current = false;
    const requestId = `nwc-${Date.now().toString(36)}-${++streamSeqRef.current}`;
    activeReqRef.current = requestId;
    let raw = "";
    setError("");
    setBusy(true);
    setPhaseText(label);
    setStreamText("");
    setReasoningText("");
    setModelNote("");
    try {
      await chatCompletionStream(settings, messages, {
        temperature,
        requestId,
        onDelta: (delta) => {
          if (runTokenRef.current !== runId) return;
          raw += delta;
          setStreamText(raw);
        },
        onReasoning: (delta) => {
          if (runTokenRef.current !== runId) return;
          setReasoningText((prev) => prev + delta);
        },
        onFallback: (info) => {
          if (runTokenRef.current !== runId) return;
          raw = "";
          setStreamText("");
          setReasoningText("");
          setModelNote(
            `「${info.fromName}」调用失败（${info.reason}），本次实际使用「${info.toName}」生成。`,
          );
        },
      });
      return { raw, cancelled: cancelRequestedRef.current };
    } catch (err) {
      if (cancelRequestedRef.current) return { raw, cancelled: true };
      throw err;
    } finally {
      if (activeReqRef.current === requestId) activeReqRef.current = null;
      if (runTokenRef.current === runId) {
        setBusy(false);
        setPhaseText("");
        setStreamText("");
        setReasoningText("");
      }
    }
  }

  function cancelGeneration() {
    if (!busy) return;
    cancelRequestedRef.current = true;
    setPhaseText("正在停止…");
    const id = activeReqRef.current;
    if (id) void cancelChatCompletion(id);
  }

  async function runPlanTask(
    sourceLabel: "灵感" | "粗纲" | "引导问答",
    input: string,
    turns?: GuideTurn[],
  ) {
    retryRef.current = () => void runPlanTask(sourceLabel, input, turns);
    setError("");
    try {
      const focus = input || (turns ?? []).map((t) => t.text).join(" ");
      const ctx = buildCreationContext(buildSource(), refs, focus, {
        maxChars: contextBudget.maxContextChars,
        includeStyleGuide: false,
      });
      const messages = buildPlanMessages({
        contextText: ctx.text,
        sourceLabel,
        input,
        targetWords: dataRef.current.targetWords ?? DEFAULT_TARGET_WORDS,
        guideTurns: turns,
      });
      const { raw, cancelled } = await streamCompletion(messages, 0.75, "正在整理章节方案…");
      if (!raw.trim()) {
        if (cancelled) {
          setError("已停止生成，还没有可用的章节方案，可以重试。");
          return;
        }
        throw new Error("模型返回了空内容，请重试或更换模型。");
      }
      const plan = parsePlan(raw);
      setData((prev) => ({
        ...prev,
        step: "plan",
        planTitle: plan.title || prev.planTitle || "",
        planText: plan.planText,
      }));
      if (cancelled) {
        setError("已停止生成，已保留目前解析出的方案，可修改后再写正文。");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function runChapterTask(briefText: string, title: string) {
    retryRef.current = () => void runChapterTask(briefText, title);
    setError("");
    try {
      const ctx = buildCreationContext(buildSource(), refs, briefText, {
        maxChars: contextBudget.maxContextChars,
      });
      const messages = buildChapterMessages({
        contextText: ctx.text,
        briefText,
        title,
        targetWords: dataRef.current.targetWords ?? DEFAULT_TARGET_WORDS,
        pov: dataRef.current.pov ?? "auto",
      });
      const { raw, cancelled } = await streamCompletion(messages, 0.82, "正在写本章正文…");
      if (!raw.trim()) {
        if (cancelled) {
          setError("已停止生成，还没有可用的正文，可以重试。");
          return;
        }
        throw new Error("模型返回了空内容，请重试或更换模型。");
      }
      const parsed = parseChapterResult(raw);
      if (!parsed.body) throw new Error("模型没有返回可用正文，请重试。");
      setData((prev) => ({
        ...prev,
        step: "chapter",
        resultTitle: parsed.title || title || prev.planTitle || "",
        resultBody: parsed.body,
        followUp: "",
      }));
      if (cancelled) {
        setError("已停止生成，已保留当前生成的正文，可修改或重新生成。");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function runGuideNext(turns: GuideTurn[]) {
    retryRef.current = () => void runGuideNext(turns);
    setError("");
    try {
      const ctx = buildCreationContext(
        buildSource(),
        refs,
        turns.map((t) => t.text).join(" "),
        { maxChars: contextBudget.maxContextChars, includeStyleGuide: false },
      );
      const messages = buildGuideQuestionMessages({ contextText: ctx.text, turns });
      const { raw, cancelled } = await streamCompletion(messages, 0.72, "正在想下一个问题…");
      if (cancelled) {
        setError("已停止生成，可以重新发送回答。");
        return;
      }
      if (!raw.trim()) {
        throw new Error("模型返回了空内容，请重试。");
      }
      const reply = parseGuideReply(raw);
      const question = reply.question || raw.trim();
      setData((prev) => ({
        ...prev,
        guideMessages: [
          ...(prev.guideMessages ?? []),
          { role: "assistant" as const, text: question, options: reply.options },
        ],
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function submitGuideAnswer(text: string) {
    const ans = text.trim();
    if (!ans || busy) return;
    const turns: GuideTurn[] = [...guideMessages, { role: "user", text: ans }];
    setData((prev) => ({ ...prev, guideMessages: turns, guidedInput: "" }));
    void runGuideNext(turns);
  }

  function runGuideSummary() {
    if (guideMessages.length <= 1) {
      onToast("先回答一两个问题，AI 才能整理成章节方案");
      return;
    }
    void runPlanTask("引导问答", "", guideMessages);
  }

  async function runRevisionTask() {
    const instruction = (dataRef.current.followUp ?? "").trim();
    const previousBody = (dataRef.current.resultBody ?? "").trim();
    if (!instruction || !previousBody) return;
    const briefText =
      (dataRef.current.planText ?? "").trim() ||
      (dataRef.current.input ?? "").trim();
    retryRef.current = () => void runRevisionTask();
    setError("");
    try {
      const ctx = buildCreationContext(buildSource(), refs, instruction, {
        maxChars: contextBudget.maxContextChars,
      });
      const title = dataRef.current.resultTitle ?? "";
      const targetWords = dataRef.current.targetWords ?? DEFAULT_TARGET_WORDS;
      const pov = dataRef.current.pov ?? "auto";
      const chunkChars = contextBudget.revisionChunkChars;
      const chunks = previousBody.length > chunkChars
        ? splitRevisionChunks(previousBody, chunkChars)
        : [];

      if (chunks.length > 1) {
        // 长章按段落分块修订：避免旧版 7000 字硬截断丢结尾，也避免超出本地模型上下文。
        const revised: string[] = [];
        for (let i = 0; i < chunks.length; i += 1) {
          const messages = buildRevisionChunkMessages({
            contextText: ctx.text,
            title,
            instruction,
            segmentText: chunks[i],
            segmentIndex: i + 1,
            segmentTotal: chunks.length,
            targetWords,
            pov,
          });
          const { raw, cancelled } = await streamCompletion(
            messages,
            0.78,
            `正在按意见分段修改正文（${i + 1}/${chunks.length}）…`,
          );
          if (cancelled) {
            setError(`已停止修改：第 ${i + 1}/${chunks.length} 段尚未完成，修改前的正文仍保留。`);
            return;
          }
          if (!raw.trim()) {
            throw new Error(`第 ${i + 1}/${chunks.length} 段返回了空内容，修改前的正文仍保留，可重试。`);
          }
          const parsedChunk = parseChapterResult(raw);
          const piece = (parsedChunk.body || raw).trim();
          if (!piece) {
            throw new Error(`第 ${i + 1}/${chunks.length} 段没有返回可用正文，修改前的正文仍保留。`);
          }
          revised.push(piece);
        }
        const joined = joinRevisionChunks(revised);
        if (!joined.trim()) throw new Error("模型没有返回可用正文，请重试。");
        setData((prev) => ({
          ...prev,
          resultBody: joined,
          followUp: "",
        }));
        onToast(`已完成 ${chunks.length} 段修订，未改动原方案标题`);
        return;
      }

      const messages = buildRevisionMessages({
        contextText: ctx.text,
        briefText,
        title,
        previousBody,
        instruction,
        targetWords,
        pov,
      });
      const { raw, cancelled } = await streamCompletion(messages, 0.8, "正在按意见修改正文…");
      if (cancelled) {
        setError("已停止修改，修改前的正文仍保留。");
        return;
      }
      if (!raw.trim()) {
        throw new Error("模型返回了空内容，请重试或更换模型。");
      }
      const parsed = parseChapterResult(raw);
      if (!parsed.body) throw new Error("模型没有返回可用正文，请重试。");
      setData((prev) => ({
        ...prev,
        resultTitle: parsed.title || prev.resultTitle || "",
        resultBody: parsed.body,
        followUp: "",
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function runDraftRepairTask() {
    const draft = (dataRef.current.resultBody ?? "").trim();
    if (!draft) return;
    const rules = loadStyleRules();
    const hits = lintStylePreferences(draft, rules);
    if (hits.length === 0) {
      onToast("当前草稿未命中已启用的行文偏好");
      return;
    }
    retryRef.current = () => void runDraftRepairTask();
    setError("");
    try {
      const report = buildStyleGuideReport(rules);
      const messages = buildDraftRepairMessages({
        draftText: draft,
        lintSummary: formatLintHits(hits),
        styleGuide: report.text,
      });
      const { raw, cancelled } = await streamCompletion(
        messages,
        0.68,
        `正在按行文偏好修正草稿（命中 ${hits.length} 类）…`,
      );
      if (cancelled) {
        setError("已停止按偏好修正，当前草稿仍保留。");
        return;
      }
      if (!raw.trim()) throw new Error("模型返回了空内容，请重试或更换模型。");
      const parsed = parseChapterResult(raw);
      if (!parsed.body) throw new Error("模型没有返回可用正文，请重试。");
      setData((prev) => ({
        ...prev,
        resultTitle: parsed.title || prev.resultTitle || "",
        resultBody: parsed.body,
      }));
      const after = lintStylePreferences(parsed.body, rules);
      onToast(
        after.length === 0
          ? "已按行文偏好修正，本地复查未再命中"
          : `已按行文偏好修正一轮，本地复查还剩 ${after.length} 类提示`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function runNamingTask() {
    const currentNaming = dataRef.current.naming ?? DEFAULT_NAMING;
    const existingNames = Array.from(
      new Set(
        assets
          .flatMap((a) => [a.title, ...a.aliases])
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    );
    retryRef.current = () => void runNamingTask();
    setError("");
    try {
      const messages = buildNamingMessages({
        category: currentNaming.category,
        customCategory: currentNaming.customCategory,
        workTitle,
        genres,
        styleHint: currentNaming.styleHint,
        avoidChars: currentNaming.avoidChars,
        extra: currentNaming.extra,
        existingNames,
        previousNames: currentNaming.previousNames,
        count: 12,
      });
      const { raw, cancelled } = await streamCompletion(messages, 0.9, "正在构思名称…");
      if (!raw.trim()) {
        if (cancelled) {
          setError("已停止生成，还没有可用的名称，可以重试。");
          return;
        }
        throw new Error("模型返回了空内容，请重试或更换模型。");
      }
      const items = parseNamingResult(raw, existingNames, currentNaming.previousNames);
      if (!items.length) {
        if (cancelled) {
          setError("已停止生成，还没有可用的名称，可以重试。");
          return;
        }
        throw new Error("没有解析出可用名称，请重试或调整描述。");
      }
      setData((prev) => {
        const n = prev.naming ?? DEFAULT_NAMING;
        const mergedPrev = Array.from(
          new Set([...n.previousNames, ...items.map((item) => item.name)]),
        ).slice(-80);
        return { ...prev, naming: { ...n, items, previousNames: mergedPrev } };
      });
      if (cancelled) setError("已停止生成，已保留目前解析出的名称。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function handleSetupPrimary() {
    const input = (data.input ?? "").trim();
    if (!input) {
      setError(mode === "idea" ? "先写一句灵感，再让 AI 整理成章节方案。" : "先写下本章大概剧情，再让 AI 扩写。");
      retryRef.current = null;
      return;
    }
    const planFirst = data.usePlanFirst ?? (mode === "idea");
    if (planFirst) {
      void runPlanTask(mode === "idea" ? "灵感" : "粗纲", input);
    } else {
      void runChapterTask(input, "");
    }
  }

  function handlePlanToChapter() {
    const planText = (data.planText ?? "").trim();
    if (!planText) return;
    void runChapterTask(planText, (data.planTitle ?? "").trim());
  }

  function handleRegeneratePlan() {
    if (mode === "guide") {
      runGuideSummary();
    } else {
      void runPlanTask(mode === "idea" ? "灵感" : "粗纲", data.input ?? "");
    }
  }

  function handleRegenerateChapter() {
    const brief = (data.planText ?? "").trim() || (data.input ?? "").trim();
    const title = data.planText ? (data.planTitle ?? "") : "";
    if (!brief) return;
    void runChapterTask(brief, title);
  }

  async function savePlanAsOutline() {
    const title = (data.planTitle ?? "").trim() || "AI 章节方案";
    const content = (data.planText ?? "").trim();
    if (!content || outlineSaving) return;
    const parsed = parsePlan(content);
    setOutlineSaving(true);
    try {
      const result = await onSaveOutline({
        title,
        content,
        summary: parsed.summary || content.slice(0, 160),
        beats: parsed.beats,
      });
      if (result) {
        onToast(result === "updated" ? `已更新作品大纲「${title}」` : `已存为作品大纲「${title}」`);
      }
    } finally {
      setOutlineSaving(false);
    }
  }

  async function syncChapterOutline() {
    const body = (data.resultBody ?? "").trim();
    if (!body || outlineSaving) return;
    const plan = (data.planText ?? "").trim();
    const parsed = plan ? parsePlan(plan) : null;
    const title =
      (data.resultTitle ?? "").trim() ||
      (data.planTitle ?? "").trim() ||
      activeChapterTitle.trim() ||
      "AI 章节大纲";
    const summary = parsed?.summary || `${body.replace(/\s+/g, " ").slice(0, 150)}…`;
    setOutlineSaving(true);
    try {
      const result = await onSaveOutline({
        title,
        content: plan || body,
        summary,
        beats: parsed?.beats ?? [],
      });
      if (result) {
        onToast(result === "updated" ? "已同步为本章大纲" : "已存为本章大纲");
      }
    } finally {
      setOutlineSaving(false);
    }
  }

  async function applyResult(action: CreationApplyAction) {
    if (applyBusy || busy) return;
    const body = (data.resultBody ?? "").trim();
    if (!body) return;
    const html = textToChapterHtml(body);
    setApplyBusy(true);
    try {
      const ok = await onApplyChapter({
        action,
        title: (data.resultTitle ?? "").trim(),
        body,
        html,
      });
      if (ok) {
        setConfirmReplace(false);
        onCloseTools();
      }
    } finally {
      setApplyBusy(false);
    }
  }

  async function copyResult() {
    const body = (data.resultBody ?? "").trim();
    if (!body) return;
    const ok = await copyToClipboard(body);
    onToast(ok ? "已复制正文" : "复制失败，请长按正文手动复制");
  }

  async function addNamingItem(index: number) {
    const current = dataRef.current.naming ?? DEFAULT_NAMING;
    const item = current.items[index];
    if (!item || item.added) return;
    const target = namingAssetTarget(current.category, current.customCategory);
    const ok = await onAddAsset({
      kind: target.kind,
      title: item.name,
      content: "",
      summary: item.meaning ? `AI 起名：${item.meaning}` : "由 AI 起名加入，待补充档案。",
      category: target.category,
      meta: {},
      source: "ai-naming",
    });
    if (ok) {
      setData((prev) =>
        prev.naming
          ? {
              ...prev,
              naming: {
                ...prev.naming,
                items: prev.naming.items.map((it, i) =>
                  i === index ? { ...it, added: true } : it,
                ),
              },
            }
          : prev,
      );
    }
  }

  async function addAllNamingItems() {
    const current = dataRef.current.naming ?? DEFAULT_NAMING;
    if (namingBusy) return;
    const pending = current.items.filter(
      (item) => !item.added && !existingNameSet.has(item.name.trim().toLowerCase()),
    );
    if (!pending.length) return;
    setNamingBusy(true);
    const target = namingAssetTarget(current.category, current.customCategory);
    const addedNames = new Set<string>();
    let count = 0;
    try {
      for (const item of pending) {
        const ok = await onAddAsset({
          kind: target.kind,
          title: item.name,
          content: "",
          summary: item.meaning ? `AI 起名：${item.meaning}` : "由 AI 起名加入，待补充档案。",
          category: target.category,
          meta: {},
          source: "ai-naming",
        });
        if (ok) {
          addedNames.add(item.name);
          count += 1;
        }
      }
    } finally {
      setNamingBusy(false);
    }
    if (addedNames.size) {
      setData((prev) =>
        prev.naming
          ? {
              ...prev,
              naming: {
                ...prev.naming,
                items: prev.naming.items.map((it) =>
                  addedNames.has(it.name) ? { ...it, added: true } : it,
                ),
              },
            }
          : prev,
      );
      onToast(`已加入作品中心 ${count} 个名称`);
    }
  }

  const existingNameSet = useMemo(
    () =>
      new Set(
        assets
          .flatMap((a) => [a.title, ...a.aliases])
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      ),
    [assets],
  );

  const hasRefContent =
    Boolean(assets.length) ||
    outlineNodes.length > 0 ||
    inspirations.some((item) => item.status !== "archived");
  const refLabel = (() => {
    const settingCount = builtContext.lore + builtContext.outline + builtContext.style;
    if (!hasRefContent) return "作品设定（暂无）";
    const pieces = [
      builtContext.characters ? `${builtContext.characters} 人物` : "",
      builtContext.outline ? `大纲 ${builtContext.outline}` : "",
      builtContext.lore ? `设定 ${builtContext.lore}` : "",
      builtContext.inspiration ? `关联灵感 ${builtContext.inspiration}` : "",
    ].filter(Boolean);
    if (builtContext.style) pieces.push("文风资料");
    return `作品设定（${pieces.length ? pieces.join(" / ") : `${settingCount} 条`}）`;
  })();
  const hasPrevChapter = creationChapters.some((c) => !c.isCurrent);
  const currentEmpty = !hasCurrentContent;
  const hasForeshadowings = foreshadowings.some((item) => item.status !== "abandoned");
  const foreshadowRefOn = refs.foreshadowing !== false;
  const foreshadowRefLabel = !hasForeshadowings
    ? "伏笔提醒（暂无）"
    : foreshadowRefOn
      ? builtContext.foreshadowing > 0
        ? `伏笔提醒（${builtContext.foreshadowing} 条）`
        : "伏笔提醒（本章暂无关联）"
      : "伏笔提醒（已关闭）";

  function toggleRef(key: keyof CreationReferenceOptions) {
    updateData({ refs: { ...refs, [key]: refs[key] === false } });
  }

  const modelChip = (
    <div className="creation-topline">
      <button
        type="button"
        className={`ai-model-chip${activeModelMissing.length ? " warn" : ""}`}
        disabled={working}
        onClick={openModelPicker}
      >
        {activeModelMissing.length
          ? "模型未完整 ▾"
          : `模型：${getProfileLabel(activeModelProfile)} ▾`}
      </button>
      <span className="creation-chapter-chip">
        {hasActiveChapter
          ? `当前章：${activeChapterTitle || "未命名章节"}`
          : "尚未打开章节"}
      </span>
    </div>
  );

  if (!hydrated) {
    return (
      <div className="creation-panel">
        {modelChip}
        <p className="tool-empty">正在恢复创作草稿…</p>
      </div>
    );
  }

  const streamingView = (
    <div className="creation-busy">
      <div className="creation-busy-head">
        <span>{phaseText || "正在生成…"}</span>
        <button type="button" className="ghost" onClick={cancelGeneration}>
          停止
        </button>
      </div>
      {modelNote ? <p className="creation-model-note">{modelNote}</p> : null}
      {reasoningText ? (
        <details className="creation-thinking">
          <summary>查看思考过程</summary>
          <pre>{reasoningText}</pre>
        </details>
      ) : null}
      <pre className="creation-stream-box">{streamText || "正在等待模型输出…"}</pre>
    </div>
  );

  const errorView = error ? (
    <div className="creation-error" role="alert">
      <p>{error}</p>
      <div className="creation-error-actions">
        {retryRef.current && !busy ? (
          <button
            type="button"
            className="ghost"
            onClick={() => {
              const fn = retryRef.current;
              setError("");
              fn?.();
            }}
          >
            重试
          </button>
        ) : null}
        <button type="button" className="ghost" onClick={() => setError("")}>
          关闭
        </button>
      </div>
    </div>
  ) : null;

  return (
    <div className="creation-panel">
      {modelChip}
      {modelNote && !busy ? <p className="creation-model-note">{modelNote}</p> : null}

      {busy ? (
        streamingView
      ) : (
        <>
          {errorView}

          {step === "setup" && (mode === "idea" || mode === "brief") ? (
            <div className="tool-pane creation-pane creation-setup-pane">
              <p className="tool-hint creation-setup-hint">
                {mode === "idea"
                  ? "写下一句话灵感，AI 会结合作品设定与大纲，先整理成章节方案或直接扩写成正文。"
                  : "写下本章的大概剧情或几个情节节点，AI 会按你的走向扩写成完整正文。"}
              </p>
              <div className="creation-setup-grid">
              <label className="tool-field creation-setup-input">
                <span>{mode === "idea" ? "一句话灵感" : "本章剧情粗纲"}</span>
                <textarea
                  className="tool-textarea creation-input-area"
                  rows={mode === "idea" ? 3 : 6}
                  value={data.input ?? ""}
                  placeholder={
                    mode === "idea"
                      ? "写下核心想法即可，比如主角想要什么、遇到什么阻碍、希望走向什么结局。"
                      : "按顺序写下本章关键节点，例如：\n1. 开场：人物此时想要做什么\n2. 发展：出现什么阻碍或意外\n3. 转折：哪件事改变了局面\n4. 收束：留下什么结果或悬念"
                  }
                  onChange={(e) => updateData({ input: e.target.value })}
                />
              </label>

              <div className="creation-setting-block creation-setup-settings">
                <div className="creation-setting-item">
                  <div className="tool-field-row">
                    <span className="tool-field-label">目标字数</span>
                    <span className="creation-word-count">
                      当前约 {data.targetWords ?? DEFAULT_TARGET_WORDS} 字
                    </span>
                  </div>
                  <div className="creation-chips">
                    {WORD_PRESETS.map((n) => (
                      <button
                        type="button"
                        key={n}
                        className={`creation-chip${(data.targetWords ?? DEFAULT_TARGET_WORDS) === n ? " on" : ""}`}
                        onClick={() => {
                          setCustomWordsDraft("");
                          updateData({ targetWords: n });
                        }}
                      >
                        {n}
                      </button>
                    ))}
                    <input
                      type="text"
                      inputMode="numeric"
                      className="creation-custom-words"
                      placeholder="自定义"
                      value={customWordsDraft}
                      aria-label="自定义目标字数（300 到 8000）"
                      onChange={(e) => {
                        setCustomWordsDraft(e.target.value.replace(/[^0-9]/g, "").slice(0, 4));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      onBlur={() => {
                        const raw = customWordsDraft.trim();
                        if (!raw) return;
                        const n = Number(raw);
                        if (!Number.isFinite(n)) return;
                        const clamped = Math.max(300, Math.min(8000, Math.round(n)));
                        setCustomWordsDraft(WORD_PRESETS.includes(clamped) ? "" : String(clamped));
                        updateData({ targetWords: clamped });
                      }}
                    />
                  </div>
                </div>
                <div className="tool-field-row">
                  <span className="tool-field-label">人称视角</span>
                  <div className="creation-chips">
                    {(
                      [
                        ["auto", "自动"],
                        ["first", "第一人称"],
                        ["third", "第三人称"],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        type="button"
                        key={value}
                        className={`creation-chip${(data.pov ?? "auto") === value ? " on" : ""}`}
                        onClick={() => updateData({ pov: value })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <label className="creation-toggle creation-setup-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(data.usePlanFirst)}
                  onChange={(e) => updateData({ usePlanFirst: e.target.checked })}
                />
                <span>
                  {mode === "idea"
                    ? "先出章节方案，确认后再写正文（推荐）"
                    : "先把粗纲整理成细纲，再写正文"}
                </span>
              </label>

              <div className="creation-ref-card creation-setup-ref">
                <div className="creation-ref-title">本次参考</div>
                <div className="creation-ref-toggles">
                  <label className="creation-check">
                    <input
                      type="checkbox"
                      checked={refs.assets}
                      disabled={!hasRefContent}
                      onChange={() => toggleRef("assets")}
                    />
                    <span>{refLabel}</span>
                  </label>
                  <label className="creation-check">
                    <input
                      type="checkbox"
                      checked={foreshadowRefOn}
                      disabled={!hasForeshadowings}
                      onChange={() => toggleRef("foreshadowing")}
                    />
                    <span>{foreshadowRefLabel}</span>
                  </label>
                  <label className="creation-check">
                    <input
                      type="checkbox"
                      checked={refs.prevChapter}
                      disabled={!hasPrevChapter}
                      onChange={() => toggleRef("prevChapter")}
                    />
                    <span>上一章结尾{hasPrevChapter ? "" : "（暂无）"}</span>
                  </label>
                  <label className="creation-check">
                    <input
                      type="checkbox"
                      checked={refs.currentChapter}
                      disabled={currentEmpty}
                      onChange={() => toggleRef("currentChapter")}
                    />
                    <span>当前章已有内容{currentEmpty ? "（暂无）" : ""}</span>
                  </label>
                  <label className="creation-check">
                    <input
                      type="checkbox"
                      checked={refs.styleGuide}
                      disabled={!styleGuide.trim()}
                      onChange={() => toggleRef("styleGuide")}
                    />
                    <span>作者行文偏好{styleGuide.trim() ? "" : "（暂无）"}</span>
                  </label>
                </div>
                <details className="creation-ref-details">
                  <summary>
                    查看将发送的参考内容（约 {builtContext.text.length} 字 · 约 {builtContext.estimatedTokens} tokens）
                  </summary>
                  <div className={`creation-budget-line${builtContext.omitted.length ? " warn" : ""}`}>
                    <span>
                      当前模型上下文 {contextBudget.contextWindow.toLocaleString()} tokens · 写前参考上限约{" "}
                      {builtContext.maxChars.toLocaleString()} 字 · 实际 {builtContext.text.length} 字
                    </span>
                    {builtContext.omitted.length > 0 ? (
                      <span>已按预算截短 / 省略：{builtContext.omitted.join("；")}</span>
                    ) : (
                      <span>已完整装入；如需带入更多资料，可到「设置 → AI 与模型」核对上下文长度。</span>
                    )}
                  </div>
                  <pre>{builtContext.text || "暂无参考内容，将只依据你的输入写作。"}</pre>
                </details>
              </div>

              <button
                type="button"
                className="primary tool-main-btn creation-setup-submit"
                onClick={handleSetupPrimary}
              >
                {data.usePlanFirst
                  ? "先生成章节方案"
                  : mode === "idea"
                    ? "直接写正文"
                    : "直接写正文"}
              </button>
              </div>
              <p className="tool-note creation-setup-note">
                生成结果先进入预览，不会自动覆盖正文；写前参考会按当前模型的上下文长度（约{" "}
                {contextBudget.contextWindow.toLocaleString()} tokens）优先保留本章大纲、人物设定、本章伏笔与当前章内容，超出预算时自动截短并标明。生成章节方案与引导问答时不携带行文偏好，只写正文时注入。
              </p>
            </div>
          ) : null}

          {step === "plan" && (mode === "idea" || mode === "brief" || mode === "guide") ? (
            <div className="tool-pane creation-pane">
              <p className="tool-hint">章节方案可以直接修改；确认后让 AI 按方案写完整正文。</p>
              <label className="tool-field">
                <span>建议标题</span>
                <input
                  type="text"
                  className="tool-input"
                  value={data.planTitle ?? ""}
                  placeholder="留空则由 AI 在正文里重新起标题"
                  onChange={(e) => updateData({ planTitle: e.target.value })}
                />
              </label>
              <label className="tool-field">
                <span>章节方案（可修改）</span>
                <textarea
                  className="tool-textarea creation-plan-area"
                  rows={13}
                  value={data.planText ?? ""}
                  onChange={(e) => updateData({ planText: e.target.value })}
                />
              </label>
              <button
                type="button"
                className="primary tool-main-btn"
                disabled={!(data.planText ?? "").trim()}
                onClick={handlePlanToChapter}
              >
                按这个写本章
              </button>
              <div className="creation-dual-btns">
                <button type="button" className="ghost tool-secondary-btn" onClick={() => void savePlanAsOutline()}>
                  存为作品大纲
                </button>
                <button type="button" className="ghost tool-secondary-btn" onClick={handleRegeneratePlan}>
                  重新生成方案
                </button>
              </div>
              <button
                type="button"
                className="creation-back-link"
                onClick={() => updateData({ step: mode === "guide" ? "guide" : "setup" })}
              >
                {mode === "guide" ? "← 返回继续聊" : "← 返回修改"}
              </button>
              <p className="tool-note">
                「存为作品大纲」会写入「作品 → 大纲」，之后写其他章节也能作为参考。
              </p>
            </div>
          ) : null}

          {step === "chapter" ? (
            <div className="tool-pane creation-pane">
              <div className="creation-result-head">
                <span className="tool-field-label">AI 生成正文</span>
                <span className="creation-word-count">
                  约 {data.resultBody ? data.resultBody.replace(/\s+/g, "").length : 0} 字
                </span>
              </div>
              <label className="tool-field">
                <span>建议标题（另存新章节时使用）</span>
                <input
                  type="text"
                  className="tool-input"
                  value={data.resultTitle ?? ""}
                  placeholder="填写章节标题，可留空自动生成"
                  onChange={(e) => updateData({ resultTitle: e.target.value })}
                />
              </label>
              <div className="creation-result-preview" aria-label="AI 生成正文预览">
                {(data.resultBody ?? "")
                  .split(/\n+/)
                  .map((p) => p.trim())
                  .filter(Boolean)
                  .map((p, index) => (
                    <p key={index}>{p}</p>
                  ))}
              </div>

              {draftLintHits.length > 0 ? (
                <LintHitsNotice
                  hits={draftLintHits}
                  compact
                  onRepair={() => void runDraftRepairTask()}
                  repairLabel="按偏好再修一轮"
                  repairing={busy && phaseText.includes("行文偏好")}
                  repairDisabled={busy}
                />
              ) : (data.resultBody ?? "").trim() ? (
                <div className="lint-clean-note">
                  本地复查未命中已启用的行文偏好；仍建议通读一遍再做结构调整。
                </div>
              ) : null}

              <div className="creation-revise">
                <label className="tool-field">
                  <span>按意见再改一轮（可选）</span>
                  <textarea
                    className="tool-textarea"
                    rows={2}
                    value={data.followUp ?? ""}
                    placeholder="例如：冲突再强一点，对话多一些，结尾留悬念"
                    onChange={(e) => updateData({ followUp: e.target.value })}
                  />
                </label>
                {revisionChunkCount > 1 ? (
                  <p className="tool-hint creation-revise-note">
                    本章约 {(data.resultBody ?? "").replace(/\s+/g, "").length} 字，超过当前模型单次修订预算（约{" "}
                    {contextBudget.revisionChunkChars} 字）；将按段落分 {revisionChunkCount}{" "}
                    段依次修改后合并，避免结尾被截断。
                  </p>
                ) : null}
                <div className="creation-dual-btns">
                  <button
                    type="button"
                    className="ghost tool-secondary-btn"
                    disabled={!(data.followUp ?? "").trim()}
                    onClick={() => void runRevisionTask()}
                  >
                    按意见修改
                  </button>
                  <button
                    type="button"
                    className="ghost tool-secondary-btn"
                    onClick={handleRegenerateChapter}
                  >
                    重新生成
                  </button>
                </div>
              </div>

              <div className="creation-sticky-actions">
                {hasActiveChapter && currentEmpty ? (
                  <button
                    type="button"
                    className="primary tool-main-btn"
                    disabled={applyBusy}
                    onClick={() => void applyResult("write")}
                  >
                    {applyBusy ? "写入中…" : "写入本章"}
                  </button>
                ) : null}
                {hasActiveChapter && !currentEmpty ? (
                  <button
                    type="button"
                    className="primary tool-main-btn"
                    disabled={applyBusy}
                    onClick={() => void applyResult("append")}
                  >
                    {applyBusy ? "追加中…" : "追加到本章末尾"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className={`ghost tool-secondary-btn${!hasActiveChapter ? " primary" : ""}`}
                  disabled={applyBusy}
                  onClick={() => void applyResult("new")}
                >
                  {applyBusy ? "处理中…" : "另存为新章节"}
                </button>
                <div className="creation-sub-actions">
                  <button type="button" className="ghost creation-mini-btn" onClick={() => void copyResult()}>
                    复制正文
                  </button>
                  {hasActiveChapter ? (
                    <button
                      type="button"
                      className="ghost creation-mini-btn"
                      disabled={outlineSaving}
                      onClick={() => void syncChapterOutline()}
                    >
                      {outlineSaving ? "同步中…" : "存为本章大纲"}
                    </button>
                  ) : null}
                  {hasActiveChapter && !currentEmpty ? (
                    <button
                      type="button"
                      className="ghost creation-mini-btn is-danger"
                      onClick={() => setConfirmReplace(true)}
                    >
                      替换本章正文
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="ghost creation-mini-btn"
                    onClick={() =>
                      updateData({
                        step: data.planText ? "plan" : mode === "guide" ? "guide" : "setup",
                      })
                    }
                  >
                    {data.planText ? "返回方案" : "返回修改"}
                  </button>
                </div>
              </div>
              <p className="tool-note">
                写入 / 追加 / 替换当前章可以用编辑器撤销；另存为新章节会直接创建并切换到新章节。
              </p>
            </div>
          ) : null}

          {step === "guide" && mode === "guide" ? (
            <div className="tool-pane creation-pane">
              <div className="creation-guide-head">
                <span className="tool-field-label">AI 一步步问你</span>
                <span className="creation-word-count">
                  已聊 {Math.max(0, guideMessages.length - 1)} 轮
                </span>
              </div>
              <div className="creation-chat" ref={chatScrollRef}>
                {guideMessages.map((turn, index) => {
                  const isLastAssistant =
                    turn.role === "assistant" && index === guideMessages.length - 1;
                  return (
                    <div
                      key={index}
                      className={`creation-bubble ${turn.role === "assistant" ? "is-ai" : "is-user"}`}
                    >
                      <div className="creation-bubble-text">{turn.text}</div>
                      {isLastAssistant && turn.options?.length ? (
                        <div className="creation-guide-options">
                          {turn.options.map((opt) => (
                            <button
                              type="button"
                              key={opt}
                              className="creation-option-chip"
                              onClick={() => submitGuideAnswer(opt)}
                            >
                              {opt}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              <div className="creation-guide-input-row">
                <input
                  type="text"
                  className="tool-input"
                  value={data.guidedInput ?? ""}
                  placeholder="回答，或点上面的选项…"
                  onChange={(e) => updateData({ guidedInput: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      submitGuideAnswer(data.guidedInput ?? "");
                    }
                  }}
                />
                <button
                  type="button"
                  className="primary creation-send-btn"
                  disabled={!(data.guidedInput ?? "").trim()}
                  onClick={() => submitGuideAnswer(data.guidedInput ?? "")}
                >
                  发送
                </button>
              </div>
              <button
                type="button"
                className="primary tool-main-btn"
                disabled={guideMessages.length <= 1}
                onClick={runGuideSummary}
              >
                差不多了，生成章节方案
              </button>
              <p className="tool-note">
                AI 每次只问一个关键问题，点选项或直接打字都行；聊够了就整理成章节方案，再按方案写正文。
              </p>
            </div>
          ) : null}

          {step === "naming" && mode === "naming" ? (
            <div className="tool-pane creation-pane">
              <p className="tool-hint">
                选择要起的类别，补充风格或避用字；生成结果可直接加入作品中心，下次写章就能参考。
              </p>
              <div className="naming-cat-grid">
                {NAMING_CATEGORIES.map((cat) => (
                  <button
                    type="button"
                    key={cat.id}
                    className={`naming-cat${naming.category === cat.id ? " on" : ""}`}
                    onClick={() => updateNaming({ category: cat.id as NamingCategory })}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
              {naming.category === "custom" ? (
                <label className="tool-field">
                  <span>自定义类别</span>
                  <input
                    type="text"
                    className="tool-input"
                    value={naming.customCategory}
                    placeholder="例如：妖兽、节日、组织职位"
                    onChange={(e) => updateNaming({ customCategory: e.target.value })}
                  />
                </label>
              ) : null}
              <label className="tool-field">
                <span>风格 / 气质（可选）</span>
                <input
                  type="text"
                  className="tool-input"
                  value={naming.styleHint}
                  placeholder={namingCategoryMeta(naming.category).hint}
                  onChange={(e) => updateNaming({ styleHint: e.target.value })}
                />
              </label>
              <div className="creation-two-fields">
                <label className="tool-field">
                  <span>避用字（可选）</span>
                  <input
                    type="text"
                    className="tool-input"
                    value={naming.avoidChars}
                    placeholder="例如：龙、凤、轩"
                    onChange={(e) => updateNaming({ avoidChars: e.target.value })}
                  />
                </label>
                <label className="tool-field">
                  <span>补充要求（可选）</span>
                  <input
                    type="text"
                    className="tool-input"
                    value={naming.extra}
                    placeholder="例如：偏古风、不要太中二"
                    onChange={(e) => updateNaming({ extra: e.target.value })}
                  />
                </label>
              </div>
              <button
                type="button"
                className="primary tool-main-btn"
                onClick={() => void runNamingTask()}
              >
                {naming.items.length ? "换一批（避开已生成）" : "生成 12 个名称"}
              </button>

              {naming.items.length ? (
                <>
                {naming.items.some((it) => !it.added && !existingNameSet.has(it.name.trim().toLowerCase())) ? (
                  <button
                    type="button"
                    className="ghost tool-secondary-btn naming-batch-btn"
                    disabled={namingBusy}
                    onClick={() => void addAllNamingItems()}
                  >
                    {namingBusy
                      ? "正在加入…"
                      : `批量加入剩余 ${naming.items.filter((it) => !it.added && !existingNameSet.has(it.name.trim().toLowerCase())).length} 个`}
                  </button>
                ) : null}
                <div className="naming-list">
                  {naming.items.map((item: NamingItem, index: number) => {
                    const alreadyInAssets = existingNameSet.has(item.name.toLowerCase());
                    const done = item.added || alreadyInAssets;
                    const meta = namingCategoryMeta(naming.category);
                    return (
                      <div className="naming-item" key={`${item.name}-${index}`}>
                        <div className="naming-info">
                          <span className="naming-name">{item.name}</span>
                          <span className="naming-meaning">{item.meaning || "暂无说明"}</span>
                        </div>
                        <div className="naming-actions">
                          <button
                            type="button"
                            className="ghost naming-btn"
                            onClick={async () => {
                              const ok = await copyToClipboard(item.name);
                              onToast(ok ? `已复制「${item.name}」` : "复制失败");
                            }}
                          >
                            复制
                          </button>
                          <button
                            type="button"
                            className="ghost naming-btn"
                            disabled={done}
                            onClick={() => void addNamingItem(index)}
                          >
                            {alreadyInAssets || item.added ? "已在作品" : meta.assetKind === "character" ? "加入人物" : "加入设定"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                </>
              ) : (
                <p className="tool-empty">还没有生成名称，点上面的按钮让 AI 起一批。</p>
              )}
              <p className="tool-note">
                「换一批」会自动避开已有资料名称、别名和之前生成过的名字；加入后会进入右上角「作品」里对应的人物或世界观档案，可继续完善。
              </p>
            </div>
          ) : null}
        </>
      )}

      {modelPickerOpen
        ? createPortal(
            <ModelPickerSheet
              open={modelPickerOpen}
              settings={modelSettings}
              onSelect={switchActiveModel}
              onSelectModel={switchProfileModel}
              onClose={() => setModelPickerOpen(false)}
            />,
            document.body,
          )
        : null}

      {confirmReplace
        ? createPortal(
            <ConfirmDialog
              title="替换本章正文"
              message={`确定用 AI 生成的正文替换当前章「${activeChapterTitle || "未命名章节"}」的全部内容吗？替换后可以在编辑器里撤销；原正文约 ${data.resultBody && hasCurrentContent ? htmlToPlainText(currentLiveHtml).replace(/\s+/g, "").length : 0} 字。`}
              confirmText="确认替换"
              busyText="替换中…"
              busy={applyBusy}
              onCancel={() => {
                if (!applyBusy) setConfirmReplace(false);
              }}
              onConfirm={() => void applyResult("replace")}
            />,
            document.body,
          )
        : null}
    </div>
  );
}
