use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex as StdMutex;
use std::time::UNIX_EPOCH;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::Manager;
use tokio::sync::watch;
use tauri_plugin_sql::{Migration, MigrationKind};

mod single_instance;
mod lan_sync;
mod webview2_loader;

// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[tauri::command]
fn greet(name: &str) -> String {
    format!("你好，{}！Rust 桥接已就绪", name)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProbeModelRequest {
    provider: String,
    base_url: String,
    api_key: Option<String>,
    model: Option<String>,
}

#[derive(Serialize)]
struct ProbeModelResult {
    ok: bool,
    status: u16,
    message: String,
    models: Vec<String>,
    warning: Option<String>,
}

fn truncate_text(s: &str, max_chars: usize) -> String {
    let clean = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out = String::new();
    for (i, ch) in clean.chars().enumerate() {
        if i >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

fn extract_error_detail(body: &str) -> String {
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(body) {
        let candidates = [
            value.pointer("/error/message"),
            value.get("message"),
            value.get("detail"),
            value.get("error"),
        ];
        for candidate in candidates {
            if let Some(text) = candidate.and_then(|v| v.as_str()) {
                if !text.trim().is_empty() {
                    return truncate_text(text, 180);
                }
            }
        }
    }
    if body.trim().is_empty() {
        "服务端没有返回错误详情".to_string()
    } else {
        truncate_text(body, 180)
    }
}

fn status_hint(provider: &str, status: u16) -> &'static str {
    match status {
        401 => "API Key 无效或已过期",
        403 => "没有权限访问该服务",
        404 => {
            if provider == "ollama" {
                "接口不存在，请检查 Ollama 服务地址"
            } else {
                "接口不存在，请检查服务地址（Base URL 通常以 /v1 结尾）"
            }
        }
        429 => "请求过于频繁或额度不足",
        500..=599 => "服务端暂时不可用",
        _ => "请求失败",
    }
}

fn map_reqwest_error(err: reqwest::Error, timeout_secs: u64) -> String {
    if err.is_timeout() {
        format!("请求超时（{timeout_secs} 秒），请检查网络、服务地址或设备是否能访问该地址。")
    } else if err.is_connect() {
        "无法连接到服务，请检查地址、端口和网络是否可达。".to_string()
    } else if err.is_builder() {
        format!("服务地址格式不正确：{err}")
    } else {
        format!("网络请求失败：{err}")
    }
}

fn parse_models(provider: &str, body: &str) -> Vec<String> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(body) else {
        return vec![];
    };
    let mut models: Vec<String> = if provider == "ollama" {
        value
            .get("models")
            .and_then(|v| v.as_array())
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| {
                        item.get("name")
                            .or_else(|| item.get("model"))
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                    })
                    .collect()
            })
            .unwrap_or_default()
    } else if let Some(items) = value.get("data").and_then(|v| v.as_array()) {
        items
            .iter()
            .filter_map(|item| item.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()))
            .collect()
    } else if let Some(items) = value.as_array() {
        items
            .iter()
            .filter_map(|item| {
                item.get("id")
                    .or_else(|| item.get("name"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
            })
            .collect()
    } else {
        vec![]
    };
    models.sort();
    models.dedup();
    models.truncate(300);
    models
}

#[allow(deprecated)]
fn build_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    // Android 上不依赖 rustls-platform-verifier（需要额外 Gradle AAR 和 JVM Context），
    // 直接使用随包内置的 Mozilla 根证书，HTTPS 请求在离线环境下也能稳定校验。
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let provider = rustls::crypto::CryptoProvider::get_default()
        .cloned()
        .unwrap_or_else(|| std::sync::Arc::new(rustls::crypto::ring::default_provider()));
    let mut tls = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("初始化 TLS 配置失败：{e}"))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    tls.alpn_protocols = vec![b"http/1.1".to_vec()];

    reqwest::Client::builder()
        .use_preconfigured_tls(tls)
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(timeout_secs))
        .user_agent("Qicheng/0.11.9")
        .build()
        .map_err(|e| format!("初始化网络客户端失败：{e}"))
}

