//! 同一局域网内的点对点同步传输层。
//!
//! 这一层只负责三件事：
//! 1. 设备发现（UDP 广播，失败时可退回手动输入地址）；
//! 2. 设备码 + 一次性同步码校验与主机确认；
//! 3. 基于 X25519 + HKDF + AES-256-GCM 的加密 TCP 帧传输。
//!
//! 业务数据（同步包导出、合并、写库）留在前端 TypeScript 数据库层完成，
//! 避免 Rust 与 tauri-plugin-sql 两个连接同时写同一个 SQLite 文件。

use ring::rand::SecureRandom;
use ring::{aead, agreement, hkdf, rand};
use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

const PROTOCOL_VERSION: u32 = 1;
const DISCOVERY_PORT: u16 = 47832;
const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;
const SYNC_CODE_TTL_MS: u64 = 120_000;
const APPROVAL_TIMEOUT_MS: u64 = 60_000;
const MAX_FAILED_ATTEMPTS: u32 = 5;
const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const AEAD_AAD: &[u8] = b"qicheng-lan-sync-v1";

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn compact_code(input: &str) -> String {
    input
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

fn clean_name(input: &str, fallback: &str) -> String {
    let cleaned = input.trim();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned.chars().take(40).collect()
    }
}

fn random_bytes(len: usize) -> Result<Vec<u8>, String> {
    let rng = rand::SystemRandom::new();
    let mut buf = vec![0u8; len];
    rng.fill(&mut buf)
        .map_err(|_| "安全随机数生成失败。".to_string())?;
    Ok(buf)
}

/// 生成易读、无 0/O/1/I/L 等易混淆字符的一次性校验码。
fn generate_code(len: usize) -> Result<String, String> {
    let rng = rand::SystemRandom::new();
    let mut out = String::with_capacity(len);
    let mut buf = [0u8; 32];
    while out.len() < len {
        rng.fill(&mut buf)
            .map_err(|_| "安全随机数生成失败。".to_string())?;
        for &b in &buf {
            // 31 * 8 = 248，拒绝采样避免取模偏差。
            if b < 248 {
                out.push(CODE_ALPHABET[(b as usize) % CODE_ALPHABET.len()] as char);
                if out.len() == len {
                    break;
                }
            }
        }
    }
    Ok(out)
}

struct SessionKeys {
    c2s: [u8; 32],
    s2c: [u8; 32],
}

struct KeyLen(usize);
impl hkdf::KeyType for KeyLen {
    fn len(&self) -> usize {
        self.0
    }
}

fn derive_session_keys(
    shared: &[u8],
    client_nonce: &[u8],
    server_nonce: &[u8],
    sync_code_compact: &str,
) -> Result<SessionKeys, String> {
    let mut ikm = Vec::with_capacity(shared.len() + sync_code_compact.len());
    ikm.extend_from_slice(shared);
    ikm.extend_from_slice(sync_code_compact.as_bytes());
    let mut salt = Vec::with_capacity(client_nonce.len() + server_nonce.len());
    salt.extend_from_slice(client_nonce);
    salt.extend_from_slice(server_nonce);

    let prk = hkdf::Salt::new(hkdf::HKDF_SHA256, &salt).extract(&ikm);
    let mut c2s = [0u8; 32];
    let mut s2c = [0u8; 32];
    prk.expand(&[b"qicheng-lan-sync-v1/c2s"], KeyLen(32))
        .and_then(|okm| okm.fill(&mut c2s).map_err(|_| ring::error::Unspecified))
        .map_err(|_| "派生同步密钥失败。".to_string())?;
    prk.expand(&[b"qicheng-lan-sync-v1/s2c"], KeyLen(32))
        .and_then(|okm| okm.fill(&mut s2c).map_err(|_| ring::error::Unspecified))
        .map_err(|_| "派生同步密钥失败。".to_string())?;
    Ok(SessionKeys { c2s, s2c })
}

fn generate_keypair() -> Result<(agreement::EphemeralPrivateKey, Vec<u8>), String> {
    let rng = rand::SystemRandom::new();
    let private = agreement::EphemeralPrivateKey::generate(&agreement::X25519, &rng)
        .map_err(|_| "生成加密密钥失败。".to_string())?;
    let public = private
        .compute_public_key()
        .map_err(|_| "生成加密公钥失败。".to_string())?
        .as_ref()
        .to_vec();
    Ok((private, public))
}

fn compute_shared(
    private: agreement::EphemeralPrivateKey,
    peer_public: &[u8],
) -> Result<Vec<u8>, String> {
    let peer = agreement::UnparsedPublicKey::new(&agreement::X25519, peer_public);
    agreement::agree_ephemeral(private, &peer, |secret| secret.to_vec())
        .map_err(|_| "密钥协商失败。".to_string())
}

struct Cipher {
    key: aead::LessSafeKey,
}

impl Cipher {
    fn new(key: [u8; 32]) -> Result<Self, String> {
        let unbound = aead::UnboundKey::new(&aead::AES_256_GCM, &key)
            .map_err(|_| "初始化加密通道失败。".to_string())?;
        Ok(Self {
            key: aead::LessSafeKey::new(unbound),
        })
    }

    fn seal(&self, seq: &mut u64, plaintext: &[u8]) -> Result<Vec<u8>, String> {
        let mut nonce_bytes = [0u8; 12];
        nonce_bytes[4..].copy_from_slice(&seq.to_be_bytes());
        *seq = seq.checked_add(1).ok_or_else(|| "加密序号溢出。".to_string())?;
        let nonce = aead::Nonce::assume_unique_for_key(nonce_bytes);
        let mut in_out = plaintext.to_vec();
        self.key
            .seal_in_place_append_tag(nonce, aead::Aad::from(AEAD_AAD), &mut in_out)
            .map_err(|_| "加密同步数据失败。".to_string())?;
        Ok(in_out)
    }

    fn open(&self, seq: &mut u64, ciphertext: &[u8]) -> Result<Vec<u8>, String> {
        let mut nonce_bytes = [0u8; 12];
        nonce_bytes[4..].copy_from_slice(&seq.to_be_bytes());
        *seq = seq.checked_add(1).ok_or_else(|| "加密序号溢出。".to_string())?;
        let nonce = aead::Nonce::assume_unique_for_key(nonce_bytes);
        let mut data = ciphertext.to_vec();
        let plain = self
            .key
            .open_in_place(nonce, aead::Aad::from(AEAD_AAD), &mut data)
            .map_err(|_| "同步校验失败，请确认同步码是否正确。".to_string())?;
        Ok(plain.to_vec())
    }
}

#[derive(Serialize, Deserialize)]
struct EncEnvelope {
    d: String,
}

