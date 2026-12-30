export type ModelProvider = "openai" | "ollama";

export type OpenAIConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 该模型可用的上下文总长度（token），用于估算写前参考预算。 */
  contextWindow: number;
};

export type OllamaConfig = {
  baseUrl: string;
  model: string;
  contextWindow: number;
};

export type ModelProfile = {
  id: string;
  name: string;
  provider: ModelProvider;
  openai: OpenAIConfig;
  ollama: OllamaConfig;
  /** 生成参数；关闭时沿用各动作内置的 temperature。 */
  sampling: SamplingSettings;
};

export type SamplingSettings = {
  /** 开启后由下面的参数决定请求体；留空的参数不会发送给服务端。 */
  enabled: boolean;
  temperature: number | null;
  topP: number | null;
  maxTokens: number | null;
  presencePenalty: number | null;
  frequencyPenalty: number | null;
  /** 附加请求参数（JSON 对象），会合并进请求体；model / messages / stream 三个键会被忽略。 */
  extraParams: string;
};

export const DEFAULT_SAMPLING: SamplingSettings = {
  enabled: false,
  temperature: null,
  topP: null,
  maxTokens: null,
  presencePenalty: null,
  frequencyPenalty: null,
  extraParams: "",
};

/** 常用「关闭思考模式」的厂商参数写法，供设置页一键填入。 */
export const EXTRA_PARAM_PRESETS: { id: string; label: string; desc: string; value: string }[] = [
  {
    id: "zhipu",
    label: "智谱 GLM 关闭思考",
    desc: '智谱开放平台的 GLM 系列',
    value: '{"thinking": {"type": "disabled"}}',
  },
  {
    id: "dashscope",
    label: "通义千问关闭思考",
    desc: "DashScope 兼容入口的 Qwen 系列",
    value: '{"enable_thinking": false}',
  },
  {
    id: "openai",
    label: "OpenAI 降低推理强度",
    desc: "o 系列 / gpt-5 系列的 reasoning 模型",
    value: '{"reasoning_effort": "minimal"}',
  },
  {
    id: "ollama-ctx",
    label: "Ollama 加大上下文",
    desc: "仅对 Ollama 原生接口生效",
    value: '{"options": {"num_ctx": 8192}}',
  },
];

export type ModelSettings = {
  version: 2;
  profiles: ModelProfile[];
  activeProfileId: string;
  /** 当前配置调用失败且尚未输出正文时，是否自动尝试其他已配置完整的模型。 */
  fallbackEnabled: boolean;
};

export const DEFAULT_CONTEXT_WINDOW_OPENAI = 32768;
export const DEFAULT_CONTEXT_WINDOW_OLLAMA = 4096;

export const DEFAULT_OPENAI: OpenAIConfig = {
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  contextWindow: DEFAULT_CONTEXT_WINDOW_OPENAI,
};

export const DEFAULT_OLLAMA: OllamaConfig = {
  baseUrl: "http://127.0.0.1:11434",
  model: "qwen2.5:7b",
  contextWindow: DEFAULT_CONTEXT_WINDOW_OLLAMA,
};

export type OpenAICompatiblePreset = {
  id: string;
  label: string;
  desc: string;
  baseUrl: string;
  /** 云端服务必须填写 API Key；本地 / 局域网服务可留空。 */
  needsKey: boolean;
  contextWindow: number;
  defaultModel?: string;
};

