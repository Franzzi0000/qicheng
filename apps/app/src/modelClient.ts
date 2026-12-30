import { Channel, invoke } from "@tauri-apps/api/core";
import {
  getCandidateProfiles,
  getProfileLabel,
  getProfileMissingFields,
  normalizeBaseUrl,
  normalizeOpenAIBaseUrl,
  parseExtraParams,
  type ModelProfile,
  type ModelSettings,
} from "./modelConfig";

export type ProbeModelResult = {
  ok: boolean;
  status: number;
  message: string;
  models: string[];
  warning: string | null;
};

type ProbeRequest = {
  provider: string;
  baseUrl: string;
  apiKey?: string | null;
  model?: string | null;
};

type ChatRequest = {
  provider: string;
  baseUrl: string;
  apiKey: string | null;
  model: string;
  messages: ChatMessage[];
  temperature: number | null;
  topP: number | null;
  maxTokens: number | null;
  presencePenalty: number | null;
  frequencyPenalty: number | null;
  extraParams: Record<string, unknown> | null;
};

function validateProfile(
  profile: ModelProfile,
  options: { requireModel?: boolean } = {},
): void {
  const missing = getProfileMissingFields(profile);
  const relevant =
    options.requireModel === false
      ? missing.filter((field) => field !== "模型名")
      : missing;
  if (relevant.length) {
    throw new Error(`配置「${profile.name}」不完整：缺少 ${relevant.join("、")}。`);
  }
}

function errorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

function buildProbeRequest(
  profile: ModelProfile,
  includeModel: boolean,
): ProbeRequest {
  if (profile.provider === "openai") {
    return {
      provider: "openai",
      baseUrl: normalizeOpenAIBaseUrl(profile.openai.baseUrl),
      apiKey: profile.openai.apiKey.trim(),
      ...(includeModel ? { model: profile.openai.model.trim() } : {}),
    };
  }
  return {
    provider: "ollama",
    baseUrl: normalizeBaseUrl(profile.ollama.baseUrl),
    ...(includeModel ? { model: profile.ollama.model.trim() } : {}),
  };
}

function buildChatRequest(
  profile: ModelProfile,
  messages: ChatMessage[],
  temperature: number,
): ChatRequest {
  // 自定义生成参数开启时，由配置里的参数决定请求体；留空表示不发送该参数。
  const sampling = profile.sampling;
  const custom = sampling?.enabled === true;
  const extra = custom ? parseExtraParams(sampling.extraParams) : null;
  const extraParams = extra && extra.ok && Object.keys(extra.value).length ? extra.value : null;
  return {
    provider: profile.provider,
    baseUrl:
      profile.provider === "openai"
        ? normalizeOpenAIBaseUrl(profile.openai.baseUrl)
        : normalizeBaseUrl(profile.ollama.baseUrl),
    apiKey: profile.provider === "openai" ? profile.openai.apiKey.trim() : null,
    model:
      profile.provider === "openai"
        ? profile.openai.model.trim()
        : profile.ollama.model.trim(),
    messages,
    temperature: custom ? sampling.temperature : temperature,
    topP: custom ? sampling.topP : null,
    maxTokens: custom ? sampling.maxTokens : null,
    presencePenalty: custom ? sampling.presencePenalty : null,
    frequencyPenalty: custom ? sampling.frequencyPenalty : null,
    extraParams,
  };
}

export async function probeModelConnection(profile: ModelProfile): Promise<ProbeModelResult> {
  validateProfile(profile);
  const request = buildProbeRequest(profile, true);
  try {
    return await invoke<ProbeModelResult>("probe_model", { request });
  } catch (err) {
    throw new Error(errorText(err));
  }
}

/** 读取服务端可用模型列表（不需要先填写模型名）。 */
export async function fetchAvailableModels(profile: ModelProfile): Promise<ProbeModelResult> {
  validateProfile(profile, { requireModel: false });
  const request = buildProbeRequest(profile, false);
  try {
    return await invoke<ProbeModelResult>("probe_model", { request });
  } catch (err) {
    throw new Error(errorText(err));
  }
}

export type ChatRole = "system" | "user" | "assistant";

export type ChatMessage = {
  role: ChatRole;
  content: string;
};

export type ChatCompletionOptions = {
  temperature?: number;
};

type ChatCompletionResponse = {
  content: string;
};

export type ModelFallbackInfo = {
  /** 失败的上一个配置显示名 */
  fromName: string;
  /** 接下来尝试的配置显示名 */
  toName: string;
  reason: string;
  /** 第几次降级（从 1 开始） */
  attempt: number;
  /** 本次参与尝试的配置总数 */
  total: number;
};

type AttemptFailure = {
  label: string;
  reason: string;
};