#[tauri::command]
async fn probe_model(request: ProbeModelRequest) -> Result<ProbeModelResult, String> {
    let provider = request.provider.trim().to_lowercase();
    let base = request.base_url.trim().trim_end_matches('/').to_string();
    if base.is_empty() {
        return Err("请先填写服务地址。".to_string());
    }
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return Err("服务地址需要以 http:// 或 https:// 开头。".to_string());
    }

    let client = build_http_client(20)?;

    if provider == "ollama" {
        let url = reqwest::Url::parse(&format!("{base}/api/tags"))
            .map_err(|_| "Ollama 服务地址格式不正确。".to_string())?;
        let resp = client
            .get(url)
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await
            .map_err(|e| map_reqwest_error(e, 20))?;
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let detail = extract_error_detail(&body);
            return Ok(ProbeModelResult {
                ok: false,
                status: status.as_u16(),
                message: format!(
                    "{}（HTTP {}）：{}",
                    status_hint(&provider, status.as_u16()),
                    status.as_u16(),
                    detail
                ),
                models: vec![],
                warning: None,
            });
        }
        let models = parse_models("ollama", &body);
        let configured_model = request.model.unwrap_or_default().trim().to_string();
        let warning = if models.is_empty() {
            Some("已连接，但本机 Ollama 还没有可用模型，请先执行 ollama pull <模型名>。".to_string())
        } else if !configured_model.is_empty() && !models.iter().any(|m| m == &configured_model) {
            Some(format!(
                "已连接，但未找到模型「{configured_model}」，请先在电脑端执行 ollama pull {configured_model}（或改用列表中的模型名）。"
            ))
        } else {
            None
        };
        let message = if models.is_empty() {
            "Ollama 连接成功，暂无本地模型。".to_string()
        } else {
            format!("Ollama 连接成功，发现 {} 个本地模型。", models.len())
        };
        return Ok(ProbeModelResult {
            ok: true,
            status: status.as_u16(),
            message,
            models,
            warning,
        });
    }

    let api_key = request.api_key.unwrap_or_default().trim().to_string();
    let url = reqwest::Url::parse(&format!("{base}/models"))
        .map_err(|_| "服务地址格式不正确，请检查 Base URL。".to_string())?;
    let mut probe_req = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json");
    if !api_key.is_empty() {
        probe_req = probe_req.bearer_auth(&api_key);
    }
    let resp = probe_req
        .send()
        .await
        .map_err(|e| map_reqwest_error(e, 20))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let detail = extract_error_detail(&body);
        return Ok(ProbeModelResult {
            ok: false,
            status: status.as_u16(),
            message: format!(
                "{}（HTTP {}）：{}",
                status_hint("openai", status.as_u16()),
                status.as_u16(),
                detail
            ),
            models: vec![],
            warning: None,
        });
    }
    let models = parse_models("openai", &body);
    let configured_model = request.model.unwrap_or_default().trim().to_string();
    let warning = if !configured_model.is_empty()
        && !models.is_empty()
        && !models.iter().any(|m| m == &configured_model)
    {
        Some(format!(
            "已连接，但模型列表里没找到「{configured_model}」，请确认模型名是否可用（部分兼容服务不返回完整列表）。"
        ))
    } else {
        None
    };
    let message = if models.is_empty() {
        "连接成功（服务未返回模型列表）。".to_string()
    } else {
        format!("连接成功，服务返回 {} 个可用模型。", models.len())
    };
    Ok(ProbeModelResult {
        ok: true,
        status: status.as_u16(),
        message,
        models,
        warning,
    })
}


#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatMessageInput {
    role: String,
    content: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChatCompletionRequest {
    provider: String,
    base_url: String,
    api_key: Option<String>,
    model: String,
    messages: Vec<ChatMessageInput>,
    temperature: Option<f32>,
    #[serde(default)]
    top_p: Option<f32>,
    #[serde(default)]
    max_tokens: Option<u32>,
    #[serde(default)]
    presence_penalty: Option<f32>,
    #[serde(default)]
    frequency_penalty: Option<f32>,
    /// 附加请求参数（JSON 对象），会合并进请求体；model / messages / stream 三个键会被忽略。
    #[serde(default)]
    extra_params: Option<serde_json::Value>,
}

/// 生成参数：与 messages 分开持有，避免把 messages 移入请求体后无法再借用整个请求。
struct SamplingArgs {
    top_p: Option<f32>,
    max_tokens: Option<u32>,
    presence_penalty: Option<f32>,
    frequency_penalty: Option<f32>,
    extra: Option<serde_json::Value>,
}