async fn read_frame<R: AsyncRead + Unpin>(reader: &mut R) -> Result<Vec<u8>, String> {
    let mut len_buf = [0u8; 4];
    reader
        .read_exact(&mut len_buf)
        .await
        .map_err(|e| format!("读取连接数据失败：{e}"))?;
    let len = u32::from_be_bytes(len_buf) as usize;
    if len == 0 || len > MAX_FRAME_BYTES {
        return Err("收到的数据长度异常。".to_string());
    }
    let mut buf = vec![0u8; len];
    reader
        .read_exact(&mut buf)
        .await
        .map_err(|e| format!("读取连接数据失败：{e}"))?;
    Ok(buf)
}

async fn write_frame<W: AsyncWrite + Unpin>(writer: &mut W, payload: &[u8]) -> Result<(), String> {
    if payload.is_empty() || payload.len() > MAX_FRAME_BYTES {
        return Err("待发送的数据长度异常。".to_string());
    }
    writer
        .write_all(&(payload.len() as u32).to_be_bytes())
        .await
        .map_err(|e| format!("写入连接数据失败：{e}"))?;
    writer
        .write_all(payload)
        .await
        .map_err(|e| format!("写入连接数据失败：{e}"))?;
    writer
        .flush()
        .await
        .map_err(|e| format!("写入连接数据失败：{e}"))?;
    Ok(())
}

async fn write_json_value<W: AsyncWrite + Unpin, T: Serialize>(
    writer: &mut W,
    value: &T,
) -> Result<(), String> {
    let bytes = serde_json::to_vec(value).map_err(|e| format!("序列化数据失败：{e}"))?;
    write_frame(writer, &bytes).await
}

async fn send_plain_error<W: AsyncWrite + Unpin>(
    writer: &mut W,
    code: &str,
    message: &str,
) -> Result<(), String> {
    let value = serde_json::json!({
        "type": "error",
        "code": code,
        "message": message,
    });
    write_json_value(writer, &value).await
}

fn encode_encrypted_frame(
    cipher: &Cipher,
    seq: &mut u64,
    plaintext: &[u8],
) -> Result<Vec<u8>, String> {
    let sealed = cipher.seal(seq, plaintext)?;
    let envelope = EncEnvelope {
        d: hex::encode(sealed),
    };
    serde_json::to_vec(&envelope).map_err(|e| format!("序列化加密数据失败：{e}"))
}

async fn write_encrypted_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    cipher: &Cipher,
    seq: &mut u64,
    plaintext: &[u8],
) -> Result<(), String> {
    let frame = encode_encrypted_frame(cipher, seq, plaintext)?;
    write_frame(writer, &frame).await
}

async fn write_encrypted_json<W: AsyncWrite + Unpin, T: Serialize>(
    writer: &mut W,
    cipher: &Cipher,
    seq: &mut u64,
    value: &T,
) -> Result<(), String> {
    let plain = serde_json::to_vec(value).map_err(|e| format!("序列化数据失败：{e}"))?;
    write_encrypted_frame(writer, cipher, seq, &plain).await
}

fn decrypt_frame_bytes(
    cipher: &Cipher,
    seq: &mut u64,
    frame: &[u8],
) -> Result<Vec<u8>, String> {
    let envelope: EncEnvelope =
        serde_json::from_slice(frame).map_err(|_| "同步数据格式不正确。".to_string())?;
    let sealed = hex::decode(&envelope.d).map_err(|_| "同步数据编码不正确。".to_string())?;
    cipher.open(seq, &sealed)
}

#[derive(Clone, Default)]
pub struct LanSyncState {
    host: Arc<Mutex<Option<HostSession>>>,
    client: Arc<Mutex<Option<ClientSession>>>,
    client_cancel: Arc<Mutex<Option<Arc<AtomicBool>>>>,
}

struct HostSession {
    listener_task: JoinHandle<()>,
    discovery_task: JoinHandle<()>,
    sync_code: String,
    expires_at: u64,
    inner: Arc<Mutex<HostInner>>,
}

struct HostInner {
    status: String,
    pending: Option<PendingClient>,
    decision: Option<bool>,
    events: VecDeque<HostEvent>,
    outgoing: Option<mpsc::UnboundedSender<String>>,
    failed_attempts: u32,
    expired: bool,
    error: Option<String>,
    client_name: Option<String>,
}

impl Default for HostInner {
    fn default() -> Self {
        Self {
            status: "waiting".to_string(),
            pending: None,
            decision: None,
            events: VecDeque::new(),
            outgoing: None,
            failed_attempts: 0,
            expired: false,
            error: None,
            client_name: None,
        }
    }
}

