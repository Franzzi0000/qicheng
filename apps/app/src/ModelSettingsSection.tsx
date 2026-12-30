import { useEffect, useRef, useState } from "react";
import {
  createDefaultProfile,
  createProfileId,
  detectOpenAIPreset,
  DEFAULT_SAMPLING,
  EXTRA_PARAM_PRESETS,
  getActiveProfile,
  getConfiguredProfiles,
  getContextBudget,
  getOpenAIPreset,
  getProfileLabel,
  getProfileMissingFields,
  getProfileModelName,
  getProviderName,
  isModelConfigured,
  loadModelSettings,
  normalizeBaseUrl,
  normalizeOpenAIBaseUrl,
  normalizeSampling,
  OPENAI_PRESETS,
  openAIProfileNeedsKey,
  parseExtraParams,
  saveModelSettings,
  type ModelProfile,
  type ModelProvider,
  type ModelSettings,
  type SamplingSettings,
} from "./modelConfig";
import { fetchAvailableModels, probeModelConnection } from "./modelClient";

type TestState = {
  kind: "ok" | "warn" | "error";
  text: string;
  warning?: string | null;
  models?: string[];
};

type ModelListState = {
  status: "loading" | "ok" | "error";
  models: string[];
  supplemented: string[];
  message: string;
  signature: string;
};

/** 智谱 /models 接口未列出的官方模型（文档中可正常调用），按服务域名补充。 */
const ZHIPU_SUPPLEMENT_MODELS = ["glm-4.7-flash", "glm-4.7-flashx"];

function supplementalModelsFor(profile: ModelProfile): string[] {
  if (profile.provider !== "openai") return [];
  try {
    const host = new URL(normalizeOpenAIBaseUrl(profile.openai.baseUrl)).hostname.toLowerCase();
    if (host === "open.bigmodel.cn" || host.endsWith(".bigmodel.cn")) {
      return ZHIPU_SUPPLEMENT_MODELS;
    }
  } catch {
    // 地址尚未填写完整时忽略
  }
  return [];
}

function mergeModelList(apiModels: string[], profile: ModelProfile) {
  const extras = supplementalModelsFor(profile);
  const existing = new Set(apiModels);
  const supplemented = extras.filter((name) => !existing.has(name));
  const models = [...apiModels, ...supplemented].sort();
  return { models, supplemented };
}

function credentialSignature(profile: ModelProfile): string {
  if (profile.provider === "openai") {
    return `openai|${normalizeOpenAIBaseUrl(profile.openai.baseUrl)}|${profile.openai.apiKey.trim()}`;
  }
  return `ollama|${normalizeBaseUrl(profile.ollama.baseUrl)}`;
}

function canFetchModelsFor(profile: ModelProfile): boolean {
  if (profile.provider === "openai") {
    const baseUrl = normalizeOpenAIBaseUrl(profile.openai.baseUrl);
    return Boolean(baseUrl) && (!openAIProfileNeedsKey(baseUrl) || Boolean(profile.openai.apiKey.trim()));
  }
  return Boolean(normalizeBaseUrl(profile.ollama.baseUrl));
}

const LOCAL_SERVICE_PROBES: { presetId: string; baseUrl: string }[] = [
  { presetId: "lmstudio", baseUrl: "http://127.0.0.1:1234/v1" },
  { presetId: "ollama-openai", baseUrl: "http://127.0.0.1:11434/v1" },
  { presetId: "vllm", baseUrl: "http://127.0.0.1:8000/v1" },
  { presetId: "llamacpp", baseUrl: "http://127.0.0.1:8080/v1" },
];