impl SamplingArgs {
    fn from_request(request: &ChatCompletionRequest) -> Self {
        Self {
            top_p: request.top_p.map(|v| v.clamp(0.0, 1.0)),
            max_tokens: request.max_tokens.filter(|v| *v > 0),
            presence_penalty: request.presence_penalty.map(|v| v.clamp(-2.0, 2.0)),
            frequency_penalty: request.frequency_penalty.map(|v| v.clamp(-2.0, 2.0)),
            extra: request
                .extra_params
                .clone()
                .filter(|v| v.is_object()),
        }
    }
}

/// OpenAI 兼容接口：把采样参数与附加参数合并进请求体。
fn merge_openai_payload(payload: &mut serde_json::Value, sampling: &SamplingArgs) {
    let Some(obj) = payload.as_object_mut() else {
        return;
    };
    if let Some(v) = sampling.top_p {
        obj.insert("top_p".to_string(), serde_json::json!(v));
    }
    if let Some(v) = sampling.max_tokens {
        obj.insert("max_tokens".to_string(), serde_json::json!(v));
    }
    if let Some(v) = sampling.presence_penalty {
        obj.insert("presence_penalty".to_string(), serde_json::json!(v));
    }
    if let Some(v) = sampling.frequency_penalty {
        obj.insert("frequency_penalty".to_string(), serde_json::json!(v));
    }
    if let Some(extra) = sampling.extra.as_ref().and_then(|v| v.as_object()) {
        for (key, value) in extra {
            if matches!(key.as_str(), "model" | "messages" | "stream") {
                continue;
            }
            obj.insert(key.clone(), value.clone());
        }
    }
}

/// Ollama：采样参数放在 options 里；附加参数里的 options 会与内置项合并。
fn merge_ollama_payload(payload: &mut serde_json::Value, sampling: &SamplingArgs) {
    let Some(obj) = payload.as_object_mut() else {
        return;
    };
    let mut top_level: Vec<(String, serde_json::Value)> = Vec::new();
    {
        let options = obj
            .entry("options".to_string())
            .or_insert_with(|| serde_json::json!({}));
        if !options.is_object() {
            *options = serde_json::json!({});
        }
        if let Some(options) = options.as_object_mut() {
            if let Some(v) = sampling.top_p {
                options.insert("top_p".to_string(), serde_json::json!(v));
            }
            if let Some(v) = sampling.max_tokens {
                options.insert("num_predict".to_string(), serde_json::json!(v));
            }
            if let Some(v) = sampling.presence_penalty {
                options.insert("presence_penalty".to_string(), serde_json::json!(v));
            }
            if let Some(v) = sampling.frequency_penalty {
                options.insert("frequency_penalty".to_string(), serde_json::json!(v));
            }
            if let Some(extra) = sampling.extra.as_ref().and_then(|v| v.as_object()) {
                for (key, value) in extra {
                    match key.as_str() {
                        "model" | "messages" | "stream" => continue,
                        "options" => {
                            if let Some(extra_options) = value.as_object() {
                                for (option_key, option_value) in extra_options {
                                    options.insert(option_key.clone(), option_value.clone());
                                }
                            }
                        }
                        _ => top_level.push((key.clone(), value.clone())),
                    }
                }
            }
        }
    }
    for (key, value) in top_level {
        obj.insert(key, value);
    }
}

#[derive(Serialize)]
struct ChatCompletionResult {
    content: String,
}