function formatAttemptFailures(failures: AttemptFailure[]): string {
  if (failures.length === 1) return failures[0].reason;
  const lines = failures.map((f, i) => `${i + 1}. ${f.label}：${f.reason}`);
  return `模型调用失败，已尝试 ${failures.length} 个配置：\n${lines.join("\n")}`;
}

export async function chatCompletion(
  settings: ModelSettings,
  messages: ChatMessage[],
  options: ChatCompletionOptions = {},
): Promise<string> {
  if (!messages.length) throw new Error("缺少对话内容。");
  const candidates = getCandidateProfiles(settings);
  if (!candidates.length) {
    const active = settings.profiles[0];
    if (active) validateProfile(active);
    throw new Error("尚未配置模型。请到「设置 → AI 与模型」填写配置。");
  }
  const failures: AttemptFailure[] = [];
  for (const profile of candidates) {
    const label = getProfileLabel(profile);
    try {
      validateProfile(profile);
      const res = await invoke<ChatCompletionResponse>("chat_completion", {
        request: buildChatRequest(profile, messages, options.temperature ?? 0.7),
      });
      if (!res || typeof res.content !== "string" || !res.content.trim()) {
        throw new Error("模型返回内容为空，请重试或更换模型。");
      }
      return res.content;
    } catch (err) {
      failures.push({ label, reason: errorText(err) });
    }
  }
  throw new Error(formatAttemptFailures(failures));
}

export type ChatStreamEvent = {
  kind: string;
  text: string;
};

export type ChatStreamOptions = {
  temperature?: number;
  requestId: string;
  onDelta: (delta: string) => void;
  onReasoning?: (delta: string) => void;
  /** 主配置在输出任何正文之前失败，即将切换到下一个配置时调用；调用方可清理上一轮的思考内容并提示用户。 */
  onFallback?: (info: ModelFallbackInfo) => void;
};

export async function chatCompletionStream(
  settings: ModelSettings,
  messages: ChatMessage[],
  options: ChatStreamOptions,
): Promise<string> {
  if (!messages.length) throw new Error("缺少对话内容。");
  if (!options.requestId.trim()) throw new Error("缺少请求标识。");

  const candidates = getCandidateProfiles(settings);
  if (!candidates.length) {
    const active = settings.profiles[0];
    if (active) validateProfile(active);
    throw new Error("尚未配置模型。请到「设置 → AI 与模型」填写配置。");
  }

  const failures: AttemptFailure[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const profile = candidates[i];
    const label = getProfileLabel(profile);
    const missing = getProfileMissingFields(profile);
    if (missing.length) {
      const reason = `配置不完整：缺少 ${missing.join("、")}。`;
      failures.push({ label, reason });
      if (i + 1 < candidates.length) {
        options.onFallback?.({
          fromName: label,
          toName: getProfileLabel(candidates[i + 1]),
          reason,
          attempt: i + 1,
          total: candidates.length,
        });
        continue;
      }
      break;
    }

    const request = buildChatRequest(profile, messages, options.temperature ?? 0.7);
    let streamed = "";
    let emitted = false;
    const channel = new Channel<ChatStreamEvent>((event) => {
      if (!event || typeof event.text !== "string" || !event.text) return;
      if (event.kind === "delta") {
        emitted = true;
        streamed += event.text;
        options.onDelta(event.text);
      } else if (event.kind === "reasoning") {
        options.onReasoning?.(event.text);
      }
    });

    try {
      const res = await invoke<ChatCompletionResponse>("chat_completion_stream", {
        request,
        requestId: options.requestId,
        onEvent: channel,
      });
      if (!res || typeof res.content !== "string") {
        throw new Error("模型返回格式不正确。");
      }
      const content = res.content || streamed;
      if (!content.trim()) {
        throw new Error("模型返回内容为空，请重试或更换模型。");
      }
      return content;
    } catch (err) {
      const message = errorText(err);
      if (message.includes("已取消生成")) {
        throw new Error(message);
      }
      if (emitted) {
        // 已经输出过正文时无法无痕降级，保留已生成部分并说明原因。
        throw new Error(`模型「${label}」输出中途中断：${message}`);
      }
      failures.push({ label, reason: message });
      if (i + 1 < candidates.length) {
        options.onFallback?.({
          fromName: label,
          toName: getProfileLabel(candidates[i + 1]),
          reason: message,
          attempt: i + 1,
          total: candidates.length,
        });
        continue;
      }
    }
  }

  throw new Error(formatAttemptFailures(failures));
}

export async function cancelChatCompletion(requestId: string): Promise<void> {
  const id = requestId.trim();
  if (!id) return;
  try {
    await invoke("cancel_chat_completion", { requestId: id });
  } catch {
    // 取消失败（例如请求已经结束）时忽略
  }
}