/** 生成参数数字输入：保留输入中的原始文本，避免输入「0.」这类中间态被格式化掉。 */
function SamplingNumberField({
  label,
  hint,
  value,
  min,
  max,
  integer = false,
  onCommit,
}: {
  label: string;
  hint: string;
  value: number | null;
  min: number;
  max: number;
  integer?: boolean;
  onCommit: (next: number | null) => void;
}) {
  const [draft, setDraft] = useState(value === null ? "" : String(value));
  useEffect(() => {
    setDraft(value === null ? "" : String(value));
  }, [value]);
  return (
    <label className="model-field">
      <span>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        placeholder="不发送"
        value={draft}
        onChange={(e) => {
          const raw = e.target.value;
          setDraft(raw);
          const trimmed = raw.trim();
          if (!trimmed) {
            onCommit(null);
            return;
          }
          const n = Number(trimmed);
          if (!Number.isFinite(n)) return;
          const clamped = Math.min(max, Math.max(min, n));
          onCommit(integer ? Math.round(clamped) : clamped);
        }}
        onBlur={() => setDraft(value === null ? "" : String(value))}
      />
      <p className="model-hint">{hint}</p>
    </label>
  );
}

export default function ModelSettingsSection() {
  const [settings, setSettings] = useState<ModelSettings>(() => loadModelSettings());
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestState | null>(null);
  const [modelList, setModelList] = useState<ModelListState | null>(null);
  const [modelFilter, setModelFilter] = useState("");
  const [fetchingModels, setFetchingModels] = useState(false);
  const [probingLocal, setProbingLocal] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fetchSeqRef = useRef(0);
  const autoAttemptedRef = useRef("");
  const inFlightSigRef = useRef("");

  const active = getActiveProfile(settings);
  const activeId = active.id;
  const sampling = active.sampling ?? DEFAULT_SAMPLING;
  const extraParamsCheck = sampling.enabled ? parseExtraParams(sampling.extraParams) : null;
  const extraParamsError = extraParamsCheck && !extraParamsCheck.ok ? extraParamsCheck.error : "";
  const configured = isModelConfigured(settings);
  const configuredCount = getConfiguredProfiles(settings).length;
  const providerName = getProviderName(active.provider);
  const modelName = getProfileModelName(active);
  const canFetchModels = canFetchModelsFor(active);
  const currentSignature = credentialSignature(active);
  const activeModelList =
    modelList && modelList.signature === currentSignature ? modelList : null;

  function apply(next: ModelSettings) {
    const prevSig = credentialSignature(getActiveProfile(settings));
    const nextProfile = getActiveProfile(next);
    const nextSig = credentialSignature(nextProfile);
    if (prevSig !== nextSig || getActiveProfile(settings).id !== nextProfile.id) {
      fetchSeqRef.current += 1;
      setFetchingModels(false);
      setModelList(null);
      setModelFilter("");
    }
    setSettings(next);
    saveModelSettings(next);
    setResult(null);
  }

  function updateActive(patch: Partial<ModelProfile>) {
    apply({
      ...settings,
      profiles: settings.profiles.map((p) => (p.id === activeId ? { ...p, ...patch } : p)),
    });
  }

  function selectProfile(id: string) {
    if (id === activeId) return;
    setShowKey(false);
    setConfirmDelete(false);
    apply({ ...settings, activeProfileId: id });
  }

  function addProfile() {
    const usedNames = new Set(settings.profiles.map((p) => p.name));
    let n = settings.profiles.length + 1;
    while (usedNames.has(`配置 ${n}`)) n += 1;
    const profile = createDefaultProfile(createProfileId(), `配置 ${n}`);
    setShowKey(false);
    setConfirmDelete(false);
    apply({
      ...settings,
      profiles: [...settings.profiles, profile],
      activeProfileId: profile.id,
    });
  }

  function deleteActiveProfile() {
    if (settings.profiles.length <= 1) return;
    const index = settings.profiles.findIndex((p) => p.id === activeId);
    const remaining = settings.profiles.filter((p) => p.id !== activeId);
    const nextActive = remaining[Math.max(0, Math.min(index, remaining.length - 1))];
    setShowKey(false);
    setConfirmDelete(false);
    apply({ ...settings, profiles: remaining, activeProfileId: nextActive.id });
  }

  function moveBackup(id: string, dir: -1 | 1) {
    const others = settings.profiles.filter((p) => p.id !== activeId);
    const index = others.findIndex((p) => p.id === id);
    const target = index + dir;
    if (index < 0 || target < 0 || target >= others.length) return;
    const reordered = [...others];
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    apply({ ...settings, profiles: [active, ...reordered] });
  }

  function selectProvider(provider: ModelProvider) {
    if (provider === active.provider) return;
    updateActive({ provider });
  }

  function updateOpenAI(patch: Partial<ModelProfile["openai"]>) {
    updateActive({ openai: { ...active.openai, ...patch } });
  }

  function updateOllama(patch: Partial<ModelProfile["ollama"]>) {
    updateActive({ ollama: { ...active.ollama, ...patch } });
  }

  function updateSampling(patch: Partial<SamplingSettings>) {
    updateActive({ sampling: normalizeSampling({ ...sampling, ...patch }) });
  }

  function updateContextWindow(raw: string) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return;
    const next = Math.max(2048, Math.min(2_000_000, Math.round(n)));
    if (active.provider === "openai") updateOpenAI({ contextWindow: next });
    else updateOllama({ contextWindow: next });
  }

  function applyOpenAIPreset(presetId: string) {
    const preset = getOpenAIPreset(presetId);
    if (!preset || preset.id === "custom") return;
    if (preset.baseUrl === active.openai.baseUrl && preset.contextWindow === active.openai.contextWindow) {
      return;
    }
    updateOpenAI({
      baseUrl: preset.baseUrl,
      contextWindow: preset.contextWindow,
      // 仅在当前模型为空或仍是上一预设的默认模型时替换，避免覆盖作者手填模型
      ...(preset.defaultModel && (!active.openai.model.trim() || active.openai.model === "gpt-4o-mini")
        ? { model: preset.defaultModel }
        : {}),
    });
  }

  async function probeLocalServices() {
    if (probingLocal) return;
    setProbingLocal(true);
    setResult({ kind: "warn", text: "正在探测本机 1234 / 11434 / 8000 / 8080 端口…" });
    try {
      const attempts = LOCAL_SERVICE_PROBES.map(async (probe) => {
        const preset = getOpenAIPreset(probe.presetId);
        const tempProfile: ModelProfile = {
          ...active,
          provider: "openai",
          openai: {
            ...active.openai,
            baseUrl: probe.baseUrl,
            apiKey: "",
            contextWindow: preset.contextWindow,
            model: active.openai.model || preset.defaultModel || "",
          },
        };
        const res = await fetchAvailableModels(tempProfile);
        if (!res.ok) throw new Error(res.message || "不可用");
        return { probe, preset, res };
      });
      const settled = await Promise.allSettled(attempts);
      const found = settled.find((s): s is PromiseFulfilledResult<{ probe: { presetId: string; baseUrl: string }; preset: ReturnType<typeof getOpenAIPreset>; res: Awaited<ReturnType<typeof fetchAvailableModels>> }> => s.status === "fulfilled");
      if (!found) {
        setResult({
          kind: "error",
          text: "未探测到本机模型服务。请确认 LM Studio / Ollama / vLLM / llama.cpp 已启动并开启 OpenAI 兼容接口（LM Studio 需在 Developer 页开启本地服务）。",
        });
        return;
      }
      const { probe, preset, res } = found.value;
      const pickedModel = active.openai.model.trim() || res.models[0] || preset.defaultModel || "";
      updateOpenAI({
        baseUrl: probe.baseUrl,
        contextWindow: preset.contextWindow,
        model: pickedModel,
        apiKey: "",
      });
      const merged = mergeModelList(res.models, {
        ...active,
        provider: "openai",
        openai: { ...active.openai, baseUrl: probe.baseUrl },
      });
      const sig = `openai|${probe.baseUrl}|`;
      setModelList({
        status: "ok",
        models: merged.models,
        supplemented: merged.supplemented,
        message: res.message,
        signature: sig,
      });
      setModelFilter("");
      setResult({
        kind: "ok",
        text: `已发现本机 ${preset.label}（${probe.baseUrl}），已自动填入配置，可点「测试连接」验证。`,
        models: res.models,
      });
    } catch (err) {
      setResult({
        kind: "error",
        text: err instanceof Error ? err.message : "探测本机服务失败，请手动填写地址。",
      });
    } finally {
      setProbingLocal(false);
    }
  }

  function pickModel(name: string) {
    if (active.provider === "openai") {
      updateOpenAI({ model: name });
    } else {
      updateOllama({ model: name });
    }
  }

  async function doFetchModels(showMissingError: boolean) {
    if (!canFetchModelsFor(active)) {
      if (showMissingError) {
        setModelList({
          status: "error",
          models: [],
          supplemented: [],
          message:
            active.provider === "openai"
              ? "请先填写 Base URL（云端服务还需 API Key），再读取模型列表；本机或局域网服务可留空 Key。"
              : "请先填写 Ollama 服务地址，再读取模型列表。",
          signature: credentialSignature(active),
        });
      }
      return;
    }
    const sig = credentialSignature(active);
    if (inFlightSigRef.current === sig) return;

    inFlightSigRef.current = sig;
    const seq = ++fetchSeqRef.current;
    setFetchingModels(true);
    setModelList({
      status: "loading",
      models: [],
      supplemented: [],
      message: "",
      signature: sig,
    });
    try {
      const res = await fetchAvailableModels(active);
      if (seq !== fetchSeqRef.current) return;
      if (!res.ok) {
        setModelList({
          status: "error",
          models: [],
          supplemented: [],
          message: res.message || "读取模型列表失败，请重试。",
          signature: sig,
        });
        return;
      }
      const merged = mergeModelList(res.models, active);
      setModelList({
        status: "ok",
        models: merged.models,
        supplemented: merged.supplemented,
        message: res.message,
        signature: sig,
      });
      setModelFilter("");
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      setModelList({
        status: "error",
        models: [],
        supplemented: [],
        message: err instanceof Error ? err.message : "读取模型列表失败，请重试。",
        signature: sig,
      });
    } finally {
      if (seq === fetchSeqRef.current) {
        setFetchingModels(false);
        if (inFlightSigRef.current === sig) inFlightSigRef.current = "";
      }
    }
  }

  function maybeAutoFetch() {
    if (!canFetchModelsFor(active)) return;
    const sig = credentialSignature(active);
    if (autoAttemptedRef.current === sig) return;
    if (modelList && modelList.signature === sig && modelList.status !== "error") return;
    autoAttemptedRef.current = sig;
    void doFetchModels(false);
  }

  useEffect(() => {
    maybeAutoFetch();
    // 进入设置页或切换配置时自动读取一次已有配置的模型列表
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  async function handleTest() {
    if (testing) return;
    setTesting(true);
    setResult(null);
    try {
      const res = await probeModelConnection(active);
      if (!res.ok) {
        setResult({ kind: "error", text: res.message });
        return;
      }
      setResult({
        kind: res.warning ? "warn" : "ok",
        text: res.message,
        warning: res.warning,
        models: res.models,
      });
      const sig = credentialSignature(active);
      const merged = mergeModelList(res.models, active);
      setModelList({
        status: "ok",
        models: merged.models,
        supplemented: merged.supplemented,
        message: res.message,
        signature: sig,
      });
      setModelFilter("");
      autoAttemptedRef.current = sig;
    } catch (err) {
      setResult({
        kind: "error",
        text: err instanceof Error ? err.message : "连接测试失败，请重试。",
      });
    } finally {
      setTesting(false);
    }
  }

  const shownModels = result?.models?.slice(0, 8) ?? [];
  const normalizedFilter = modelFilter.trim().toLowerCase();
  const filteredModels =
    activeModelList?.status === "ok"
      ? activeModelList.models.filter(
          (m) => !normalizedFilter || m.toLowerCase().includes(normalizedFilter),
        )
      : [];

  const backupProfiles = settings.profiles.filter((p) => p.id !== activeId);
  const activeMissing = getProfileMissingFields(active);

  function renderModelPicker() {
    if (!activeModelList) return null;
    if (activeModelList.status === "loading") {
      return (
        <div className="model-picker model-picker-loading" role="status">
          <span className="ai-spinner" aria-hidden="true" />
          <span>正在读取可用模型…</span>
        </div>
      );
    }
    if (activeModelList.status === "error") {
      return (
        <div className="model-picker model-picker-error" role="status">
          <div className="model-picker-error-text">{activeModelList.message}</div>
          <button
            type="button"
            className="ai-text-btn"
            onClick={() => void doFetchModels(true)}
          >
            重试
          </button>
        </div>
      );
    }
    if (activeModelList.models.length === 0) {
      return (
        <div className="model-picker model-picker-empty">
          {activeModelList.message || "服务未返回模型列表"}，你可以直接在上方手动填写模型名。
        </div>
      );
    }
    return (
      <div className="model-picker">
        <div className="model-picker-head">
          <span>
            可用模型 {activeModelList.models.length} 个
            {activeModelList.supplemented.length > 0
              ? `（含官方目录补充 ${activeModelList.supplemented.length} 个）`
              : ""}
          </span>
          <span className="model-picker-tip">点选即可启用</span>
        </div>
        {activeModelList.models.length > 8 ? (
          <input
            className="model-picker-filter"
            type="search"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="筛选模型名…"
            value={modelFilter}
            onChange={(e) => setModelFilter(e.target.value)}
          />
        ) : null}
        <div className="model-picker-list" role="listbox" aria-label="可用模型列表">
          {filteredModels.length > 0 ? (
            filteredModels.map((name) => {
              const selected = name === modelName;
              const isSupplement = activeModelList.supplemented.includes(name);
              return (
                <button
                  type="button"
                  key={name}
                  role="option"
                  aria-selected={selected}
                  className={`model-option${selected ? " on" : ""}`}
                  onClick={() => pickModel(name)}
                >
                  <span className="model-option-name">
                    {name}
                    {isSupplement ? (
                      <span className="model-option-tag">官方目录补充</span>
                    ) : null}
                  </span>
                  {selected ? <span className="model-option-check">✓</span> : null}
                </button>
              );
            })
          ) : (
            <div className="model-picker-none">没有匹配的模型，可换个关键词或手动填写。</div>
          )}
        </div>
      </div>
    );
  }

  return (
    <section>
      <h2 className="settings-section-title">AI 与模型</h2>
      <div className="settings-card">
        <div className="setting-row">
          <div>
            <div className="setting-name">模型接入</div>
            <div className="setting-desc">
              可保存多套模型配置并随时切换；配置只保存在本机，接口请求由 App 原生发起，不受浏览器跨域限制。
            </div>
          </div>
          <span className={`setting-badge${configured ? " on" : ""}`}>
            {configured ? `已配置 · ${configuredCount} 套` : "未配置"}
          </span>
        </div>

        <div className="setting-row column model-row">
          <div className="model-profile-bar">
            <label className="model-profile-select-wrap">
              <span className="model-profile-select-label">当前配置</span>
              <select
                className="model-profile-select"
                value={activeId}
                aria-label="选择当前模型配置"
                onChange={(e) => selectProfile(e.target.value)}
              >
                {settings.profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {getProfileLabel(p)}
                    {getProfileMissingFields(p).length ? "（待补全）" : ""}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="ghost model-profile-add"
              onClick={addProfile}
            >
              ＋ 新建
            </button>
          </div>

          <div className="model-profile-name-row">
            <label className="model-field model-profile-name">
              <span>配置名称</span>
              <input
                type="text"
                maxLength={24}
                value={active.name}
                placeholder="例如：主力 · 智谱 / 备用 · DeepSeek"
                onChange={(e) => updateActive({ name: e.target.value })}
              />
            </label>
            {settings.profiles.length > 1 ? (
              confirmDelete ? (
                <div className="model-delete-confirm">
                  <button
                    type="button"
                    className="model-delete-btn danger"
                    onClick={deleteActiveProfile}
                  >
                    确认删除
                  </button>
                  <button
                    type="button"
                    className="model-delete-btn"
                    onClick={() => setConfirmDelete(false)}
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="model-delete-btn"
                  onClick={() => setConfirmDelete(true)}
                >
                  删除此配置
                </button>
              )
            ) : null}
          </div>

          <div className="provider-tabs" role="radiogroup" aria-label="模型服务类型">
            <button
              type="button"
              role="radio"
              aria-checked={active.provider === "openai"}
              className={`provider-tab${active.provider === "openai" ? " on" : ""}`}
              onClick={() => selectProvider("openai")}
            >
              <span className="provider-tab-name">OpenAI 兼容</span>
              <span className="provider-tab-desc">云端 API，以及 LM Studio / vLLM / Ollama /v1 本地服务</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={active.provider === "ollama"}
              className={`provider-tab${active.provider === "ollama" ? " on" : ""}`}
              onClick={() => selectProvider("ollama")}
            >
              <span className="provider-tab-name">Ollama 本地</span>
              <span className="provider-tab-desc">局域网电脑或本机运行的 Ollama</span>
            </button>
          </div>

          {active.provider === "openai" ? (
            <div className="model-form">
              <div className="model-preset-block">
                <div className="model-preset-head">
                  <span>快速预设</span>
                  <button
                    type="button"
                    className="ghost model-preset-probe"
                    disabled={probingLocal}
                    onClick={() => void probeLocalServices()}
                  >
                    {probingLocal ? "探测中…" : "探测本机服务"}
                  </button>
                </div>
                <div className="model-preset-grid" role="group" aria-label="OpenAI 兼容服务预设">
                  {OPENAI_PRESETS.map((preset) => {
                    const activePreset = detectOpenAIPreset(active) === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        className={`model-preset-chip${activePreset ? " on" : ""}`}
                        title={preset.desc}
                        aria-pressed={activePreset}
                        onClick={() => applyOpenAIPreset(preset.id)}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
                <p className="model-hint">
                  选本地预设（LM Studio / vLLM / Ollama 兼容 / llama.cpp）时 API Key 可留空；地址缺少版本号会自动补
                  /v1。
                </p>
              </div>
              <label className="model-field">
                <span>Base URL</span>
                <input
                  type="url"
                  inputMode="url"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  value={active.openai.baseUrl}
                  placeholder="http://127.0.0.1:1234/v1"
                  onChange={(e) => updateOpenAI({ baseUrl: e.target.value })}
                  onBlur={maybeAutoFetch}
                />
              </label>
              <label className="model-field">
                <span>
                  API Key
                  {openAIProfileNeedsKey(normalizeOpenAIBaseUrl(active.openai.baseUrl)) ? "" : "（本机 / 局域网可留空）"}
                </span>
                <div className="secret-input">
                  <input
                    type={showKey ? "text" : "password"}
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    autoComplete="off"
                    value={active.openai.apiKey}
                    placeholder={
                      openAIProfileNeedsKey(normalizeOpenAIBaseUrl(active.openai.baseUrl))
                        ? "sk-..."
                        : "本地服务通常无需 API Key，可直接留空"
                    }
                    onChange={(e) => updateOpenAI({ apiKey: e.target.value })}
                    onBlur={maybeAutoFetch}
                  />
                  <button
                    type="button"
                    className="secret-toggle"
                    onClick={() => setShowKey((v) => !v)}
                  >
                    {showKey ? "隐藏" : "显示"}
                  </button>
                </div>
              </label>
              <div className="model-field">
                <span>模型</span>
                <div className="model-input-row">
                  <input
                    type="text"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    value={active.openai.model}
                    placeholder="gpt-4o-mini / 本地模型名"
                    onChange={(e) => updateOpenAI({ model: e.target.value })}
                  />
                  <button
                    type="button"
                    className="ghost model-fetch-btn"
                    disabled={!canFetchModels || fetchingModels}
                    onClick={() => void doFetchModels(true)}
                  >
                    {fetchingModels
                      ? "读取中…"
                      : activeModelList?.status === "ok"
                        ? "刷新列表"
                        : "获取列表"}
                  </button>
                </div>
                {renderModelPicker()}
                <p className="model-hint">
                  {canFetchModels
                    ? "填好 Base URL（云端还需 API Key）后会自动读取可用模型；也可手动填写。LM Studio 需在 Developer 页开启本地服务，默认端口 1234。"
                    : "填好 Base URL 后会自动读取可用模型；本机 / 局域网地址无需填 API Key，也可以先手动填写模型名。"}
                </p>
              </div>
              <label className="model-field">
                <span>上下文长度（token）</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={2048}
                  max={2000000}
                  step={1024}
                  value={active.openai.contextWindow}
                  onChange={(e) => updateContextWindow(e.target.value)}
                />
                <p className="model-hint">
                  请按模型实际能力填写（LM Studio 看加载时的 Context Length）。
                  当前设置下，写前参考内容最多约 {getContextBudget(active).maxContextChars} 字，并会优先保留本章大纲与人物设定。
                </p>
              </label>
            </div>
          ) : (
            <div className="model-form">
              <label className="model-field">
                <span>Ollama 服务地址</span>
                <input
                  type="url"
                  inputMode="url"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  value={active.ollama.baseUrl}
                  placeholder="http://192.168.1.10:11434"
                  onChange={(e) => updateOllama({ baseUrl: e.target.value })}
                  onBlur={maybeAutoFetch}
                />
              </label>
              <div className="model-field">
                <span>模型</span>
                <div className="model-input-row">
                  <input
                    type="text"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    value={active.ollama.model}
                    placeholder="qwen2.5:7b"
                    onChange={(e) => updateOllama({ model: e.target.value })}
                  />
                  <button
                    type="button"
                    className="ghost model-fetch-btn"
                    disabled={!canFetchModels || fetchingModels}
                    onClick={() => void doFetchModels(true)}
                  >
                    {fetchingModels
                      ? "读取中…"
                      : activeModelList?.status === "ok"
                        ? "刷新列表"
                        : "获取列表"}
                  </button>
                </div>
                {renderModelPicker()}
                <p className="model-hint">
                  服务地址填好后会自动读取本地模型；也可手动填写模型名。其他设备无法直接访问电脑上的
                  127.0.0.1：请填写同一局域网电脑的 IP 和端口，并在电脑端用
                  <code>OLLAMA_HOST=0.0.0.0</code> 启动 Ollama。
                </p>
              </div>
              <label className="model-field">
                <span>上下文长度（token）</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={2048}
                  max={2000000}
                  step={1024}
                  value={active.ollama.contextWindow}
                  onChange={(e) => updateContextWindow(e.target.value)}
                />
                <p className="model-hint">
                  Ollama 默认按模型配置；请与 <code>OLLAMA_CONTEXT_LENGTH</code> 或 Modelfile 的 num_ctx
                  保持一致。当前设置下，写前参考内容最多约 {getContextBudget(active).maxContextChars} 字。
                </p>
              </label>
            </div>
          )}

          <div className="model-sampling-box">
            <label className="model-fallback-toggle">
              <input
                type="checkbox"
                className="switch-input"
                checked={sampling.enabled}
                onChange={(e) => updateSampling({ enabled: e.target.checked })}
              />
              <span>
                <b>自定义生成参数</b>
                <small>
                  关闭时沿用各动作内置的随机度（润色 0.65、纠错 0.15、续写 0.8、去AI味 0.6）；开启后按下面填写发送，留空的参数不会发给服务端。
                </small>
              </span>
            </label>

            {sampling.enabled ? (
              <div className="model-sampling-body">
                <div className="model-sampling-grid">
                  <SamplingNumberField
                    label="随机度 temperature"
                    hint="0–2，越高越发散"
                    value={sampling.temperature}
                    min={0}
                    max={2}
                    onCommit={(next) => updateSampling({ temperature: next })}
                  />
                  <SamplingNumberField
                    label="核采样 top_p"
                    hint="0–1，与随机度二选一调整"
                    value={sampling.topP}
                    min={0}
                    max={1}
                    onCommit={(next) => updateSampling({ topP: next })}
                  />
                  <SamplingNumberField
                    label="最大输出 max_tokens"
                    hint="整数，留空按服务端默认"
                    value={sampling.maxTokens}
                    min={1}
                    max={200000}
                    integer
                    onCommit={(next) => updateSampling({ maxTokens: next })}
                  />
                  <SamplingNumberField
                    label="话题惩罚 presence_penalty"
                    hint="-2–2，抑制重复话题"
                    value={sampling.presencePenalty}
                    min={-2}
                    max={2}
                    onCommit={(next) => updateSampling({ presencePenalty: next })}
                  />
                  <SamplingNumberField
                    label="频率惩罚 frequency_penalty"
                    hint="-2–2，抑制重复用词"
                    value={sampling.frequencyPenalty}
                    min={-2}
                    max={2}
                    onCommit={(next) => updateSampling({ frequencyPenalty: next })}
                  />
                </div>

                <div className="model-field">
                  <span>附加请求参数（JSON）</span>
                  <textarea
                    rows={3}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    placeholder='{"thinking": {"type": "disabled"}}'
                    value={sampling.extraParams}
                    onChange={(e) => updateSampling({ extraParams: e.target.value })}
                  />
                  {extraParamsError ? (
                    <p className="model-hint model-hint-warn">{extraParamsError}（当前不会发送附加参数）</p>
                  ) : (
                    <p className="model-hint">
                      会合并进请求体，可用来关闭思考模式、传厂商特有字段；model / messages / stream 三个键会被忽略。
                    </p>
                  )}
                  <div className="model-extra-presets">
                    {EXTRA_PARAM_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className="model-mini-btn"
                        title={`${preset.desc}：${preset.value}`}
                        onClick={() => updateSampling({ extraParams: preset.value })}
                      >
                        {preset.label}
                      </button>
                    ))}
                    {sampling.extraParams ? (
                      <button
                        type="button"
                        className="model-mini-btn"
                        onClick={() => updateSampling({ extraParams: "" })}
                      >
                        清空
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          <div className="model-actions">
            <button
              type="button"
              className="primary setting-action-btn"
              disabled={testing}
              onClick={() => void handleTest()}
            >
              {testing ? "测试中…" : "测试连接"}
            </button>
            <span className="model-current">
              {activeMissing.length
                ? `此配置还缺：${activeMissing.join("、")}`
                : active.provider === "openai"
                  ? `当前使用：${active.name} · ${providerName} · ${modelName}`
                  : `当前使用：${active.name} · Ollama · ${modelName}`}
            </span>
          </div>

          {result ? (
            <div className={`probe-result ${result.kind}`} role="status">
              <div>{result.text}</div>
              {result.warning ? (
                <div className="probe-result-warning">{result.warning}</div>
              ) : null}
              {shownModels.length > 0 ? (
                <div className="probe-result-models">
                  返回模型：{shownModels.join("、")}
                  {result.models && result.models.length > shownModels.length
                    ? ` 等 ${result.models.length} 个`
                    : ""}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="model-fallback-box">
            <label className="model-fallback-toggle">
              <input
                type="checkbox"
                className="switch-input"
                checked={settings.fallbackEnabled}
                onChange={(e) => apply({ ...settings, fallbackEnabled: e.target.checked })}
              />
              <span>
                <b>自动降级</b>
                <small>
                  当前配置调用失败且还没输出正文时，自动按下面顺序尝试其他已填完整的配置，并在结果里说明切换原因。
                </small>
              </span>
            </label>

            {backupProfiles.length > 0 ? (
              <div className="model-backup-list">
                <div className="model-backup-head">
                  {settings.fallbackEnabled ? "备用顺序（从上到下依次尝试）" : "其他已保存配置"}
                </div>
                {backupProfiles.map((p, index) => {
                  const missing = getProfileMissingFields(p);
                  return (
                    <div className="model-backup-row" key={p.id}>
                      <span className="model-backup-index">{index + 1}</span>
                      <div className="model-backup-info">
                        <div className="model-backup-name">{p.name}</div>
                        <div className="model-backup-meta">
                          {getProviderName(p.provider)} · {getProfileModelName(p) || "未填模型"}
                          {missing.length ? ` · 缺少 ${missing.join("、")}` : ""}
                        </div>
                      </div>
                      <div className="model-backup-actions">
                        <button
                          type="button"
                          className="model-mini-btn"
                          aria-label="上移"
                          disabled={index === 0}
                          onClick={() => moveBackup(p.id, -1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="model-mini-btn"
                          aria-label="下移"
                          disabled={index === backupProfiles.length - 1}
                          onClick={() => moveBackup(p.id, 1)}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="model-mini-btn accent"
                          onClick={() => selectProfile(p.id)}
                        >
                          设为当前
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : settings.profiles.length === 1 ? (
              <p className="model-fallback-empty">
                再点上方「＋ 新建」添加一套备用模型，当前配置不可用时就能自动接替。
              </p>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}