fn extract_openai_content(value: &serde_json::Value) -> String {
    let message_content = value.pointer("/choices/0/message/content");
    match message_content {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(serde_json::Value::Array(parts)) => parts
            .iter()
            .filter_map(|part| part.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join(""),
        _ => value
            .pointer("/choices/0/text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
    }
}

#[tauri::command]
async fn chat_completion(request: ChatCompletionRequest) -> Result<ChatCompletionResult, String> {
    let provider = request.provider.trim().to_lowercase();
    let base = request.base_url.trim().trim_end_matches('/').to_string();
    if base.is_empty() {
        return Err("请先填写服务地址。".to_string());
    }
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return Err("服务地址需要以 http:// 或 https:// 开头。".to_string());
    }
    let model = request.model.trim().to_string();
    if model.is_empty() {
        return Err("请先填写模型名。".to_string());
    }
    if request.messages.is_empty() {
        return Err("缺少要发送给模型的内容。".to_string());
    }
    let sampling = SamplingArgs::from_request(&request);
    let temperature = request.temperature.map(|t| t.clamp(0.0, 2.0));
    let messages = request.messages;

    let client = build_http_client(120)?;

    if provider == "ollama" {
        let url = reqwest::Url::parse(&format!("{base}/api/chat"))
            .map_err(|_| "Ollama 服务地址格式不正确。".to_string())?;
        let mut payload = serde_json::json!({
            "model": model,
            "messages": messages,
            "stream": false,
            "options": {},
        });
        if let Some(t) = temperature {
            payload["options"]["temperature"] = serde_json::json!(t);
        }
        merge_ollama_payload(&mut payload, &sampling);
        let resp = client
            .post(url)
            .header(reqwest::header::ACCEPT, "application/json")
            .json(&payload)
            .send()
            .await
            .map_err(|e| map_reqwest_error(e, 120))?;
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let detail = extract_error_detail(&body);
            return Err(format!(
                "{}（HTTP {}）：{}",
                status_hint("ollama", status.as_u16()),
                status.as_u16(),
                detail
            ));
        }
        let value: serde_json::Value = serde_json::from_str(&body)
            .map_err(|_| format!("Ollama 返回了无法解析的内容：{}", truncate_text(&body, 120)))?;
        if let Some(err) = value.get("error").and_then(|v| v.as_str()) {
            return Err(format!("Ollama 返回错误：{}", truncate_text(err, 180)));
        }
        let content = value
            .pointer("/message/content")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if content.is_empty() {
            return Err("模型返回内容为空，请重试或更换模型。".to_string());
        }
        return Ok(ChatCompletionResult { content });
    }

    let api_key = request.api_key.unwrap_or_default().trim().to_string();
    let url = reqwest::Url::parse(&format!("{base}/chat/completions"))
        .map_err(|_| "服务地址格式不正确，请检查 Base URL。".to_string())?;
    let mut payload = serde_json::json!({
        "model": model,
        "messages": messages,
        "stream": false,
    });
    if let Some(t) = temperature {
        payload["temperature"] = serde_json::json!(t);
    }
    merge_openai_payload(&mut payload, &sampling);
    let mut chat_req = client
        .post(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .json(&payload);
    if !api_key.is_empty() {
        chat_req = chat_req.bearer_auth(&api_key);
    }
    let resp = chat_req
        .send()
        .await
        .map_err(|e| map_reqwest_error(e, 120))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let detail = extract_error_detail(&body);
        return Err(format!(
            "{}（HTTP {}）：{}",
            status_hint("openai", status.as_u16()),
            status.as_u16(),
            detail
        ));
    }
    let value: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| format!("模型服务返回了无法解析的内容：{}", truncate_text(&body, 120)))?;
    if let Some(err) = value.pointer("/error/message").and_then(|v| v.as_str()) {
        return Err(format!("模型服务返回错误：{}", truncate_text(err, 180)));
    }
    let content = extract_openai_content(&value).trim().to_string();
    if content.is_empty() {
        return Err("模型返回内容为空，请重试或更换模型。".to_string());
    }
    Ok(ChatCompletionResult { content })
}


const CHAT_TIMEOUT_SECS: u64 = 120;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatStreamEvent {
    kind: String,
    text: String,
}

#[derive(Default)]
struct ChatCancelState {
    channels: StdMutex<HashMap<String, watch::Sender<bool>>>,
}

async fn wait_or_cancel<T, F>(future: F, cancel_rx: &mut watch::Receiver<bool>) -> Result<T, String>
where
    F: std::future::Future<Output = T>,
{
    if *cancel_rx.borrow() {
        return Err("已取消生成。".to_string());
    }
    tokio::select! {
        _ = cancel_rx.changed() => Err("已取消生成。".to_string()),
        value = future => Ok(value),
    }
}