export const OPENAI_PRESETS: OpenAICompatiblePreset[] = [
  {
    id: "lmstudio",
    label: "LM Studio 本地",
    desc: "默认 http://127.0.0.1:1234/v1，无需 API Key",
    baseUrl: "http://127.0.0.1:1234/v1",
    needsKey: false,
    contextWindow: 8192,
    defaultModel: "",
  },
  {
    id: "ollama-openai",
    label: "Ollama 兼容",
    desc: "Ollama 的 OpenAI 兼容端口 /v1，无需 API Key",
    baseUrl: "http://127.0.0.1:11434/v1",
    needsKey: false,
    contextWindow: 4096,
    defaultModel: "qwen2.5:7b",
  },
  {
    id: "vllm",
    label: "vLLM 本地",
    desc: "默认 http://127.0.0.1:8000/v1，局域网同样可留空 Key",
    baseUrl: "http://127.0.0.1:8000/v1",
    needsKey: false,
    contextWindow: 8192,
    defaultModel: "",
  },
  {
    id: "llamacpp",
    label: "llama.cpp 本地",
    desc: "llama-server 默认端口 8080 的 /v1 入口",
    baseUrl: "http://127.0.0.1:8080/v1",
    needsKey: false,
    contextWindow: 8192,
    defaultModel: "",
  },
  {
    id: "openai",
    label: "OpenAI 官方",
    desc: "api.openai.com/v1",
    baseUrl: "https://api.openai.com/v1",
    needsKey: true,
    contextWindow: 32768,
    defaultModel: "gpt-4o-mini",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    desc: "api.deepseek.com/v1",
    baseUrl: "https://api.deepseek.com/v1",
    needsKey: true,
    contextWindow: 65536,
    defaultModel: "deepseek-chat",
  },
  {
    id: "zhipu",
    label: "智谱开放平台",
    desc: "open.bigmodel.cn/api/paas/v4",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    needsKey: true,
    contextWindow: 131072,
    defaultModel: "glm-4.7-flash",
  },
  {
    id: "dashscope",
    label: "通义千问",
    desc: "DashScope OpenAI 兼容入口",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    needsKey: true,
    contextWindow: 32768,
    defaultModel: "qwen-plus",
  },
  {
    id: "siliconflow",
    label: "硅基流动",
    desc: "api.siliconflow.cn/v1",
    baseUrl: "https://api.siliconflow.cn/v1",
    needsKey: true,
    contextWindow: 32768,
    defaultModel: "",
  },
  {
    id: "custom",
    label: "自定义",
    desc: "任意 OpenAI 兼容服务，地址未带版本号时会自动补 /v1",
    baseUrl: "",
    needsKey: true,
    contextWindow: DEFAULT_CONTEXT_WINDOW_OPENAI,
    defaultModel: "",
  },
];

export const DEFAULT_PROFILE_ID = "default";

export function createDefaultProfile(id = DEFAULT_PROFILE_ID, name = "默认配置"): ModelProfile {
  return {
    id,
    name,
    provider: "openai",
    openai: { ...DEFAULT_OPENAI },
    ollama: { ...DEFAULT_OLLAMA },
    sampling: { ...DEFAULT_SAMPLING },
  };
}

export function createDefaultSettings(): ModelSettings {
  return {
    version: 2,
    profiles: [createDefaultProfile()],
    activeProfileId: DEFAULT_PROFILE_ID,
    fallbackEnabled: true,
  };
}

export const DEFAULT_MODEL_SETTINGS: ModelSettings = createDefaultSettings();

export const MODEL_SETTINGS_KEY = "novel-workbench.model-settings.v1";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function normalizeContextWindow(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(2048, Math.min(2_000_000, Math.round(n)));
}

function normalizeOpenAI(raw: unknown): OpenAIConfig {
  const r = isRecord(raw) ? raw : {};
  return {
    baseUrl: asString(r.baseUrl, DEFAULT_OPENAI.baseUrl),
    apiKey: asString(r.apiKey, ""),
    model: asString(r.model, DEFAULT_OPENAI.model),
    contextWindow: normalizeContextWindow(r.contextWindow, DEFAULT_CONTEXT_WINDOW_OPENAI),
  };
}

function normalizeOllama(raw: unknown): OllamaConfig {
  const r = isRecord(raw) ? raw : {};
  return {
    baseUrl: asString(r.baseUrl, DEFAULT_OLLAMA.baseUrl),
    model: asString(r.model, DEFAULT_OLLAMA.model),
    contextWindow: normalizeContextWindow(r.contextWindow, DEFAULT_CONTEXT_WINDOW_OLLAMA),
  };
}

function normalizeNullableNumber(raw: unknown, min: number, max: number, integer = false): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  const clamped = Math.min(max, Math.max(min, n));
  return integer ? Math.round(clamped) : clamped;
}

export function normalizeSampling(raw: unknown): SamplingSettings {
  const r = isRecord(raw) ? raw : {};
  return {
    enabled: r.enabled === true,
    temperature: normalizeNullableNumber(r.temperature, 0, 2),
    topP: normalizeNullableNumber(r.topP, 0, 1),
    maxTokens: normalizeNullableNumber(r.maxTokens, 1, 200000, true),
    presencePenalty: normalizeNullableNumber(r.presencePenalty, -2, 2),
    frequencyPenalty: normalizeNullableNumber(r.frequencyPenalty, -2, 2),
    extraParams: asString(r.extraParams, "").slice(0, 4000),
  };
}

export type ExtraParamsResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: string };

