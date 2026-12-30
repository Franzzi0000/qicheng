import { useEffect, useRef, useState } from "react";
import { useSwipeDismiss } from "./useSwipeDismiss";
import { fetchAvailableModels } from "./modelClient";
import {
  getActiveProfile,
  getProfileLabel,
  getProfileMissingFields,
  getProfileModelName,
  getProviderName,
  isProfileConfigured,
  normalizeBaseUrl,
  normalizeOpenAIBaseUrl,
  openAIProfileNeedsKey,
  type ModelProfile,
  type ModelSettings,
} from "./modelConfig";

type ModelPickerSheetProps = {
  open: boolean;
  settings: ModelSettings;
  onSelect: (profileId: string) => void;
  onSelectModel: (profileId: string, model: string) => void;
  onClose: () => void;
};

type CachedModelList = {
  models: string[];
  supplemented: string[];
  message: string;
};

type ModelListState = CachedModelList & {
  key: string;
  status: "loading" | "ok" | "error";
};

const modelListCache = new Map<string, CachedModelList>();

/** 智谱 /models 接口未列出的官方模型（与设置页保持一致）。 */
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

function credentialKey(profile: ModelProfile): string {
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

function mergeModelList(apiModels: string[], profile: ModelProfile): CachedModelList {
  const existing = new Set(apiModels);
  const supplemented = supplementalModelsFor(profile).filter((name) => !existing.has(name));
  const models = Array.from(new Set([...apiModels, ...supplemented])).sort((a, b) => a.localeCompare(b));
  return { models, supplemented, message: "" };
}

export default function ModelPickerSheet({
  open,
  settings,
  onSelect,
  onSelectModel,
  onClose,
}: ModelPickerSheetProps) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const { dragY, dragging } = useSwipeDismiss(sheetRef, open, onClose, ".model-sheet-body");
  const [modelState, setModelState] = useState<ModelListState | null>(null);
  const [modelFilter, setModelFilter] = useState("");
  const [manualModel, setManualModel] = useState("");
  const fetchSeqRef = useRef(0);

  const active = getActiveProfile(settings);
  const activeId = active.id;
  const activeName = active.name.trim() || "未命名配置";
  const activeModel = getProfileModelName(active);
  const providerName = getProviderName(active.provider);
  const credKey = credentialKey(active);
  const canFetchModels = canFetchModelsFor(active);
  const activeMissing = getProfileMissingFields(active);

  function runFetch(profile: ModelProfile, key: string, force: boolean) {
    if (!force) {
      const cached = modelListCache.get(key);
      if (cached) {
        fetchSeqRef.current += 1;
        setModelState({ key, status: "ok", ...cached });
        return;
      }
    }
    const seq = ++fetchSeqRef.current;
    setModelState({ key, status: "loading", models: [], supplemented: [], message: "" });
    void fetchAvailableModels(profile)
      .then((res) => {
        if (seq !== fetchSeqRef.current) return;
        if (!res.ok) {
          setModelState({
            key,
            status: "error",
            models: [],
            supplemented: [],
            message: res.message || "读取模型列表失败，请重试。",
          });
          return;
        }
        const merged = mergeModelList(res.models, profile);
        const cached: CachedModelList = {
          models: merged.models,
          supplemented: merged.supplemented,
          message: res.message,
        };
        modelListCache.set(key, cached);
        setModelState({ key, status: "ok", ...cached });
      })
      .catch((err) => {
        if (seq !== fetchSeqRef.current) return;
        setModelState({
          key,
          status: "error",
          models: [],
          supplemented: [],
          message: err instanceof Error ? err.message : "读取模型列表失败，请重试。",
        });
      });
  }

  useEffect(() => {
    if (!open) {
      fetchSeqRef.current += 1;
      return;
    }
    setModelFilter("");
    setManualModel("");
  }, [open, activeId]);

  useEffect(() => {
    if (!open) return;
    if (!canFetchModels) {
      fetchSeqRef.current += 1;
      setModelState(null);
      return;
    }
    runFetch(active, credKey, false);
    // 只在弹层打开、切换配置或凭证变化时重新读取；仅更换模型名不重复请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeId, credKey, canFetchModels]);

  if (!open) return null;

  const ordered: ModelProfile[] = [
    active,
    ...settings.profiles.filter((p) => p.id !== active.id),
  ];

  // 与设置页自动降级顺序一致：当前配置优先，其余已填完整的配置按列表顺序依次作为备用。
  const callOrder: ModelProfile[] = settings.fallbackEnabled
    ? [active, ...settings.profiles.filter((p) => p.id !== active.id && isProfileConfigured(p))]
    : [active];

  const activeListState = modelState && modelState.key === credKey ? modelState : null;
  const fetchedModels = activeListState?.status === "ok" ? activeListState.models : [];
  // 当前模型始终放在最前面，保证自定义模型名或接口未返回它时也能看到当前勾选状态
  const allModels = activeModel
    ? [activeModel, ...fetchedModels.filter((name) => name !== activeModel)]
    : fetchedModels;
  const normalizedFilter = modelFilter.trim().toLowerCase();
  const filteredModels = normalizedFilter
    ? allModels.filter((name) => name.toLowerCase().includes(normalizedFilter))
    : allModels;
  const manualName = manualModel.trim();

  function refreshModels() {
    if (!canFetchModels) return;
    modelListCache.delete(credKey);
    runFetch(active, credKey, true);
  }

  function applyManualModel() {
    if (!manualName || manualName === activeModel) return;
    onSelectModel(active.id, manualName);
  }

  return (
    <div className="overlay model-picker-overlay" onClick={onClose}>
      <div
        ref={sheetRef}
        className={`sheet model-picker-sheet${dragging ? " dragging" : ""}`}
        style={{ transform: `translateY(${dragY}px)` }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="选择模型"
      >
        <div className="sheet-handle" />
        <div className="model-sheet-head">
          <div className="model-sheet-head-row">
            <h2>选择模型</h2>
            <button type="button" className="ghost" onClick={onClose}>
              完成
            </button>
          </div>
          <p className="model-sheet-sub">
            用于 AI 创作与写作辅助；可保留当前 API 配置只换具体模型，也可切换到其他配置。
          </p>
        </div>

        <div className="model-sheet-body">
          <section className="model-current-card" aria-label="当前配置下切换模型">
            <div className="model-current-head">
              <div className="model-current-title">
                <p className="model-current-kicker">当前 API 配置</p>
                <p className="model-current-line">
                  <strong>{activeName}</strong>
                  <span>{providerName}</span>
                </p>
                <p className="model-current-now">
                  当前模型：<b>{activeModel || "未填模型"}</b>
                </p>
              </div>
              {canFetchModels ? (
                <button
                  type="button"
                  className="ghost model-current-refresh"
                  disabled={activeListState?.status === "loading"}
                  onClick={refreshModels}
                >
                  {activeListState?.status === "loading"
                    ? "读取中…"
                    : activeListState?.status === "error"
                      ? "重试"
                      : "刷新"}
                </button>
              ) : null}
            </div>

            {!canFetchModels ? (
              <p className="model-current-note warn">
                当前配置还缺 {activeMissing.filter((x) => x !== "模型名").join("、") || "接口信息"}
                ，请先到「设置 → AI 与模型」补全；也可以先切换到其他配置。
              </p>
            ) : (
              <>
                <p className="model-current-tip">
                  同一个 Base URL / API Key 下直接换模型，不用新建配置。
                </p>

                {!activeListState || activeListState.status === "loading" ? (
                  <div className="model-current-status" role="status">
                    <span className="ai-spinner" aria-hidden="true" />
                    <span>正在读取当前配置的可用模型…</span>
                  </div>
                ) : null}

                {activeListState?.status === "error" ? (
                  <div className="model-current-status error" role="status">
                    <span>{activeListState.message}</span>
                    <span>可在下方手动输入模型名继续切换。</span>
                  </div>
                ) : null}

                {activeListState?.status === "ok" ? (
                  <>
                    {allModels.length > 8 ? (
                      <input
                        className="model-sheet-filter"
                        type="search"
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck={false}
                        placeholder="筛选模型名…"
                        aria-label="筛选当前配置的模型"
                        value={modelFilter}
                        onChange={(e) => setModelFilter(e.target.value)}
                      />
                    ) : null}
                    {filteredModels.length > 0 ? (
                      <div className="model-quick-list" role="listbox" aria-label="当前配置可用模型">
                        {filteredModels.map((name) => {
                          const selected = name === activeModel;
                          const isSupplement = activeListState.supplemented.includes(name);
                          return (
                            <button
                              type="button"
                              key={name}
                              role="option"
                              aria-selected={selected}
                              className={`model-quick-option${selected ? " on" : ""}`}
                              onClick={() => {
                                if (selected) return;
                                onSelectModel(active.id, name);
                              }}
                            >
                              <span className="model-quick-name">
                                {name}
                                {isSupplement ? <span className="model-option-tag">官方目录补充</span> : null}
                              </span>
                              {selected ? <span className="model-quick-check">✓</span> : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="model-current-note">
                        {normalizedFilter
                          ? "没有匹配的模型，可换个关键词或手动填写。"
                          : activeListState.message || "服务未返回模型列表，可在下方手动输入模型名。"}
                      </p>
                    )}
                    {fetchedModels.length === 0 && allModels.length > 0 ? (
                      <p className="model-current-note">
                        服务未返回其他模型，可在下方手动输入模型名。
                      </p>
                    ) : null}
                  </>
                ) : null}

                <div className="model-manual-row">
                  <input
                    type="text"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="或手动输入模型名"
                    aria-label="手动输入模型名"
                    value={manualModel}
                    onChange={(e) => setManualModel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        applyManualModel();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="ghost"
                    disabled={!manualName || manualName === activeModel}
                    onClick={applyManualModel}
                  >
                    切换
                  </button>
                </div>
              </>
            )}
          </section>

          <div className="model-sheet-section-head">
            <span>API 配置</span>
            <em>切换 Base URL / API Key；只换模型请点上面</em>
          </div>

          <div className="model-sheet-list">
            {ordered.map((profile) => {
              const isActive = profile.id === active.id;
              const missing = getProfileMissingFields(profile);
              const disabled = missing.length > 0;
              const name = profile.name.trim() || "未命名配置";
              const model = getProfileModelName(profile);
              return (
                <button
                  type="button"
                  key={profile.id}
                  className={`model-sheet-row${isActive ? " on" : ""}${disabled ? " disabled" : ""}`}
                  aria-disabled={disabled || undefined}
                  onClick={() => {
                    if (disabled) return;
                    onSelect(profile.id);
                  }}
                >
                  <span className="model-sheet-radio" aria-hidden="true">
                    {isActive ? "✓" : ""}
                  </span>
                  <span className="model-sheet-info">
                    <span className="model-sheet-name-line">
                      <span className="model-sheet-name">{name}</span>
                      {isActive ? <span className="model-sheet-tag">当前配置</span> : null}
                    </span>
                    <span className="model-sheet-meta">
                      {getProviderName(profile.provider)} · {model || "未填模型"}
                    </span>
                    {disabled ? (
                      <span className="model-sheet-warn">
                        配置不完整：缺少 {missing.join("、")}，请到设置补全
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>

          {settings.profiles.length > 1 ? (
            <p className="model-sheet-order">
              {settings.fallbackEnabled
                ? `调用顺序：${callOrder
                    .map((p, index) => `${index === 0 ? "当前" : `备用${index}`} ${getProfileLabel(p)}`)
                    .join(" → ")}`
                : "自动降级已关闭，仅使用当前选中的配置。"}
            </p>
          ) : null}

          <p className="model-sheet-hint">
            切换后立即生效，并同步到设置页；不会自动发起生成请求。可用模型列表在同一配置下只读取一次，可点「刷新」重新获取。
          </p>
        </div>
      </div>
    </div>
  );
}