fn extract_openai_delta(value: &serde_json::Value) -> String {
    match value.pointer("/choices/0/delta/content") {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(serde_json::Value::Array(parts)) => parts
            .iter()
            .filter_map(|part| part.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join(""),
        _ => value
            .pointer("/choices/0/text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
    }
}

fn extract_openai_reasoning_delta(value: &serde_json::Value) -> String {
    for pointer in [
        "/choices/0/delta/reasoning_content",
        "/choices/0/delta/reasoning",
    ] {
        if let Some(serde_json::Value::String(s)) = value.pointer(pointer) {
            if !s.is_empty() {
                return s.clone();
            }
        }
    }
    String::new()
}

fn emit_stream_delta(
    on_event: &Channel<ChatStreamEvent>,
    content: &mut String,
    delta: &str,
) -> Result<(), String> {
    if delta.is_empty() {
        return Ok(());
    }
    content.push_str(delta);
    on_event
        .send(ChatStreamEvent {
            kind: "delta".to_string(),
            text: delta.to_string(),
        })
        .map_err(|_| "前端已断开连接。".to_string())
}

fn handle_openai_stream_line(
    line: &str,
    content: &mut String,
    on_event: &Channel<ChatStreamEvent>,
) -> Result<bool, String> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with(':') {
        return Ok(false);
    }
    let payload = if let Some(rest) = trimmed.strip_prefix("data:") {
        rest.trim()
    } else if trimmed.starts_with("event:")
        || trimmed.starts_with("id:")
        || trimmed.starts_with("retry:")
    {
        return Ok(false);
    } else {
        trimmed
    };
    if payload == "[DONE]" {
        return Ok(true);
    }
    let Ok(value) = serde_json::from_str::<serde_json::Value>(payload) else {
        return Ok(false);
    };
    if let Some(err) = value.pointer("/error/message").and_then(|v| v.as_str()) {
        return Err(format!("模型服务返回错误：{}", truncate_text(err, 180)));
    }
    let reasoning = extract_openai_reasoning_delta(&value);
    if !reasoning.is_empty() {
        on_event
            .send(ChatStreamEvent {
                kind: "reasoning".to_string(),
                text: reasoning,
            })
            .map_err(|_| "前端已断开连接。".to_string())?;
    }
    let delta = extract_openai_delta(&value);
    emit_stream_delta(on_event, content, &delta)?;
    Ok(false)
}

fn handle_ollama_stream_line(
    line: &str,
    content: &mut String,
    on_event: &Channel<ChatStreamEvent>,
) -> Result<bool, String> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }
    let value: serde_json::Value = serde_json::from_str(trimmed)
        .map_err(|_| format!("Ollama 返回了无法解析的内容：{}", truncate_text(trimmed, 120)))?;
    if let Some(err) = value.get("error").and_then(|v| v.as_str()) {
        return Err(format!("Ollama 返回错误：{}", truncate_text(err, 180)));
    }
    let delta = value
        .pointer("/message/content")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    emit_stream_delta(on_event, content, delta)?;
    Ok(value.get("done").and_then(|v| v.as_bool()).unwrap_or(false))
}

async fn consume_chat_stream(
    resp: reqwest::Response,
    provider: &str,
    on_event: &Channel<ChatStreamEvent>,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<String, String> {
    let mut stream = resp.bytes_stream();
    let mut byte_buf: Vec<u8> = Vec::new();
    let mut raw_bytes: Vec<u8> = Vec::new();
    let mut content = String::new();
    let mut finished = false;

    while !finished {
        let chunk = wait_or_cancel(stream.next(), cancel_rx).await?;
        let Some(chunk) = chunk else {
            break;
        };
        let chunk = chunk.map_err(|e| map_reqwest_error(e, CHAT_TIMEOUT_SECS))?;
        raw_bytes.extend_from_slice(&chunk);
        byte_buf.extend_from_slice(&chunk);

        while let Some(pos) = byte_buf.iter().position(|b| *b == b'\n') {
            let mut line_bytes: Vec<u8> = byte_buf.drain(..=pos).collect();
            if line_bytes.last() == Some(&b'\n') {
                line_bytes.pop();
            }
            if line_bytes.last() == Some(&b'\r') {
                line_bytes.pop();
            }
            let line = String::from_utf8_lossy(&line_bytes);
            let done = if provider == "ollama" {
                handle_ollama_stream_line(&line, &mut content, on_event)?
            } else {
                handle_openai_stream_line(&line, &mut content, on_event)?
            };
            if done {
                finished = true;
                break;
            }
        }
    }

    if !finished && !byte_buf.is_empty() {
        let mut line_bytes = byte_buf;
        if line_bytes.last() == Some(&b'\r') {
            line_bytes.pop();
        }
        let line = String::from_utf8_lossy(&line_bytes);
        if provider == "ollama" {
            let _ = handle_ollama_stream_line(&line, &mut content, on_event)?;
        } else {
            let _ = handle_openai_stream_line(&line, &mut content, on_event)?;
        }
    }

    if content.trim().is_empty() && !raw_bytes.is_empty() {
        let raw_text = String::from_utf8_lossy(&raw_bytes);
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw_text) {
            if provider == "ollama" {
                if let Some(err) = value.get("error").and_then(|v| v.as_str()) {
                    return Err(format!("Ollama 返回错误：{}", truncate_text(err, 180)));
                }
                let fallback = value
                    .pointer("/message/content")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if !fallback.trim().is_empty() {
                    emit_stream_delta(on_event, &mut content, fallback.trim())?;
                }
            } else {
                if let Some(err) = value.pointer("/error/message").and_then(|v| v.as_str()) {
                    return Err(format!("模型服务返回错误：{}", truncate_text(err, 180)));
                }
                let fallback = extract_openai_content(&value);
                if !fallback.trim().is_empty() {
                    emit_stream_delta(on_event, &mut content, fallback.trim())?;
                }
            }
        }
    }

    Ok(content)
}