/** 解析附加请求参数：必须是 JSON 对象；空串视为不带附加参数。 */
export function parseExtraParams(raw: string): ExtraParamsResult {
  const text = raw.trim();
  if (!text) return { ok: true, value: {} };
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) {
      return { ok: false, error: '附加参数需要是一个 JSON 对象，例如 {"thinking": {"type": "disabled"}}' };
    }
    return { ok: true, value: parsed };
  } catch (err) {
    return {
      ok: false,
      error: `附加参数不是合法 JSON：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function normalizeProfile(raw: unknown, index = 0): ModelProfile | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `profile-${index + 1}`;
  const name =
    typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 24) : `配置 ${index + 1}`;
  return {
    id,
    name,
    provider: raw.provider === "ollama" ? "ollama" : "openai",
    openai: normalizeOpenAI(raw.openai),
    ollama: normalizeOllama(raw.ollama),
    sampling: normalizeSampling(raw.sampling),
  };
}

export function createProfileId(): string {
  return `mp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function normalizeModelSettings(raw: unknown): ModelSettings | null {
  if (!isRecord(raw)) return null;

  // v2：多套模型配置
  if (Array.isArray(raw.profiles)) {
    const profiles: ModelProfile[] = [];
    const seen = new Set<string>();
    raw.profiles.forEach((item, index) => {
      const profile = normalizeProfile(item, index);
      if (!profile) return;
      let id = profile.id;
      while (seen.has(id)) id = `${profile.id}-${index + 1}`;
      seen.add(id);
      profiles.push({ ...profile, id });
    });
    if (!profiles.length) return null;
    const requestedActive =
      typeof raw.activeProfileId === "string" ? raw.activeProfileId : "";
    const activeProfileId = profiles.some((p) => p.id === requestedActive)
      ? requestedActive
      : profiles[0].id;
    return {
      version: 2,
      profiles,
      activeProfileId,
      fallbackEnabled: raw.fallbackEnabled !== false,
    };
  }

  // v1 迁移：{ provider, openai, ollama }
  if (isRecord(raw.openai) || isRecord(raw.ollama)) {
    const legacy: ModelProfile = {
      id: DEFAULT_PROFILE_ID,
      name: "默认配置",
      provider: raw.provider === "ollama" ? "ollama" : "openai",
      openai: normalizeOpenAI(raw.openai),
      ollama: normalizeOllama(raw.ollama),
      sampling: normalizeSampling(raw.sampling),
    };
    return {
      version: 2,
      profiles: [legacy],
      activeProfileId: legacy.id,
      fallbackEnabled: true,
    };
  }
  return null;
}

export function loadModelSettings(): ModelSettings {
  try {
    const raw = localStorage.getItem(MODEL_SETTINGS_KEY);
    if (!raw) return createDefaultSettings();
    return normalizeModelSettings(JSON.parse(raw)) ?? createDefaultSettings();
  } catch (err) {
    console.warn("load model settings failed", err);
    return createDefaultSettings();
  }
}

export type RestoreModelBackupResult = {
  /** fresh：本机没有保存过模型配置，直接采用备份；merge：保留本机当前配置，只补充缺失的配置 */
  mode: "fresh" | "merge";
  importedProfiles: number;
  skippedProfiles: number;
  activeProfileId: string;
  activeProfileName: string;
};

/** 导入备份中的模型配置：本机未保存过则直接采用；已有配置则只补充不同 ID 的新配置，不覆盖当前配置。 */
export function restoreModelSettingsBackup(incoming: ModelSettings): RestoreModelBackupResult {
  if (!hasSavedModelSettings()) {
    const next: ModelSettings = {
      ...incoming,
      activeProfileId:
        incoming.profiles.find((p) => p.id === incoming.activeProfileId)?.id ??
        incoming.profiles[0].id,
    };
    saveModelSettings(next);
    return {
      mode: "fresh",
      importedProfiles: next.profiles.length,
      skippedProfiles: 0,
      activeProfileId: next.activeProfileId,
      activeProfileName: getProfileLabel(getActiveProfile(next)),
    };
  }
  const local = loadModelSettings();
  const existing = new Set(local.profiles.map((p) => p.id));
  const additions = incoming.profiles.filter((p) => !existing.has(p.id));
  if (additions.length) {
    saveModelSettings({ ...local, profiles: [...local.profiles, ...additions] });
  }
  const current = getActiveProfile(local);
  return {
    mode: "merge",
    importedProfiles: additions.length,
    skippedProfiles: incoming.profiles.length - additions.length,
    activeProfileId: current.id,
    activeProfileName: getProfileLabel(current),
  };
}

const modelSettingsListeners = new Set<() => void>();

/** 同一页面里可能同时挂着写作页与 AI 创作面板，保存后通知它们同步当前配置与模型。 */
export function subscribeModelSettings(listener: () => void): () => void {
  modelSettingsListeners.add(listener);
  return () => {
    modelSettingsListeners.delete(listener);
  };
}

export function saveModelSettings(settings: ModelSettings): void {
  try {
    localStorage.setItem(MODEL_SETTINGS_KEY, JSON.stringify(settings));
  } catch (err) {
    console.warn("save model settings failed", err);
  }
  modelSettingsListeners.forEach((listener) => {
    try {
      listener();
    } catch (err) {
      console.error("model settings listener failed", err);
    }
  });
}

export function hasSavedModelSettings(): boolean {
  try {
    return localStorage.getItem(MODEL_SETTINGS_KEY) !== null;
  } catch {
    return false;
  }
}

/** 去掉末尾斜杠，并容错用户直接粘贴完整的 /chat/completions 或 /models 地址。 */
export function normalizeBaseUrl(raw: string): string {
  let url = raw.trim();
  url = url.replace(/\/+$/, "");
  url = url.replace(/\/chat\/completions$/i, "");
  url = url.replace(/\/models$/i, "");
  url = url.replace(/\/+$/, "");
  return url;
}

/** OpenAI 兼容地址规范化：去尾斜杠、去具体端点，并在缺少版本段时自动补 /v1。 */
export function normalizeOpenAIBaseUrl(raw: string): string {
  const base = normalizeBaseUrl(raw);
  if (!base) return "";
  try {
    const u = new URL(base);
    const path = u.pathname.replace(/\/+$/, "");
    if (/(^|\/)v\d+(?:\.\d+)?(?:alpha|beta)?(\/|$)/i.test(path)) {
      u.pathname = path;
      return u.toString().replace(/\/+$/, "");
    }
    u.pathname = `${path}/v1`.replace(/\/{2,}/g, "/");
    return u.toString().replace(/\/+$/, "");
  } catch {
    return base;
  }
}

/** 是否为本机或局域网地址（这类服务通常无需 API Key）。 */
export function isLocalOrPrivateHost(raw: string): boolean {
  const base = normalizeBaseUrl(raw);
  if (!base) return false;
  try {
    const host = new URL(base).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (
      host === "localhost" ||
      host === "::1" ||
      host === "0.0.0.0" ||
      host.endsWith(".local") ||
      host.endsWith(".lan") ||
      host.endsWith(".internal")
    ) {
      return true;
    }
    if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) {
      return true;
    }
    const m = host.match(/^172\.(\d+)\./);
    if (m) {
      const second = Number(m[1]);
      if (second >= 16 && second <= 31) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function openAIProfileNeedsKey(baseUrl: string): boolean {
  return Boolean(normalizeBaseUrl(baseUrl)) && !isLocalOrPrivateHost(baseUrl);
}

export function detectOpenAIPreset(profile: Pick<ModelProfile, "openai">): string {
  const base = normalizeOpenAIBaseUrl(profile.openai.baseUrl);
  if (!base) return "custom";
  try {
    const u = new URL(base);
    const host = u.hostname.toLowerCase();
    const port = u.port;
    if ((host === "127.0.0.1" || host === "localhost") && port === "1234") return "lmstudio";
    if ((host === "127.0.0.1" || host === "localhost") && port === "8000") return "vllm";
    if ((host === "127.0.0.1" || host === "localhost") && port === "8080") return "llamacpp";
    if ((host === "127.0.0.1" || host === "localhost") && port === "11434") return "ollama-openai";
    if (host === "api.openai.com") return "openai";
    if (host === "api.deepseek.com") return "deepseek";
    if (host === "open.bigmodel.cn") return "zhipu";
    if (host === "dashscope.aliyuncs.com") return "dashscope";
    if (host === "api.siliconflow.cn") return "siliconflow";
  } catch {
    // 地址尚未写完整时按自定义处理
  }
  return "custom";
}

export function getOpenAIPreset(id: string): OpenAICompatiblePreset {
  return OPENAI_PRESETS.find((p) => p.id === id) ?? OPENAI_PRESETS[OPENAI_PRESETS.length - 1];
}

export function getProfileContextWindow(profile: ModelProfile): number {
  return profile.provider === "openai"
    ? profile.openai.contextWindow || DEFAULT_CONTEXT_WINDOW_OPENAI
    : profile.ollama.contextWindow || DEFAULT_CONTEXT_WINDOW_OLLAMA;
}

export type ContextBudget = {
  contextWindow: number;
  /** 预留给模型输出正文的 token 数。 */
  reserveOutputTokens: number;
  /** 写前参考资料可用的总字符数（已预留系统提示、写作要求与安全余量）。 */
  maxContextChars: number;
  /** 单次长章分段修订时每段的最大字符数。 */
  revisionChunkChars: number;
};

/**
 * 按模型上下文窗口估算可安全发送的参考内容长度。
 * 中文约 1 字 ≈ 1.2 token，系统提示与任务说明固定预留约 1500 token。
 */
export function getContextBudget(profile: ModelProfile): ContextBudget {
  const contextWindow = Math.max(2048, Math.round(getProfileContextWindow(profile)));
  const reserveOutputTokens = Math.min(4096, Math.max(512, Math.floor(contextWindow * 0.25)));
  const fixedInstructionTokens = 1500;
  const availableTokens = Math.max(500, contextWindow - reserveOutputTokens - fixedInstructionTokens);
  const maxContextChars = Math.max(
    1200,
    Math.min(16000, Math.floor((availableTokens * 0.85) / 1.2)),
  );
  const revisionChunkChars = Math.max(
    1200,
    Math.min(6000, Math.floor(((contextWindow - fixedInstructionTokens) * 0.5) / 1.2)),
  );
  return { contextWindow, reserveOutputTokens, maxContextChars, revisionChunkChars };
}

export function getActiveProfile(settings: ModelSettings): ModelProfile {
  return (
    settings.profiles.find((p) => p.id === settings.activeProfileId) ??
    settings.profiles[0]
  );
}

export function getProviderName(provider: ModelProvider): string {
  return provider === "openai" ? "OpenAI 兼容" : "Ollama 本地";
}

export function getProfileModelName(profile: ModelProfile): string {
  return profile.provider === "openai"
    ? profile.openai.model.trim()
    : profile.ollama.model.trim();
}

/** 只切换某套 API 配置下的具体模型，保留 Base URL / API Key / 配置名称与当前配置选择。 */
export function withProfileModel(settings: ModelSettings, profileId: string, model: string): ModelSettings {
  const nextModel = model.trim();
  return {
    ...settings,
    profiles: settings.profiles.map((profile) => {
      if (profile.id !== profileId) return profile;
      return profile.provider === "openai"
        ? { ...profile, openai: { ...profile.openai, model: nextModel } }
        : { ...profile, ollama: { ...profile.ollama, model: nextModel } };
    }),
  };
}

export function getActiveModelName(settings: ModelSettings): string {
  return getProfileModelName(getActiveProfile(settings));
}

export function getProfileLabel(profile: ModelProfile): string {
  const name = profile.name.trim() || "未命名配置";
  const model = getProfileModelName(profile);
  return model ? `${name} · ${model}` : `${name} · 未填模型`;
}

/** 返回该配置缺少哪些必填项；完整时返回空数组。 */
export function getProfileMissingFields(profile: ModelProfile): string[] {
  const missing: string[] = [];
  if (profile.provider === "openai") {
    const baseUrl = normalizeOpenAIBaseUrl(profile.openai.baseUrl);
    if (!baseUrl) missing.push("Base URL");
    if (baseUrl && openAIProfileNeedsKey(baseUrl) && !profile.openai.apiKey.trim()) {
      missing.push("API Key");
    }
    if (!profile.openai.model.trim()) missing.push("模型名");
  } else {
    if (!normalizeBaseUrl(profile.ollama.baseUrl)) missing.push("Ollama 服务地址");
    if (!profile.ollama.model.trim()) missing.push("模型名");
  }
  return missing;
}

export function isProfileConfigured(profile: ModelProfile): boolean {
  return getProfileMissingFields(profile).length === 0;
}

export function isProviderConfigured(settings: ModelSettings, provider: ModelProvider): boolean {
  const active = getActiveProfile(settings);
  if (active.provider !== provider) return false;
  return isProfileConfigured(active);
}

export function getConfiguredProfiles(settings: ModelSettings): ModelProfile[] {
  return settings.profiles.filter(isProfileConfigured);
}

export function isModelConfigured(settings: ModelSettings): boolean {
  const active = getActiveProfile(settings);
  if (active && isProfileConfigured(active)) return true;
  return settings.fallbackEnabled && getConfiguredProfiles(settings).length > 0;
}

/**
 * 调用顺序：当前配置最优先；启用自动降级时，其余已配置完整的配置按列表顺序追加。
 */
export function getCandidateProfiles(settings: ModelSettings): ModelProfile[] {
  const active = getActiveProfile(settings);
  if (!settings.fallbackEnabled) return active ? [active] : [];
  const rest = settings.profiles.filter((p) => p.id !== active?.id && isProfileConfigured(p));
  return active ? [active, ...rest] : rest;
}