#[derive(Clone)]
struct HostCtx {
    device_id: String,
    device_code: String,
    device_name: String,
    sync_code: String,
    expires_at: u64,
    port: u16,
    inner: Arc<Mutex<HostInner>>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PendingClient {
    device_id: String,
    device_name: String,
    remote_addr: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct HostEvent {
    kind: String,
    data: Option<String>,
    message: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostPollResult {
    status: String,
    pending_client: Option<PendingClient>,
    client_name: Option<String>,
    events: Vec<HostEvent>,
    sync_code: String,
    expires_at: u64,
    error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStartInput {
    device_id: String,
    device_code: String,
    device_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStartResult {
    port: u16,
    addresses: Vec<String>,
    sync_code: String,
    expires_at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredDevice {
    device_id: String,
    device_code: String,
    device_name: String,
    address: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientConnectInput {
    address: String,
    device_code: String,
    sync_code: String,
    client_id: String,
    client_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientConnectResult {
    server_device_id: String,
    server_name: String,
    remote_addr: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientPollResult {
    events: Vec<HostEvent>,
    connected: bool,
}

struct ClientShared {
    events: VecDeque<HostEvent>,
    connected: bool,
}

struct ClientSession {
    shared: Arc<Mutex<ClientShared>>,
    outgoing: mpsc::UnboundedSender<String>,
    writer_task: JoinHandle<()>,
    reader_task: JoinHandle<()>,
}

fn lock_host_inner(
    inner: &Arc<Mutex<HostInner>>,
) -> Result<std::sync::MutexGuard<'_, HostInner>, String> {
    inner
        .lock()
        .map_err(|_| "局域网同步状态异常，请重新开启同步。".to_string())
}

fn reset_pending_host(inner: &Arc<Mutex<HostInner>>, message: Option<&str>) {
    if let Ok(mut g) = inner.lock() {
        g.outgoing = None;
        g.pending = None;
        g.decision = None;
        g.failed_attempts = 0;
        if g.status != "expired" && !g.expired {
            g.status = "waiting".to_string();
        }
        if let Some(msg) = message {
            g.events.push_back(HostEvent {
                kind: "notice".to_string(),
                data: None,
                message: Some(msg.to_string()),
            });
        }
        g.client_name = None;
    }
}

fn mark_host_expired(inner: &Arc<Mutex<HostInner>>) {
    if let Ok(mut g) = inner.lock() {
        g.expired = true;
        if g.status != "connected" && g.status != "pending" {
            g.status = "expired".to_string();
        }
    }
}

fn detect_local_ipv4_fallback() -> Option<String> {
    for target in ["8.8.8.8:80", "192.168.1.1:80", "10.255.255.255:1"] {
        let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") else {
            continue;
        };
        if sock.connect(target).is_ok() {
            if let Ok(addr) = sock.local_addr() {
                if let std::net::IpAddr::V4(ip) = addr.ip() {
                    if !ip.is_loopback() && !ip.is_unspecified() {
                        return Some(ip.to_string());
                    }
                }
            }
        }
    }
    None
}

/// 枚举本机可用的局域网 IPv4 地址，优先常见家庭/办公 Wi-Fi 网段，过滤或降权虚拟网卡。
fn detect_local_ipv4s() -> Vec<String> {
    let mut found: Vec<(u8, String)> = Vec::new();
    let mut seen = HashSet::new();
    if let Ok(list) = local_ip_address::list_afinet_netifas() {
        for (name, ip) in list {
            let std::net::IpAddr::V4(v4) = ip else {
                continue;
            };
            if v4.is_loopback() || v4.is_unspecified() || v4.is_link_local() {
                continue;
            }
            let text = v4.to_string();
            if !seen.insert(text.clone()) {
                continue;
            }
            let lname = name.to_ascii_lowercase();
            let virtual_hint = [
                "vmware", "virtual", "vbox", "hyper-v", "vethernet", "wsl", "docker", "tailscale",
                "zerotier", "clash", "mihomo", "utun", "tun", "tap", "wg", "loopback",
            ]
            .iter()
            .any(|k| lname.contains(k));
            let physical_hint = [
                "wlan", "wi-fi", "wifi", "无线", "以太网", "ethernet", "en0", "en1", "eth", "ap",
            ]
            .iter()
            .any(|k| lname.contains(k));
            let o = v4.octets();
            let private_rank = if o[0] == 192 && o[1] == 168 {
                0
            } else if o[0] == 10 {
                1
            } else if o[0] == 172 && (16..=31).contains(&o[1]) {
                2
            } else if o[0] == 198 && (o[1] == 18 || o[1] == 19) {
                8
            } else if o[0] == 100 && (64..=127).contains(&o[1]) {
                7
            } else {
                4
            };
            let score = private_rank + if virtual_hint { 10 } else { 0 } + if physical_hint { 0 } else { 1 };
            found.push((score, text));
        }
    }
    if found.is_empty() {
        if let Some(ip) = detect_local_ipv4_fallback() {
            found.push((0, ip));
        }
    }
    found.sort_by_key(|item| item.0);
    // 优先只展示真实局域网网卡地址；Tailscale / 虚拟网卡地址（如 100.64/10）
    // 对端手机通常无法访问，列出来反而容易让用户复制到错误的地址。
    let primary: Vec<String> = found
        .iter()
        .filter(|(score, _)| *score < 7)
        .map(|(_, text)| text.clone())
        .collect();
    if !primary.is_empty() {
        return primary;
    }
    found.into_iter().map(|item| item.1).collect()
}

fn push_subnet_broadcast(out: &mut Vec<String>, seen: &mut HashSet<String>, ip: u32, mask: u32) {
    let octets = ip.to_be_bytes();
    if ip == 0 || octets[0] == 127 || mask == 0 || mask == u32::MAX {
        return;
    }
    let broadcast = Ipv4Addr::from(ip | !mask).to_string();
    if seen.insert(broadcast.clone()) {
        out.push(broadcast);
    }
}

/// 枚举本机各 IPv4 网卡对应的子网定向广播地址（例如 192.168.100.255）。
/// Windows 与部分 Android 设备不会转发/接收 255.255.255.255 受限广播，
/// 必须同时向各网卡的子网广播地址发包，自动发现才能稳定工作。
#[cfg(windows)]
fn subnet_broadcasts() -> Vec<String> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetIpAddrTable, MIB_IPADDRTABLE, MIB_IPADDR_DISCONNECTED,
    };

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    unsafe {
        let mut size = 0u32;
        GetIpAddrTable(std::ptr::null_mut(), &mut size, 0);
        if size == 0 {
            return out;
        }
        let mut buf: Vec<u32> = vec![0; (size as usize).div_ceil(4)];
        let table_ptr = buf.as_mut_ptr() as *mut MIB_IPADDRTABLE;
        if GetIpAddrTable(table_ptr, &mut size, 0) != 0 {
            return out;
        }
        let table = &*table_ptr;
        let rows = std::slice::from_raw_parts(table.table.as_ptr(), table.dwNumEntries as usize);
        for row in rows {
            if (row.wType as u32) & MIB_IPADDR_DISCONNECTED != 0 {
                continue;
            }
            let ip = u32::from_be(row.dwAddr);
            let mask = u32::from_be(row.dwMask);
            push_subnet_broadcast(&mut out, &mut seen, ip, mask);
        }
    }
    out
}

#[cfg(unix)]
fn subnet_broadcasts() -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    unsafe {
        let mut ifap: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut ifap) != 0 {
            return out;
        }
        let mut cur = ifap;
        while !cur.is_null() {
            let ifa = &*cur;
            if !ifa.ifa_addr.is_null()
                && !ifa.ifa_netmask.is_null()
                && (*ifa.ifa_addr).sa_family == libc::AF_INET as libc::sa_family_t
            {
                let addr = &*(ifa.ifa_addr as *const libc::sockaddr_in);
                let mask_addr = &*(ifa.ifa_netmask as *const libc::sockaddr_in);
                let ip = u32::from_be(addr.sin_addr.s_addr);
                let mask = u32::from_be(mask_addr.sin_addr.s_addr);
                push_subnet_broadcast(&mut out, &mut seen, ip, mask);
            }
            cur = ifa.ifa_next;
        }
        libc::freeifaddrs(ifap);
    }
    out
}

fn discovery_targets() -> Vec<String> {
    let mut targets = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |text: String| {
        if seen.insert(text.clone()) {
            targets.push(text);
        }
    };
    push("255.255.255.255".to_string());
    push("127.0.0.1".to_string());
    let subnet = subnet_broadcasts();
    let has_subnet = !subnet.is_empty();
    for item in subnet {
        push(item);
    }
    if !has_subnet {
        // 极少数平台无法枚举网卡掩码时退回常见 /24 估计，聊胜于无。
        for ip in detect_local_ipv4s() {
            if let Ok(v4) = ip.parse::<Ipv4Addr>() {
                let o = v4.octets();
                push(format!("{}.{}.{}.255", o[0], o[1], o[2]));
            }
        }
    }
    targets
}

async fn send_discovery_probe(socket: &UdpSocket, probe: &str, targets: &[String]) {
    for target in targets {
        let _ = socket
            .send_to(probe.as_bytes(), (target.as_str(), DISCOVERY_PORT))
            .await;
    }
}

fn stop_host_internal(state: &LanSyncState) {
    if let Ok(mut guard) = state.host.lock() {
        if let Some(session) = guard.take() {
            if let Ok(mut inner) = session.inner.lock() {
                inner.outgoing = None;
                inner.pending = None;
                inner.decision = None;
            }
            session.listener_task.abort();
            session.discovery_task.abort();
        }
    }
}

fn stop_client_internal(state: &LanSyncState) {
    if let Ok(mut guard) = state.client.lock() {
        if let Some(session) = guard.take() {
            session.writer_task.abort();
            session.reader_task.abort();
        }
    }
}

async fn run_host_listener(listener: TcpListener, ctx: HostCtx) {
    loop {
        let now = now_ms();
        if now >= ctx.expires_at {
            mark_host_expired(&ctx.inner);
            break;
        }
        let wait_ms = (ctx.expires_at - now).min(1000);
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_millis(wait_ms)) => {
                continue;
            }
            accepted = listener.accept() => {
                match accepted {
                    Ok((stream, addr)) => {
                        let _ = stream.set_nodelay(true);
                        handle_host_connection(stream, addr, ctx.clone()).await;
                    }
                    Err(_) => {
                        tokio::time::sleep(Duration::from_millis(150)).await;
                    }
                }
            }
        }
    }
    mark_host_expired(&ctx.inner);
}

async fn run_host_discovery(ctx: HostCtx) {
    let Ok(socket) = UdpSocket::bind(("0.0.0.0", DISCOVERY_PORT)).await else {
        // 端口被占用 / 系统策略限制时只影响自动发现，仍可手动输入地址。
        return;
    };
    let mut buf = [0u8; 2048];
    loop {
        let now = now_ms();
        if now >= ctx.expires_at {
            break;
        }
        let wait_ms = (ctx.expires_at - now).min(1000);
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_millis(wait_ms)) => {
                continue;
            }
            res = socket.recv_from(&mut buf) => {
                let Ok((len, src)) = res else {
                    continue;
                };
                let Ok(value) = serde_json::from_slice::<serde_json::Value>(&buf[..len]) else {
                    continue;
                };
                if value.get("type").and_then(|v| v.as_str()) != Some("qicheng_discover") {
                    continue;
                }
                let busy = ctx
                    .inner
                    .lock()
                    .map(|g| g.status != "waiting")
                    .unwrap_or(true);
                if busy || now_ms() >= ctx.expires_at {
                    continue;
                }
                let reply = serde_json::json!({
                    "type": "qicheng_device",
                    "protocol": PROTOCOL_VERSION,
                    "deviceId": ctx.device_id,
                    "deviceCode": ctx.device_code,
                    "deviceName": ctx.device_name,
                    "port": ctx.port,
                    "expiresAt": ctx.expires_at,
                });
                if let Ok(text) = serde_json::to_string(&reply) {
                    let _ = socket.send_to(text.as_bytes(), src).await;
                }
            }
        }
    }
}