async fn run_chat_stream(
    request: ChatCompletionRequest,
    on_event: Channel<ChatStreamEvent>,
    mut cancel_rx: watch::Receiver<bool>,
) -> Result<ChatCompletionResult, String> {
    let provider = request.provider.trim().to_lowercase();
    let base = request.base_url.trim().trim_end_matches('/').to_string();
    if base.is_empty() {
        return Err("请先填写服务地址。".to_string());
    }
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return Err("服务地址需要以 http:// 或 https:// 开头。".to_string());
    }
    let model = request.model.trim().to_string();
    if model.is_empty() {
        return Err("请先填写模型名。".to_string());
    }
    if request.messages.is_empty() {
        return Err("缺少要发送给模型的内容。".to_string());
    }
    let sampling = SamplingArgs::from_request(&request);
    let temperature = request.temperature.map(|t| t.clamp(0.0, 2.0));
    let messages = request.messages;
    let client = build_http_client(CHAT_TIMEOUT_SECS)?;

    if provider == "ollama" {
        let url = reqwest::Url::parse(&format!("{base}/api/chat"))
            .map_err(|_| "Ollama 服务地址格式不正确。".to_string())?;
        let mut payload = serde_json::json!({
            "model": model,
            "messages": messages,
            "stream": true,
            "options": {},
        });
        if let Some(t) = temperature {
            payload["options"]["temperature"] = serde_json::json!(t);
        }
        merge_ollama_payload(&mut payload, &sampling);
        let resp = wait_or_cancel(
            client
                .post(url)
                .header(reqwest::header::ACCEPT, "application/x-ndjson, application/json")
                .json(&payload)
                .send(),
            &mut cancel_rx,
        )
        .await?
        .map_err(|e| map_reqwest_error(e, CHAT_TIMEOUT_SECS))?;

        let status = resp.status();
        if !status.is_success() {
            let body = wait_or_cancel(resp.text(), &mut cancel_rx)
                .await?
                .unwrap_or_default();
            let detail = extract_error_detail(&body);
            return Err(format!(
                "{}（HTTP {}）：{}",
                status_hint("ollama", status.as_u16()),
                status.as_u16(),
                detail
            ));
        }

        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_lowercase();
        if content_type.contains("application/json") {
            let body = wait_or_cancel(resp.text(), &mut cancel_rx)
                .await?
                .map_err(|e| map_reqwest_error(e, CHAT_TIMEOUT_SECS))?;
            let value: serde_json::Value = serde_json::from_str(&body).map_err(|_| {
                format!("Ollama 返回了无法解析的内容：{}", truncate_text(&body, 120))
            })?;
            if let Some(err) = value.get("error").and_then(|v| v.as_str()) {
                return Err(format!("Ollama 返回错误：{}", truncate_text(err, 180)));
            }
            let content = value
                .pointer("/message/content")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if content.is_empty() {
                return Err("模型返回内容为空，请重试或更换模型。".to_string());
            }
            let mut full = String::new();
            emit_stream_delta(&on_event, &mut full, &content)?;
            return Ok(ChatCompletionResult { content: full });
        }

        let content = consume_chat_stream(resp, "ollama", &on_event, &mut cancel_rx).await?;
        if content.trim().is_empty() {
            return Err("模型返回内容为空，请重试或更换模型。".to_string());
        }
        return Ok(ChatCompletionResult { content });
    }

    let api_key = request.api_key.unwrap_or_default().trim().to_string();
    let url = reqwest::Url::parse(&format!("{base}/chat/completions"))
        .map_err(|_| "服务地址格式不正确，请检查 Base URL。".to_string())?;
    let mut payload = serde_json::json!({
        "model": model,
        "messages": messages,
        "stream": true,
    });
    if let Some(t) = temperature {
        payload["temperature"] = serde_json::json!(t);
    }
    merge_openai_payload(&mut payload, &sampling);
    let mut stream_req = client
        .post(url)
        .header(reqwest::header::ACCEPT, "text/event-stream, application/json")
        .json(&payload);
    if !api_key.is_empty() {
        stream_req = stream_req.bearer_auth(&api_key);
    }
    let resp = wait_or_cancel(stream_req.send(), &mut cancel_rx)
        .await?
        .map_err(|e| map_reqwest_error(e, CHAT_TIMEOUT_SECS))?;

    let status = resp.status();
    if !status.is_success() {
        let body = wait_or_cancel(resp.text(), &mut cancel_rx)
            .await?
            .unwrap_or_default();
        let detail = extract_error_detail(&body);
        return Err(format!(
            "{}（HTTP {}）：{}",
            status_hint("openai", status.as_u16()),
            status.as_u16(),
            detail
        ));
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();
    if content_type.contains("application/json") {
        let body = wait_or_cancel(resp.text(), &mut cancel_rx)
            .await?
            .map_err(|e| map_reqwest_error(e, CHAT_TIMEOUT_SECS))?;
        let value: serde_json::Value = serde_json::from_str(&body).map_err(|_| {
            format!("模型服务返回了无法解析的内容：{}", truncate_text(&body, 120))
        })?;
        if let Some(err) = value.pointer("/error/message").and_then(|v| v.as_str()) {
            return Err(format!("模型服务返回错误：{}", truncate_text(err, 180)));
        }
        let content = extract_openai_content(&value).trim().to_string();
        if content.is_empty() {
            return Err("模型返回内容为空，请重试或更换模型。".to_string());
        }
        let mut full = String::new();
        emit_stream_delta(&on_event, &mut full, &content)?;
        return Ok(ChatCompletionResult { content: full });
    }

    let content = consume_chat_stream(resp, "openai", &on_event, &mut cancel_rx).await?;
    if content.trim().is_empty() {
        return Err("模型返回内容为空，请重试或更换模型。".to_string());
    }
    Ok(ChatCompletionResult { content })
}

#[tauri::command]
async fn chat_completion_stream(
    request: ChatCompletionRequest,
    request_id: String,
    on_event: Channel<ChatStreamEvent>,
    state: tauri::State<'_, ChatCancelState>,
) -> Result<ChatCompletionResult, String> {
    let request_id = request_id.trim().to_string();
    if request_id.is_empty() {
        return Err("缺少请求标识。".to_string());
    }
    let (cancel_tx, cancel_rx) = watch::channel(false);
    {
        let mut channels = state
            .channels
            .lock()
            .map_err(|_| "取消状态异常。".to_string())?;
        channels.insert(request_id.clone(), cancel_tx);
    }
    let result = run_chat_stream(request, on_event, cancel_rx).await;
    if let Ok(mut channels) = state.channels.lock() {
        channels.remove(&request_id);
    }
    result
}

#[tauri::command]
fn cancel_chat_completion(request_id: String, state: tauri::State<'_, ChatCancelState>) -> bool {
    let Ok(mut channels) = state.channels.lock() else {
        return false;
    };
    if let Some(cancel_tx) = channels.remove(&request_id) {
        let _ = cancel_tx.send(true);
        true
    } else {
        false
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RollingBackupInfo {
    slot: u32,
    size: u64,
    modified_at: u64,
}

fn rolling_backup_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位应用数据目录：{e}"))?;
    let dir = base.join("rolling-backups");
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建自动备份目录：{e}"))?;
    Ok(dir)
}

fn rolling_backup_path(app: &tauri::AppHandle, slot: u32) -> Result<PathBuf, String> {
    if !(1..=3).contains(&slot) {
        return Err("自动备份槽位只能是 1 到 3。".to_string());
    }
    Ok(rolling_backup_dir(app)?.join(format!("backup-{slot}.json")))
}

#[tauri::command]
fn write_rolling_backup(app: tauri::AppHandle, slot: u32, content: String) -> Result<String, String> {
    let path = rolling_backup_path(&app, slot)?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, content.as_bytes()).map_err(|e| format!("写入自动备份失败：{e}"))?;
    if path.exists() {
        fs::remove_file(&path).map_err(|e| format!("替换自动备份失败：{e}"))?;
    }
    fs::rename(&tmp, &path).map_err(|e| format!("保存自动备份失败：{e}"))?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn list_rolling_backups(app: tauri::AppHandle) -> Result<Vec<RollingBackupInfo>, String> {
    let mut out = Vec::new();
    for slot in 1..=3u32 {
        let path = rolling_backup_path(&app, slot)?;
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let modified_at = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        out.push(RollingBackupInfo {
            slot,
            size: meta.len(),
            modified_at,
        });
    }
    out.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    Ok(out)
}

#[tauri::command]
fn read_rolling_backup(app: tauri::AppHandle, slot: u32) -> Result<String, String> {
    let path = rolling_backup_path(&app, slot)?;
    fs::read_to_string(&path).map_err(|e| format!("读取自动备份失败：{e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let migrations = vec![
        Migration {
            version: 1,
            description: "init_novel_workbench_schema",
            sql: include_str!("../migrations/0001_init.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 2,
            description: "add_work_assets",
            sql: include_str!("../migrations/0002_work_assets.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 3,
            description: "add_ai_sessions",
            sql: include_str!("../migrations/0003_ai_sessions.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 4,
            description: "add_work_center",
            sql: include_str!("../migrations/0004_work_center.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 5,
            description: "add_trash_and_snapshots",
            sql: include_str!("../migrations/0005_trash_snapshots.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 6,
            description: "add_snapshot_pin",
            sql: include_str!("../migrations/0006_snapshot_pin.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 7,
            description: "add_foreshadowings",
            sql: include_str!("../migrations/0007_foreshadowings.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 8,
            description: "add_lan_sync_metadata",
            sql: include_str!("../migrations/0008_lan_sync.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 9,
            description: "add_work_cover_image",
            sql: include_str!("../migrations/0009_work_cover.sql"),
            kind: MigrationKind::Up,
        },
    ];

    // Windows 桌面端：先检查是否已有同应用窗口在运行。
    // 两个实例共用同一个 WebView2 用户数据目录，第二个实例直接创建窗口会失败并闪退
    // （HRESULT 0x800700AA），所以在这里提前拦截：切到已有窗口 / 弹窗说明后退出。
    if single_instance::guard_existing_instance() {
        std::process::exit(0);
    }
    // 兜底：release 下 panic = abort，挂一个中文提示框，避免意外失败时静默闪退。
    single_instance::install_panic_hook();
    // Windows GNU 桌面端：先把内置的 WebView2Loader.dll 释放并预加载，再初始化 WebView2。
    if let Err(err) = webview2_loader::prepare() {
        single_instance::report_startup_failure(&err);
        std::process::exit(1);
    }

    let result = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations("sqlite:novel-workbench.db", migrations)
                .build(),
        )
        .manage(ChatCancelState::default())
        .manage(lan_sync::LanSyncState::default())
        .invoke_handler(tauri::generate_handler![
            greet,
            probe_model,
            chat_completion,
            chat_completion_stream,
            cancel_chat_completion,
            write_rolling_backup,
            list_rolling_backups,
            read_rolling_backup,
            lan_sync::lan_sync_host_start,
            lan_sync::lan_sync_host_stop,
            lan_sync::lan_sync_host_poll,
            lan_sync::lan_sync_host_approve,
            lan_sync::lan_sync_host_send,
            lan_sync::lan_sync_discover,
            lan_sync::lan_sync_client_connect,
            lan_sync::lan_sync_client_poll,
            lan_sync::lan_sync_client_send,
            lan_sync::lan_sync_client_close
        ])
        .run(tauri::generate_context!());
    if let Err(err) = result {
        single_instance::report_startup_failure(&err.to_string());
        std::process::exit(1);
    }
}