async fn handle_host_connection(mut stream: TcpStream, addr: SocketAddr, ctx: HostCtx) {
    // 1. 读取明文 hello。
    let hello_frame = match tokio::time::timeout(Duration::from_secs(10), read_frame(&mut stream)).await
    {
        Ok(Ok(frame)) => frame,
        _ => return,
    };
    let hello: serde_json::Value = match serde_json::from_slice(&hello_frame) {
        Ok(v) => v,
        Err(_) => {
            let _ = send_plain_error(&mut stream, "bad_request", "请求格式不正确。").await;
            return;
        }
    };
    if hello.get("type").and_then(|v| v.as_str()) != Some("hello") {
        let _ = send_plain_error(&mut stream, "bad_request", "请求类型不正确。").await;
        return;
    }
    if hello.get("protocol").and_then(|v| v.as_u64()).unwrap_or(0) != PROTOCOL_VERSION as u64 {
        let _ = send_plain_error(&mut stream, "version", "对方应用版本与主机不一致，请升级到同一版本后再同步。").await;
        return;
    }
    let client_device_code = compact_code(
        hello
            .get("deviceCode")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
    );
    if client_device_code != ctx.device_code {
        let _ = send_plain_error(
            &mut stream,
            "device_code_mismatch",
            "设备码不匹配，请核对主机页面上显示的设备码。",
        )
        .await;
        return;
    }
    if now_ms() >= ctx.expires_at {
        let _ = send_plain_error(
            &mut stream,
            "expired",
            "同步码已过期，请在主机上刷新同步码后重试。",
        )
        .await;
        mark_host_expired(&ctx.inner);
        return;
    }

    let reject_reason = {
        let g = match lock_host_inner(&ctx.inner) {
            Ok(g) => g,
            Err(_) => return,
        };
        if g.expired || g.failed_attempts >= MAX_FAILED_ATTEMPTS {
            Some(("expired", "同步码已失效，请在主机上刷新同步码后重试。"))
        } else if g.status == "pending" || g.status == "connected" || g.outgoing.is_some() {
            Some(("busy", "主机正在与另一台设备同步，请稍后再试。"))
        } else {
            None
        }
    };
    if let Some((code, message)) = reject_reason {
        let _ = send_plain_error(&mut stream, code, message).await;
        return;
    }

    let client_device_id = hello
        .get("clientDeviceId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .chars()
        .take(80)
        .collect::<String>();
    let client_name = clean_name(
        hello.get("clientName").and_then(|v| v.as_str()).unwrap_or(""),
        "附近设备",
    );
    let client_nonce = match hello
        .get("clientNonce")
        .and_then(|v| v.as_str())
        .and_then(|s| hex::decode(s).ok())
    {
        Some(v) if v.len() == 16 => v,
        _ => {
            let _ = send_plain_error(&mut stream, "bad_request", "握手参数不正确。").await;
            return;
        }
    };
    let client_pub = match hello
        .get("clientPub")
        .and_then(|v| v.as_str())
        .and_then(|s| hex::decode(s).ok())
    {
        Some(v) if v.len() == 32 => v,
        _ => {
            let _ = send_plain_error(&mut stream, "bad_request", "握手参数不正确。").await;
            return;
        }
    };

    let (server_private, server_pub) = match generate_keypair() {
        Ok(v) => v,
        Err(e) => {
            let _ = send_plain_error(&mut stream, "internal", &e).await;
            return;
        }
    };
    let server_nonce = match random_bytes(16) {
        Ok(v) => v,
        Err(e) => {
            let _ = send_plain_error(&mut stream, "internal", &e).await;
            return;
        }
    };
    let session_id = match random_bytes(12) {
        Ok(v) => hex::encode(v),
        Err(e) => {
            let _ = send_plain_error(&mut stream, "internal", &e).await;
            return;
        }
    };

    let challenge = serde_json::json!({
        "type": "challenge",
        "protocol": PROTOCOL_VERSION,
        "serverDeviceId": ctx.device_id,
        "serverName": ctx.device_name,
        "serverNonce": hex::encode(&server_nonce),
        "serverPub": hex::encode(&server_pub),
        "sessionId": session_id,
    });
    if write_json_value(&mut stream, &challenge).await.is_err() {
        return;
    }

    let shared = match compute_shared(server_private, &client_pub) {
        Ok(v) => v,
        Err(e) => {
            let _ = send_plain_error(&mut stream, "handshake", &e).await;
            return;
        }
    };
    let keys = match derive_session_keys(&shared, &client_nonce, &server_nonce, &ctx.sync_code) {
        Ok(v) => v,
        Err(e) => {
            let _ = send_plain_error(&mut stream, "handshake", &e).await;
            return;
        }
    };
    let c2s = match Cipher::new(keys.c2s) {
        Ok(v) => v,
        Err(e) => {
            let _ = send_plain_error(&mut stream, "handshake", &e).await;
            return;
        }
    };
    let s2c = match Cipher::new(keys.s2c) {
        Ok(v) => v,
        Err(e) => {
            let _ = send_plain_error(&mut stream, "handshake", &e).await;
            return;
        }
    };
    let mut c2s_seq = 0u64;
    let mut s2c_seq = 0u64;

    // 2. 读取并解密 auth 帧；解密成功说明客户端知道同步码。
    let auth_frame = match tokio::time::timeout(Duration::from_secs(15), read_frame(&mut stream)).await
    {
        Ok(Ok(frame)) => frame,
        _ => {
            reset_pending_host(&ctx.inner, Some("连接方已断开。"));
            return;
        }
    };
    let auth_ok = match decrypt_frame_bytes(&c2s, &mut c2s_seq, &auth_frame) {
        Ok(plain) => serde_json::from_slice::<serde_json::Value>(&plain)
            .ok()
            .and_then(|v| v.get("type").and_then(|t| t.as_str()).map(|s| s == "auth"))
            .unwrap_or(false),
        Err(_) => false,
    };
    if !auth_ok {
        let locked = match lock_host_inner(&ctx.inner) {
            Ok(mut g) => {
                g.failed_attempts = g.failed_attempts.saturating_add(1);
                if g.failed_attempts >= MAX_FAILED_ATTEMPTS {
                    g.expired = true;
                    g.status = "expired".to_string();
                    true
                } else {
                    false
                }
            }
            Err(_) => false,
        };
        let msg = if locked {
            "同步码错误次数过多，本次同步码已失效，请在主机刷新同步码。"
        } else {
            "同步码不正确或已失效，请核对主机上的同步码。"
        };
        let _ = send_plain_error(&mut stream, "bad_sync_code", msg).await;
        return;
    }

    // 3. 挂起等待主机端确认。
    {
        let mut g = match lock_host_inner(&ctx.inner) {
            Ok(g) => g,
            Err(_) => return,
        };
        g.status = "pending".to_string();
        g.pending = Some(PendingClient {
            device_id: client_device_id,
            device_name: client_name.clone(),
            remote_addr: addr.to_string(),
        });
        g.decision = None;
        g.error = None;
        g.client_name = Some(client_name.clone());
    }
    if write_encrypted_json(
        &mut stream,
        &s2c,
        &mut s2c_seq,
        &serde_json::json!({"type": "waiting_approval"}),
    )
    .await
    .is_err()
    {
        reset_pending_host(&ctx.inner, Some("连接方已断开。"));
        return;
    }

    let approval_start = std::time::Instant::now();
    loop {
        if approval_start.elapsed() > Duration::from_millis(APPROVAL_TIMEOUT_MS) {
            let _ = write_encrypted_json(
                &mut stream,
                &s2c,
                &mut s2c_seq,
                &serde_json::json!({"type": "denied"}),
            )
            .await;
            reset_pending_host(&ctx.inner, Some("主机确认超时，等待对方重新发起同步。"));
            return;
        }

        let read_result =
            tokio::time::timeout(Duration::from_millis(600), read_frame(&mut stream)).await;
        let decision = match read_result {
            Ok(Ok(frame)) => {
                let plain = match decrypt_frame_bytes(&c2s, &mut c2s_seq, &frame) {
                    Ok(p) => p,
                    Err(_) => {
                        reset_pending_host(&ctx.inner, Some("连接校验失败，请重新发起同步。"));
                        return;
                    }
                };
                let msg: serde_json::Value = match serde_json::from_slice(&plain) {
                    Ok(v) => v,
                    Err(_) => {
                        reset_pending_host(&ctx.inner, Some("收到异常数据，已断开连接。"));
                        return;
                    }
                };
                if msg.get("type").and_then(|v| v.as_str()) != Some("poll") {
                    continue;
                }
                match lock_host_inner(&ctx.inner) {
                    Ok(mut g) => g.decision.take(),
                    Err(_) => None,
                }
            }
            Ok(Err(_)) => {
                reset_pending_host(&ctx.inner, Some("连接方已取消或断开。"));
                return;
            }
            Err(_) => match lock_host_inner(&ctx.inner) {
                Ok(mut g) => g.decision.take(),
                Err(_) => None,
            },
        };

        match decision {
            Some(true) => {
                if write_encrypted_json(
                    &mut stream,
                    &s2c,
                    &mut s2c_seq,
                    &serde_json::json!({"type": "approved"}),
                )
                .await
                .is_err()
                {
                    reset_pending_host(&ctx.inner, Some("连接方已断开。"));
                    return;
                }
                break;
            }
            Some(false) => {
                let _ = write_encrypted_json(
                    &mut stream,
                    &s2c,
                    &mut s2c_seq,
                    &serde_json::json!({"type": "denied"}),
                )
                .await;
                reset_pending_host(&ctx.inner, Some("已拒绝对方的同步请求。"));
                return;
            }
            None => {
                if write_encrypted_json(
                    &mut stream,
                    &s2c,
                    &mut s2c_seq,
                    &serde_json::json!({"type": "waiting"}),
                )
                .await
                .is_err()
                {
                    reset_pending_host(&ctx.inner, Some("连接方已断开。"));
                    return;
                }
            }
        }
    }

    // 4. 主机已确认，进入加密数据帧阶段。
    {
        let mut g = match lock_host_inner(&ctx.inner) {
            Ok(g) => g,
            Err(_) => return,
        };
        g.status = "connected".to_string();
        g.pending = None;
        g.decision = None;
    }

    let (mut read_half, mut write_half) = stream.into_split();
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
    {
        let mut g = match lock_host_inner(&ctx.inner) {
            Ok(g) => g,
            Err(_) => return,
        };
        g.outgoing = Some(out_tx);
    }
    let writer_task = tokio::spawn(async move {
        let mut seq = s2c_seq;
        while let Some(message) = out_rx.recv().await {
            match encode_encrypted_frame(&s2c, &mut seq, message.as_bytes()) {
                Ok(frame) => {
                    if write_frame(&mut write_half, &frame).await.is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });

    loop {
        match read_frame(&mut read_half).await {
            Ok(frame) => match decrypt_frame_bytes(&c2s, &mut c2s_seq, &frame) {
                Ok(plain) => {
                    if let Ok(text) = String::from_utf8(plain) {
                        if let Ok(mut g) = lock_host_inner(&ctx.inner) {
                            g.events.push_back(HostEvent {
                                kind: "message".to_string(),
                                data: Some(text),
                                message: None,
                            });
                            // 防止前端长时间未轮询导致内存无限增长。
                            while g.events.len() > 128 {
                                g.events.pop_front();
                            }
                        }
                    }
                }
                Err(_) => break,
            },
            Err(_) => break,
        }
    }

    writer_task.abort();
    if let Ok(mut g) = lock_host_inner(&ctx.inner) {
        g.outgoing = None;
        g.pending = None;
        g.decision = None;
        g.client_name = None;
        if now_ms() >= ctx.expires_at {
            g.expired = true;
            g.status = "expired".to_string();
        } else if g.status == "connected" {
            g.status = "waiting".to_string();
        }
        g.events.push_back(HostEvent {
            kind: "disconnected".to_string(),
            data: None,
            message: Some(format!("「{}」已断开连接。", client_name)),
        });
        while g.events.len() > 128 {
            g.events.pop_front();
        }
    }
}

async fn connect_and_wait(
    input: &ClientConnectInput,
    cancel: Arc<AtomicBool>,
) -> Result<(ClientSession, ClientConnectResult), String> {
    let address = input
        .address
        .trim()
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .trim_end_matches('/')
        .to_string();
    if address.is_empty() || !address.contains(':') {
        return Err("请填写主机地址和端口，例如 192.168.1.8:47821。".to_string());
    }
    let device_code = compact_code(&input.device_code);
    let sync_code = compact_code(&input.sync_code);
    if device_code.len() < 4 {
        return Err("请填写主机页面上显示的设备码。".to_string());
    }
    if sync_code.len() < 6 {
        return Err("请填写主机页面上显示的同步码。".to_string());
    }

    let mut stream = match tokio::time::timeout(
        Duration::from_secs(6),
        TcpStream::connect(&address),
    )
    .await
    {
        Ok(Ok(stream)) => stream,
        Ok(Err(e)) => return Err(format!("无法连接到主机（{address}）：{e}。请确认两台设备在同一局域网，且主机已开启同步。")),
        Err(_) => return Err(format!("连接主机超时（{address}）。请检查 Wi-Fi 与主机地址。")),
    };
    let _ = stream.set_nodelay(true);

    let (client_private, client_pub) = generate_keypair()?;
    let client_nonce = random_bytes(16)?;
    let hello = serde_json::json!({
        "type": "hello",
        "protocol": PROTOCOL_VERSION,
        "deviceCode": device_code,
        "clientDeviceId": input.client_id.trim(),
        "clientName": clean_name(&input.client_name, "同步设备"),
        "clientNonce": hex::encode(&client_nonce),
        "clientPub": hex::encode(&client_pub),
    });
    write_json_value(&mut stream, &hello).await?;

    let reply_frame = match tokio::time::timeout(Duration::from_secs(10), read_frame(&mut stream)).await
    {
        Ok(Ok(frame)) => frame,
        Ok(Err(e)) => return Err(format!("主机响应异常：{e}")),
        Err(_) => return Err("等待主机响应超时。请确认地址、端口与主机设备码是否正确。".to_string()),
    };
    let reply: serde_json::Value = serde_json::from_slice(&reply_frame)
        .map_err(|_| "主机响应格式不正确。".to_string())?;
    let reply_type = reply.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if reply_type == "error" {
        return Err(reply
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("主机拒绝了连接请求。")
            .to_string());
    }
    if reply_type != "challenge" {
        return Err("主机响应类型不正确，请确认对方也是起承。".to_string());
    }
    let server_device_id = reply
        .get("serverDeviceId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let server_name = clean_name(
        reply.get("serverName").and_then(|v| v.as_str()).unwrap_or(""),
        "主机设备",
    );
    let server_nonce = reply
        .get("serverNonce")
        .and_then(|v| v.as_str())
        .and_then(|s| hex::decode(s).ok())
        .filter(|v| v.len() == 16)
        .ok_or_else(|| "主机握手参数不完整。".to_string())?;
    let server_pub = reply
        .get("serverPub")
        .and_then(|v| v.as_str())
        .and_then(|s| hex::decode(s).ok())
        .filter(|v| v.len() == 32)
        .ok_or_else(|| "主机握手参数不完整。".to_string())?;

    let shared = compute_shared(client_private, &server_pub)?;
    let keys = derive_session_keys(&shared, &client_nonce, &server_nonce, &sync_code)?;
    let c2s = Cipher::new(keys.c2s)?;
    let s2c = Cipher::new(keys.s2c)?;
    let mut send_seq = 0u64;
    let mut recv_seq = 0u64;

    write_encrypted_json(
        &mut stream,
        &c2s,
        &mut send_seq,
        &serde_json::json!({"type": "auth"}),
    )
    .await?;

    // 服务器验证同步码通过后返回加密的 waiting_approval；
    // 校验失败则返回明文 error，便于客户端明确提示同步码错误。
    let first_reply = match tokio::time::timeout(Duration::from_secs(10), read_frame(&mut stream)).await
    {
        Ok(Ok(frame)) => frame,
        Ok(Err(e)) => return Err(format!("主机响应异常：{e}")),
        Err(_) => return Err("等待主机验证同步码超时。".to_string()),
    };
    let first_value: serde_json::Value = serde_json::from_slice(&first_reply)
        .map_err(|_| "主机响应格式不正确。".to_string())?;
    if first_value.get("type").and_then(|v| v.as_str()) == Some("error") {
        return Err(first_value
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("同步码不正确或已失效。")
            .to_string());
    }
    let plain = decrypt_frame_bytes(&s2c, &mut recv_seq, &first_reply)?;
    let first_msg: serde_json::Value = serde_json::from_slice(&plain)
        .map_err(|_| "主机返回数据格式不正确。".to_string())?;
    if first_msg.get("type").and_then(|v| v.as_str()) != Some("waiting_approval") {
        return Err("主机未进入确认流程，请重试。".to_string());
    }

    // 等待主机端点击「允许同步」。
    let wait_start = std::time::Instant::now();
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消连接。".to_string());
        }
        if wait_start.elapsed() > Duration::from_millis(APPROVAL_TIMEOUT_MS + 5_000) {
            return Err("等待主机确认超时，请在主机上确认后重试。".to_string());
        }
        write_encrypted_json(
            &mut stream,
            &c2s,
            &mut send_seq,
            &serde_json::json!({"type": "poll"}),
        )
        .await?;
        let frame = match tokio::time::timeout(Duration::from_secs(8), read_frame(&mut stream)).await
        {
            Ok(Ok(frame)) => frame,
            Ok(Err(e)) => return Err(format!("等待主机确认时连接断开：{e}")),
            Err(_) => continue,
        };
        let value: serde_json::Value = serde_json::from_slice(&frame)
            .map_err(|_| "主机响应格式不正确。".to_string())?;
        if value.get("type").and_then(|v| v.as_str()) == Some("error") {
            return Err(value
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("主机拒绝了同步请求。")
                .to_string());
        }
        let plain = decrypt_frame_bytes(&s2c, &mut recv_seq, &frame)?;
        let msg: serde_json::Value = serde_json::from_slice(&plain)
            .map_err(|_| "主机返回数据格式不正确。".to_string())?;
        match msg.get("type").and_then(|v| v.as_str()).unwrap_or("") {
            "approved" => break,
            "denied" => return Err("主机拒绝了本次同步请求。".to_string()),
            "waiting" | "waiting_approval" => {
                tokio::time::sleep(Duration::from_millis(380)).await;
            }
            other => {
                return Err(format!("主机返回了无法识别的状态：{other}"));
            }
        }
    }

    let (mut read_half, mut write_half) = stream.into_split();
    let shared_events = Arc::new(Mutex::new(ClientShared {
        events: VecDeque::new(),
        connected: true,
    }));
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();

    let writer_task = tokio::spawn(async move {
        let mut seq = send_seq;
        while let Some(message) = out_rx.recv().await {
            match encode_encrypted_frame(&c2s, &mut seq, message.as_bytes()) {
                Ok(frame) => {
                    if write_frame(&mut write_half, &frame).await.is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });

    let shared_for_reader = shared_events.clone();
    let reader_task = tokio::spawn(async move {
        let mut seq = recv_seq;
        loop {
            match read_frame(&mut read_half).await {
                Ok(frame) => match decrypt_frame_bytes(&s2c, &mut seq, &frame) {
                    Ok(plain) => {
                        if let Ok(text) = String::from_utf8(plain) {
                            if let Ok(mut g) = shared_for_reader.lock() {
                                g.events.push_back(HostEvent {
                                    kind: "message".to_string(),
                                    data: Some(text),
                                    message: None,
                                });
                                while g.events.len() > 128 {
                                    g.events.pop_front();
                                }
                            }
                        }
                    }
                    Err(e) => {
                        if let Ok(mut g) = shared_for_reader.lock() {
                            g.events.push_back(HostEvent {
                                kind: "error".to_string(),
                                data: None,
                                message: Some(e),
                            });
                        }
                        break;
                    }
                },
                Err(_) => break,
            }
        }
        if let Ok(mut g) = shared_for_reader.lock() {
            g.connected = false;
            g.events.push_back(HostEvent {
                kind: "disconnected".to_string(),
                data: None,
                message: Some("与主机的连接已断开。".to_string()),
            });
        }
    });

    let result = ClientConnectResult {
        server_device_id,
        server_name,
        remote_addr: address.clone(),
    };
    let session = ClientSession {
        shared: shared_events,
        outgoing: out_tx,
        writer_task,
        reader_task,
    };
    Ok((session, result))
}

#[tauri::command]
pub async fn lan_sync_host_start(
    state: tauri::State<'_, LanSyncState>,
    input: HostStartInput,
) -> Result<HostStartResult, String> {
    let device_id = input.device_id.trim().to_string();
    let device_code = compact_code(&input.device_code);
    let device_name = clean_name(&input.device_name, "起承设备");
    if device_id.is_empty() {
        return Err("设备身份信息不完整，请重新打开同步页面。".to_string());
    }
    if device_code.len() < 4 {
        return Err("本机设备码无效，请重新打开同步页面。".to_string());
    }

    stop_host_internal(&state);

    let listener = TcpListener::bind(("0.0.0.0", 0))
        .await
        .map_err(|e| format!("开启局域网同步服务失败：{e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("获取同步服务端口失败：{e}"))?
        .port();
    let sync_code = generate_code(8)?;
    let expires_at = now_ms() + SYNC_CODE_TTL_MS;
    let inner = Arc::new(Mutex::new(HostInner::default()));
    let ctx = HostCtx {
        device_id,
        device_code,
        device_name,
        sync_code: sync_code.clone(),
        expires_at,
        port,
        inner: inner.clone(),
    };
    let listener_task = tokio::spawn(run_host_listener(listener, ctx.clone()));
    let discovery_task = tokio::spawn(run_host_discovery(ctx));

    let mut guard = state
        .host
        .lock()
        .map_err(|_| "局域网同步状态异常。".to_string())?;
    if guard.is_some() {
        // 极端并发下的兜底：确保不会把旧会话留在状态里。
        listener_task.abort();
        discovery_task.abort();
        return Err("同步服务正在切换，请稍后重试。".to_string());
    }
    *guard = Some(HostSession {
        listener_task,
        discovery_task,
        sync_code: sync_code.clone(),
        expires_at,
        inner,
    });
    let addresses = detect_local_ipv4s()
        .into_iter()
        .map(|ip| format!("{ip}:{port}"))
        .collect();
    Ok(HostStartResult {
        port,
        addresses,
        sync_code,
        expires_at,
    })
}

#[tauri::command]
pub fn lan_sync_host_stop(state: tauri::State<'_, LanSyncState>) -> Result<(), String> {
    stop_host_internal(&state);
    Ok(())
}

#[tauri::command]
pub fn lan_sync_host_poll(state: tauri::State<'_, LanSyncState>) -> Result<HostPollResult, String> {
    let guard = state
        .host
        .lock()
        .map_err(|_| "局域网同步状态异常。".to_string())?;
    let Some(session) = guard.as_ref() else {
        return Ok(HostPollResult {
            status: "stopped".to_string(),
            pending_client: None,
            client_name: None,
            events: Vec::new(),
            sync_code: String::new(),
            expires_at: 0,
            error: None,
        });
    };

    let mut inner = lock_host_inner(&session.inner)?;
    if !inner.expired
        && now_ms() >= session.expires_at
        && inner.status != "connected"
        && inner.status != "pending"
    {
        inner.expired = true;
        inner.status = "expired".to_string();
    }
    let events: Vec<HostEvent> = inner.events.drain(..).collect();
    let pending_client = inner.pending.clone();
    let client_name = inner.client_name.clone();
    let status = inner.status.clone();
    let error = inner.error.clone();
    Ok(HostPollResult {
        status,
        pending_client,
        client_name,
        events,
        sync_code: session.sync_code.clone(),
        expires_at: session.expires_at,
        error,
    })
}

#[tauri::command]
pub fn lan_sync_host_approve(
    state: tauri::State<'_, LanSyncState>,
    approve: bool,
) -> Result<(), String> {
    let guard = state
        .host
        .lock()
        .map_err(|_| "局域网同步状态异常。".to_string())?;
    let Some(session) = guard.as_ref() else {
        return Err("当前没有开启同步。".to_string());
    };
    let mut inner = lock_host_inner(&session.inner)?;
    if inner.status != "pending" {
        return Err("当前没有等待确认的设备。".to_string());
    }
    inner.decision = Some(approve);
    Ok(())
}

#[tauri::command]
pub fn lan_sync_host_send(
    state: tauri::State<'_, LanSyncState>,
    message: String,
) -> Result<(), String> {
    let guard = state
        .host
        .lock()
        .map_err(|_| "局域网同步状态异常。".to_string())?;
    let Some(session) = guard.as_ref() else {
        return Err("同步服务已关闭。".to_string());
    };
    let tx = {
        let inner = lock_host_inner(&session.inner)?;
        inner
            .outgoing
            .clone()
            .ok_or_else(|| "对方尚未连接或连接已断开。".to_string())?
    };
    tx.send(message)
        .map_err(|_| "发送失败：连接已断开。".to_string())
}

#[tauri::command]
pub async fn lan_sync_discover() -> Result<Vec<DiscoveredDevice>, String> {
    let socket = UdpSocket::bind(("0.0.0.0", 0))
        .await
        .map_err(|e| format!("无法发起局域网发现：{e}"))?;
    socket
        .set_broadcast(true)
        .map_err(|e| format!("无法开启局域网广播：{e}"))?;

    let probe = serde_json::json!({
        "type": "qicheng_discover",
        "protocol": PROTOCOL_VERSION,
    })
    .to_string();
    let targets = discovery_targets();
    send_discovery_probe(&socket, &probe, &targets).await;

    let deadline = tokio::time::Instant::now() + Duration::from_millis(1900);
    // 部分手机 Wi-Fi 省电策略会丢弃空闲后的首个广播包，过半程补发一次。
    let mut resend_at = Some(tokio::time::Instant::now() + Duration::from_millis(520));
    let mut results = Vec::new();
    let mut seen = HashSet::new();
    let mut buf = [0u8; 4096];
    loop {
        let now = tokio::time::Instant::now();
        if now >= deadline {
            break;
        }
        let wake = resend_at.unwrap_or(deadline).min(deadline);
        let mut need_resend = false;
        let mut received: Option<(usize, SocketAddr)> = None;
        tokio::select! {
            _ = tokio::time::sleep_until(wake) => {
                if resend_at.take().is_some() {
                    need_resend = true;
                }
            }
            res = socket.recv_from(&mut buf) => {
                if let Ok((len, src)) = res {
                    received = Some((len, src));
                }
            }
        }
        if need_resend && tokio::time::Instant::now() < deadline {
            send_discovery_probe(&socket, &probe, &targets).await;
        }
        let Some((len, src)) = received else {
            continue;
        };
        let Ok(value) = serde_json::from_slice::<serde_json::Value>(&buf[..len]) else {
            continue;
        };
        if value.get("type").and_then(|v| v.as_str()) != Some("qicheng_device") {
            continue;
        }
        let device_code =
            compact_code(value.get("deviceCode").and_then(|v| v.as_str()).unwrap_or(""));
        let port = value.get("port").and_then(|v| v.as_u64()).unwrap_or(0) as u16;
        if device_code.is_empty() || port == 0 {
            continue;
        }
        let key = format!("{device_code}:{}:{port}", src.ip());
        if !seen.insert(key) {
            continue;
        }
        results.push(DiscoveredDevice {
            device_id: value
                .get("deviceId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            device_code,
            device_name: clean_name(
                value.get("deviceName").and_then(|v| v.as_str()).unwrap_or(""),
                "起承设备",
            ),
            address: format!("{}:{port}", src.ip()),
        });
    }
    Ok(results)
}

#[tauri::command]
pub async fn lan_sync_client_connect(
    state: tauri::State<'_, LanSyncState>,
    input: ClientConnectInput,
) -> Result<ClientConnectResult, String> {
    stop_client_internal(&state);
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut c = state
            .client_cancel
            .lock()
            .map_err(|_| "局域网同步状态异常。".to_string())?;
        *c = Some(cancel.clone());
    }

    let outcome = connect_and_wait(&input, cancel.clone()).await;

    {
        let mut c = state
            .client_cancel
            .lock()
            .map_err(|_| "局域网同步状态异常。".to_string())?;
        *c = None;
    }

    let (session, result) = outcome?;
    if cancel.load(Ordering::Relaxed) {
        session.writer_task.abort();
        session.reader_task.abort();
        return Err("已取消连接。".to_string());
    }
    let mut guard = state
        .client
        .lock()
        .map_err(|_| "局域网同步状态异常。".to_string())?;
    *guard = Some(session);
    Ok(result)
}

#[tauri::command]
pub fn lan_sync_client_poll(state: tauri::State<'_, LanSyncState>) -> Result<ClientPollResult, String> {
    let guard = state
        .client
        .lock()
        .map_err(|_| "局域网同步状态异常。".to_string())?;
    let Some(session) = guard.as_ref() else {
        return Ok(ClientPollResult {
            events: Vec::new(),
            connected: false,
        });
    };
    let (events, connected) = {
        let mut shared = session
            .shared
            .lock()
            .map_err(|_| "局域网同步状态异常。".to_string())?;
        let events: Vec<HostEvent> = shared.events.drain(..).collect();
        (events, shared.connected && !session.outgoing.is_closed())
    };
    Ok(ClientPollResult { events, connected })
}

#[tauri::command]
pub fn lan_sync_client_send(
    state: tauri::State<'_, LanSyncState>,
    message: String,
) -> Result<(), String> {
    let guard = state
        .client
        .lock()
        .map_err(|_| "局域网同步状态异常。".to_string())?;
    let Some(session) = guard.as_ref() else {
        return Err("尚未连接主机。".to_string());
    };
    session
        .outgoing
        .send(message)
        .map_err(|_| "发送失败：与主机的连接已断开，请重新连接。".to_string())
}

#[tauri::command]
pub fn lan_sync_client_close(state: tauri::State<'_, LanSyncState>) -> Result<(), String> {
    if let Ok(mut c) = state.client_cancel.lock() {
        if let Some(flag) = c.take() {
            flag.store(true, Ordering::Relaxed);
        }
    }
    stop_client_internal(&state);
    Ok(())
}