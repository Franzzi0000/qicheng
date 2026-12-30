import { useCallback, useEffect, useRef, useState } from "react";
import { useAndroidBack } from "./backNav";
import {
  buildMergedSyncPackage,
  buildSyncPreview,
  applyMergedSyncPackage,
  exportLocalSyncPackage,
  formatDeviceCodeDisplay,
  isSyncPackage,
  loadLanSyncIdentity,
  normalizeDeviceCodeInput,
  normalizeSyncCodeInput,
  saveLanSyncDeviceName,
  type ApplySyncResult,
  type ChapterConflict,
  type ConflictChoice,
  type LanSyncIdentity,
  type SyncPackage,
  type SyncPreview,
  type SyncSummary,
  type WorkChangeKind,
  type WorkPreviewItem,
} from "./lanSyncEngine";
import {
  lanSyncApi,
  type DiscoveredDevice,
  type HostPollResult,
  type HostStartResult,
  type LanSyncEvent,
} from "./lanSyncApi";

type Tab = "host" | "client";

type Phase =
  | "idle"
  | "starting"
  | "waiting"
  | "pending"
  | "connected"
  | "negotiating"
  | "applying"
  | "done"
  | "error"
  | "discovering"
  | "connecting"
  | "waiting_package"
  | "preview"
  | "sending"
  | "waiting_host";

const CHANGE_LABEL: Record<WorkChangeKind, string> = {
  same: "无变化",
  "new-from-remote": "对方新增",
  download: "将更新本机",
  upload: "本机较新",
  update: "双方均有更新",
  conflict: "章节有冲突",
  "delete-local": "对方已删除",
  "delete-remote": "本机已删除",
  restore: "恢复作品",
};

function changeTone(change: WorkChangeKind): string {
  if (change === "conflict") return "warn";
  if (change === "delete-local" || change === "delete-remote" || change === "restore") return "danger";
  if (change === "same") return "muted";
  if (change === "upload") return "info";
  return "ok";
}

function formatSyncCode(code: string): string {
  const raw = normalizeSyncCodeInput(code);
  return raw.length === 8 ? `${raw.slice(0, 4)} ${raw.slice(4)}` : raw;
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function formatDateTime(ts: number): string {
  if (!ts) return "未知时间";
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function errorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err && typeof err === "object" && "message" in err) return String((err as { message?: unknown }).message ?? "");
  return String(err);
}

/** 通过函数判断阶段，避免 TS 在条件渲染分支里过度收窄 phase 类型。 */
function phaseIs(phase: Phase, ...names: Phase[]): boolean {
  return names.includes(phase);
}

function ConflictCard({
  conflict,
  choice,
  onChange,
}: {
  conflict: ChapterConflict;
  choice: ConflictChoice;
  onChange: (choice: ConflictChoice) => void;
}) {
  const title = conflict.local?.title || conflict.remote?.title || "未命名章节";
  const canBoth = !conflict.localDeleted && !conflict.remoteDeleted && !!conflict.local && !!conflict.remote;
  const options: { value: ConflictChoice; label: string; desc: string; disabled?: boolean }[] = [
    {
      value: "local",
      label: "保留本机版本",
      desc: conflict.localDeleted
        ? "本机已删除这一章，采用删除结果"
        : `${conflict.local?.wordCount ?? 0} 字 · ${formatDateTime(conflict.localUpdatedAt)}`,
    },
    {
      value: "remote",
      label: `保留「对方的版本」`,
      desc: conflict.remoteDeleted
        ? "对方已删除这一章，采用删除结果"
        : `${conflict.remote?.wordCount ?? 0} 字 · ${formatDateTime(conflict.remoteUpdatedAt)}`,
    },
    {
      value: "both",
      label: "两份都保留",
      desc: canBoth ? "本机版本留在原章节，对方版本另存为冲突副本" : "仅双方章节都存在时可保留两份",
      disabled: !canBoth,
    },
  ];
  return (
    <div className="lansync-conflict">
      <div className="lansync-conflict-head">
        <span className="lansync-conflict-work">《{conflict.workTitle}》</span>
        <strong>{title}</strong>
        <span className={`lansync-tag ${conflict.kind === "edit-edit" ? "warn" : "danger"}`}>
          {conflict.kind === "edit-edit" ? "双方都改过" : "修改与删除冲突"}
        </span>
      </div>
      <div className="lansync-conflict-versions">
        <div className="lansync-conflict-version">
          <div className="lansync-conflict-version-head">
            <span>本机版本</span>
            <span>{conflict.localDeleted ? "已删除" : conflict.local ? `${conflict.local.wordCount} 字` : "不存在"}</span>
          </div>
          <p>{conflict.localDeleted ? "本机这一章已在回收站或已被删除。" : conflict.localExcerpt || "（空章节）"}</p>
        </div>
        <div className="lansync-conflict-version">
          <div className="lansync-conflict-version-head">
            <span>对方版本</span>
            <span>{conflict.remoteDeleted ? "已删除" : conflict.remote ? `${conflict.remote.wordCount} 字` : "不存在"}</span>
          </div>
          <p>{conflict.remoteDeleted ? "对方这一章已删除。" : conflict.remoteExcerpt || "（空章节）"}</p>
        </div>
      </div>
      <div className="lansync-choice-row" role="radiogroup" aria-label={`${title} 冲突处理`}>
        {options.map((opt) => (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={choice === opt.value}
            disabled={opt.disabled}
            className={`lansync-choice${choice === opt.value ? " on" : ""}`}
            onClick={() => onChange(opt.value)}
          >
            <span className="lansync-choice-label">{opt.label}</span>
            <span className="lansync-choice-desc">{opt.desc}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function WorkRow({
  item,
  selected,
  onToggle,
}: {
  item: WorkPreviewItem;
  selected: boolean;
  onToggle: () => void;
}) {
  const details: string[] = [];
  if (item.newChapters) details.push(`新增 ${item.newChapters} 章`);
  if (item.updatedChapters) details.push(`更新 ${item.updatedChapters} 章`);
  if (item.deletedChapters) details.push(`删除 ${item.deletedChapters} 章`);
  if (item.conflictChapters) details.push(`${item.conflictChapters} 章有冲突`);
  if (item.otherChanges) details.push(`其他资料 ${item.otherChanges} 处变化`);
  return (
    <label className={`lansync-work${selected ? " on" : ""}`}>
      <input type="checkbox" checked={selected} onChange={onToggle} />
      <span className="lansync-work-main">
        <span className="lansync-work-title">
          <strong>{item.title}</strong>
          <span className={`lansync-tag ${changeTone(item.change)}`}>{CHANGE_LABEL[item.change]}</span>
        </span>
        <span className="lansync-work-desc">
          {details.length ? details.join(" · ") : "元数据有更新"}
          {item.notes.map((n) => (
            <span key={n} className="lansync-work-note">
              {n}
            </span>
          ))}
        </span>
      </span>
    </label>
  );
}

export function LanSyncEntry({ onOpen }: { onOpen: () => void }) {
  return (
    <section>
      <h2 className="settings-section-title">局域网同步</h2>
      <div className="settings-card">
        <button type="button" className="style-entry" onClick={onOpen}>
          <span className="style-entry-text">
            <span className="setting-name">同一 Wi-Fi 下多设备同步</span>
            <span className="setting-desc">
              两台设备连接同一局域网，用设备码和一次性同步码配对，经主机确认后按作品双向合并，冲突章节可选保留哪一份。
            </span>
            <span className="style-entry-meta">无需账号与互联网 · 端到端加密传输 · 同步前自动备份</span>
          </span>
          <span className="style-entry-arrow" aria-hidden="true">
            进入 ›
          </span>
        </button>
      </div>
    </section>
  );
}

declare global {
  interface Window {
    AndroidLanSync?: { requestLocalNetworkPermission?: () => void };
  }
}

export default function LanSyncPage({ onBack, embedded = false }: { onBack: () => void; embedded?: boolean }) {
  const [tab, setTab] = useState<Tab>("host");
  const [identity, setIdentity] = useState<LanSyncIdentity | null>(null);
  const identityRef = useRef<LanSyncIdentity | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [nameSaving, setNameSaving] = useState(false);

  const [phase, setPhaseState] = useState<Phase>("idle");
  const phaseRef = useRef<Phase>("idle");
  const setPhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Host state
  const [hostSession, setHostSession] = useState<HostStartResult | null>(null);
  const [hostInfo, setHostInfo] = useState<HostPollResult | null>(null);
  const [hostResult, setHostResult] = useState<{ result: ApplySyncResult; summary: SyncSummary | null; peerName: string } | null>(null);
  const hostClientNameRef = useRef("");
  const hostPendingNameRef = useRef("");
  const hostQueueRef = useRef<LanSyncEvent[]>([]);
  const hostQueueBusyRef = useRef(false);
  const hostPollBusyRef = useRef(false);
  const hostApprovingRef = useRef(false);

  // Client state
  const [discovered, setDiscovered] = useState<DiscoveredDevice[]>([]);
  const [discoverTried, setDiscoverTried] = useState(false);
  const [address, setAddress] = useState("");
  const [deviceCode, setDeviceCode] = useState("");
  const [syncCode, setSyncCode] = useState("");
  const [serverName, setServerName] = useState("");
  const serverNameRef = useRef("");
  const clientQueueRef = useRef<LanSyncEvent[]>([]);
  const clientQueueBusyRef = useRef(false);
  const clientPollBusyRef = useRef(false);
  const clientActiveRef = useRef(false);
  const connectCancelledRef = useRef(false);
  const remotePackageRef = useRef<SyncPackage | null>(null);
  const pendingMergedRef = useRef<{ mergedPackage: SyncPackage; selectedWorkIds: string[]; summary: SyncSummary } | null>(null);
  const hostSummaryRef = useRef<SyncSummary | null>(null);
  const [preview, setPreview] = useState<SyncPreview | null>(null);
  const [selectedWorkIds, setSelectedWorkIds] = useState<Set<string>>(() => new Set());
  const selectedWorkIdsRef = useRef<Set<string>>(new Set());
  const [conflictChoices, setConflictChoices] = useState<Record<string, ConflictChoice>>({});
  const conflictChoicesRef = useRef<Record<string, ConflictChoice>>({});
  const [clientResult, setClientResult] = useState<{
    hostSummary: SyncSummary | null;
    applyResult: ApplySyncResult;
    peerName: string;
    selectedWorkIds: string[];
  } | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    // Android 16+ 首次进入同步页时申请局域网访问权限（旧系统与桌面端为空操作）。
    try {
      window.AndroidLanSync?.requestLocalNetworkPermission?.();
    } catch {
      /* 忽略旧 WebView 桥接差异 */
    }
    return () => {
      mountedRef.current = false;
      void lanSyncApi.hostStop().catch(() => {});
      void lanSyncApi.clientClose().catch(() => {});
    };
  }, []);

  useEffect(() => {
    void loadLanSyncIdentity()
      .then((who) => {
        if (!mountedRef.current) return;
        setIdentity(who);
        identityRef.current = who;
        setNameDraft(who.deviceName);
      })
      .catch((err) => setError(`读取设备身份失败：${errorText(err)}`));
  }, []);

  useAndroidBack(() => {
    if (embedded) return false;
    onBack();
    return true;
  });

  // 倒计时刷新
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    if (!hostSession) return;
    const t = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [hostSession]);

  /* ---------------- Host ---------------- */

  const handleHostEvent = useCallback(
    async (ev: LanSyncEvent) => {
      if (!mountedRef.current) return;
      if (ev.kind === "error") {
        setError(ev.message || "传输出现错误");
        return;
      }
      if (ev.kind === "disconnected") {
        if (phaseRef.current !== "done") {
          setError(ev.message || "对方已断开连接");
          if (phaseIs(phaseRef.current, "connected", "negotiating")) setPhase("waiting");
        }
        return;
      }
      if (ev.kind === "notice") {
        if (ev.message) setNotice(ev.message);
        return;
      }
      if (ev.kind !== "message" || !ev.data) return;
      let msg: { type?: string; package?: unknown; mergedPackage?: unknown; selectedWorkIds?: unknown; summary?: unknown; message?: string };
      try {
        msg = JSON.parse(ev.data) as typeof msg;
      } catch {
        setError("收到的同步消息格式不正确。");
        return;
      }
      const who = identityRef.current;
      if (!who) return;

      if (msg.type === "sync_request") {
        if (phaseRef.current === "applying" || phaseRef.current === "done") return;
        setPhase("negotiating");
        setError("");
        setNotice("对方已发起同步，正在准备本机数据…");
        try {
          const pkg = await exportLocalSyncPackage(who);
          await lanSyncApi.hostSend(JSON.stringify({ type: "host_package", protocol: 1, package: pkg }));
          setNotice("已发送本机数据，等待对方选择作品与冲突处理方式…");
        } catch (err) {
          const message = `准备本机数据失败：${errorText(err)}`;
          setError(message);
          void lanSyncApi.hostSend(JSON.stringify({ type: "sync_error", message })).catch(() => {});
          setPhase("error");
        }
        return;
      }

      if (msg.type === "apply_proposal") {
        setPhase("applying");
        setError("");
        setNotice("收到合并方案，正在应用到本机…");
        try {
          if (!isSyncPackage(msg.mergedPackage)) throw new Error("合并方案格式不正确");
          const selected = Array.isArray(msg.selectedWorkIds)
            ? msg.selectedWorkIds.filter((x): x is string => typeof x === "string")
            : [];
          const peerName =
            hostClientNameRef.current || hostPendingNameRef.current || msg.mergedPackage.deviceName || "另一台设备";
          const result = await applyMergedSyncPackage({
            mergedPackage: msg.mergedPackage,
            selectedWorkIds: selected,
            peerName,
          });
          const summary = (msg.summary ?? null) as SyncSummary | null;
          setHostResult({ result, summary, peerName });
          try {
            await lanSyncApi.hostSend(JSON.stringify({ type: "sync_complete", protocol: 1, summary: msg.summary ?? null, result }));
            setNotice("同步完成，已把结果发回对方。");
          } catch {
            setNotice("本机已应用合并结果，但对方连接已断开，未能发回回执；请让对方重新连接后再同步一次以补齐数据。");
          }
          setPhase("done");
        } catch (err) {
          const message = `应用同步数据失败：${errorText(err)}`;
          setError(message);
          void lanSyncApi.hostSend(JSON.stringify({ type: "sync_error", message })).catch(() => {});
          setPhase("error");
        }
        return;
      }

      if (msg.type === "sync_cancel") {
        setNotice("对方取消了本次同步。");
        setError(msg.message || "对方取消了本次同步。");
        setPhase("connected");
        return;
      }
      if (msg.type === "sync_error") {
        setError(msg.message || "对方同步失败。");
        setPhase("connected");
      }
    },
    [setPhase],
  );

  const pumpHostQueue = useCallback(async () => {
    if (hostQueueBusyRef.current) return;
    hostQueueBusyRef.current = true;
    try {
      while (hostQueueRef.current.length) {
        const ev = hostQueueRef.current.shift()!;
        await handleHostEvent(ev);
      }
    } finally {
      hostQueueBusyRef.current = false;
    }
  }, [handleHostEvent]);

  const onHostPoll = useCallback(
    (res: HostPollResult) => {
      if (!mountedRef.current) return;
      setHostInfo(res);
      if (res.syncCode) {
        setHostSession((cur) =>
          cur && (cur.syncCode !== res.syncCode || cur.expiresAt !== res.expiresAt)
            ? { ...cur, syncCode: res.syncCode, expiresAt: res.expiresAt }
            : cur,
        );
      }
      if (res.pendingClient) {
        hostPendingNameRef.current = res.pendingClient.deviceName || "";
      }
      if (res.clientName) hostClientNameRef.current = res.clientName;
      if (res.error) setError(res.error);

      if (phaseRef.current === "starting" || phaseRef.current === "applying" || phaseRef.current === "done") {
        // 这些阶段由命令结果驱动，不被轮询状态覆盖
      } else if (res.status === "pending") {
        if (phaseRef.current !== "pending" && phaseRef.current !== "connected") setPhase("pending");
      } else if (res.status === "connected") {
        if (phaseRef.current === "waiting" || phaseRef.current === "pending") setPhase("connected");
      } else if (res.status === "waiting") {
        if (phaseIs(phaseRef.current, "pending", "connected", "negotiating")) setPhase("waiting");
      } else if (res.status === "expired") {
        if (phaseRef.current !== "pending") setError("同步码已过期，请重新生成同步码。");
      } else if (res.status === "stopped") {
        if (!phaseIs(phaseRef.current, "done", "idle")) setError("同步服务已停止。");
      }
      if (res.events && res.events.length) {
        hostQueueRef.current.push(...res.events);
        void pumpHostQueue();
      }
    },
    [pumpHostQueue, setPhase],
  );

  useEffect(() => {
    if (tab !== "host" || !hostSession) return;
    let stopped = false;
    const tick = async () => {
      if (stopped || hostPollBusyRef.current) return;
      hostPollBusyRef.current = true;
      try {
        const res = await lanSyncApi.hostPoll();
        if (!stopped) onHostPoll(res);
      } catch (err) {
        if (!stopped && mountedRef.current) setError(errorText(err));
      } finally {
        hostPollBusyRef.current = false;
      }
    };
    const timer = window.setInterval(() => void tick(), 650);
    void tick();
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [tab, hostSession, onHostPoll]);

  async function saveName() {
    const who = identityRef.current;
    if (!who || nameSaving) return;
    setNameSaving(true);
    try {
      const next = await saveLanSyncDeviceName(who, nameDraft);
      identityRef.current = next;
      setIdentity(next);
      setNameDraft(next.deviceName);
      setNotice("设备名称已保存");
    } catch (err) {
      setError(`保存设备名称失败：${errorText(err)}`);
    } finally {
      setNameSaving(false);
    }
  }

  async function startHost() {
    const who = identityRef.current;
    if (!who || phaseRef.current === "starting") return;
    setPhase("starting");
    setError("");
    setNotice("");
    setHostResult(null);
    hostQueueRef.current = [];
    hostClientNameRef.current = "";
    hostPendingNameRef.current = "";
    try {
      const res = await lanSyncApi.hostStart({
        deviceId: who.deviceId,
        deviceCode: who.deviceCode,
        deviceName: who.deviceName,
      });
      if (!mountedRef.current) return;
      setHostSession(res);
      setHostInfo(null);
      setPhase("waiting");
      setNotice("同步服务已开启，等待另一台设备连接。");
    } catch (err) {
      setError(errorText(err));
      setHostSession(null);
      setPhase("error");
    }
  }

  async function stopHost(resetToIdle: boolean) {
    setHostSession(null);
    setHostInfo(null);
    setHostResult(null);
    setNotice("");
    setError("");
    hostQueueRef.current = [];
    if (resetToIdle) setPhase("idle");
    try {
      await lanSyncApi.hostStop();
    } catch {
      /* 忽略 */
    }
  }

  async function hostApprove(approve: boolean) {
    if (hostApprovingRef.current) return;
    hostApprovingRef.current = true;
    try {
      setError("");
      if (approve) hostClientNameRef.current = hostPendingNameRef.current;
      await lanSyncApi.hostApprove(approve);
      if (!approve) {
        setNotice("已拒绝本次连接请求。");
        setPhase("waiting");
      } else {
        setNotice("已允许连接，等待对方建立加密通道…");
        setPhase("connected");
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      hostApprovingRef.current = false;
    }
  }

  /* ---------------- Client ---------------- */

  const handleClientMessage = useCallback(
    async (ev: LanSyncEvent) => {
      if (!mountedRef.current) return;
      if (ev.kind === "disconnected") {
        if (phaseRef.current !== "done" && phaseRef.current !== "idle") {
          const message = ev.message || "与主机的连接已断开。";
          setError(message);
          setPhase("error");
        }
        return;
      }
      if (ev.kind === "error") {
        setError(ev.message || "传输出现错误。");
        if (phaseRef.current !== "done") setPhase("error");
        return;
      }
      if (ev.kind !== "message" || !ev.data) return;
      let msg: {
        type?: string;
        package?: unknown;
        summary?: unknown;
        message?: string;
      };
      try {
        msg = JSON.parse(ev.data) as typeof msg;
      } catch {
        setError("主机返回的数据格式不正确。");
        return;
      }
      if (msg.type === "host_package") {
        if (!isSyncPackage(msg.package)) {
          setError("主机返回的数据包格式不正确，可能版本不一致。");
          setPhase("error");
          return;
        }
        remotePackageRef.current = msg.package;
        setServerName(msg.package.deviceName || "另一台设备");
        setPhase("waiting_package");
        setNotice("已收到主机数据，正在分析差异与冲突…");
        try {
          const p = await buildSyncPreview(msg.package);
          if (!mountedRef.current) return;
          setPreview(p);
          const defaults = new Set<string>();
          for (const w of p.works) if (w.defaultSelected) defaults.add(w.workId);
          selectedWorkIdsRef.current = defaults;
          setSelectedWorkIds(defaults);
          const choices: Record<string, ConflictChoice> = {};
          for (const c of p.conflicts) choices[c.chapterId] = c.defaultChoice;
          conflictChoicesRef.current = choices;
          setConflictChoices(choices);
          setPhase("preview");
          setNotice("");
        } catch (err) {
          setError(`分析差异失败：${errorText(err)}`);
          setPhase("error");
        }
        return;
      }
      if (msg.type === "sync_complete") {
        if (phaseRef.current === "waiting_host") {
          const pending = pendingMergedRef.current;
          if (!pending) return;
          setPhase("applying");
          setNotice("主机已应用合并结果，正在更新本机…");
          try {
            const hostSummary = (msg.summary ?? null) as SyncSummary | null;
            hostSummaryRef.current = hostSummary;
            const applyResult = await applyMergedSyncPackage({
              mergedPackage: pending.mergedPackage,
              selectedWorkIds: pending.selectedWorkIds,
              peerName: serverNameRef.current || "另一台设备",
            });
            if (!mountedRef.current) return;
            setClientResult({
              hostSummary,
              applyResult,
              peerName: serverNameRef.current || "另一台设备",
              selectedWorkIds: pending.selectedWorkIds,
            });
            setNotice("同步完成。");
            setPhase("done");
            void lanSyncApi.clientClose().catch(() => {});
          } catch (err) {
            setError(`更新本机失败：${errorText(err)}。主机已应用合并结果，请重新连接并再次同步以补齐本机数据。`);
            setPhase("error");
          }
        }
        return;
      }
      if (msg.type === "sync_error") {
        setError(msg.message || "主机应用同步数据失败。");
        setPhase("error");
      }
    },
    [setPhase],
  );

  const pumpClientQueue = useCallback(async () => {
    if (clientQueueBusyRef.current) return;
    clientQueueBusyRef.current = true;
    try {
      while (clientQueueRef.current.length) {
        const ev = clientQueueRef.current.shift()!;
        await handleClientMessage(ev);
      }
    } finally {
      clientQueueBusyRef.current = false;
    }
  }, [clientQueueRef, handleClientMessage]);

  useEffect(() => {
    if (tab !== "client" || !clientActiveRef.current) return;
    if (phase === "idle" || phase === "done" || phase === "error" || phase === "connecting") return;
    let stopped = false;
    const tick = async () => {
      if (stopped || clientPollBusyRef.current) return;
      clientPollBusyRef.current = true;
      try {
        const res = await lanSyncApi.clientPoll();
        if (stopped || !mountedRef.current) return;
        if (res.events.length) {
          clientQueueRef.current.push(...res.events);
          void pumpClientQueue();
        }
        if (!res.connected && phaseRef.current !== "done" && phaseRef.current !== "idle" && phaseRef.current !== "error") {
          if (phaseRef.current === "preview") return;
          setError("与主机的连接已断开。");
          setPhase("error");
        }
      } catch (err) {
        if (!stopped && mountedRef.current) {
          setError(errorText(err));
          setPhase("error");
        }
      } finally {
        clientPollBusyRef.current = false;
      }
    };
    const timer = window.setInterval(() => void tick(), 500);
    void tick();
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, phase, pumpClientQueue, setPhase]);

  useEffect(() => {
    serverNameRef.current = serverName;
  }, [serverName]);

  function switchTab(next: Tab) {
    if (next === tab) return;
    if (phaseRef.current === "starting" || phaseRef.current === "connecting") return;
    if (next === "client" && hostSession) {
      void stopHost(true);
    }
    if (next === "host" && clientActiveRef.current) {
      void resetClient();
    }
    setError("");
    setNotice("");
    setTab(next);
  }

  async function handleDiscover() {
    if (phaseRef.current === "discovering") return;
    setPhase("discovering");
    setError("");
    setNotice("");
    try {
      const list = await lanSyncApi.discover();
      if (!mountedRef.current) return;
      setDiscovered(list);
      setDiscoverTried(true);
      setPhase("idle");
      if (!list.length) setNotice("没有搜索到附近设备，请确认主机已开启同步并连接同一 Wi-Fi，或手动输入地址。");
    } catch (err) {
      setDiscovered([]);
      setDiscoverTried(true);
      setPhase("idle");
      setError(`搜索失败：${errorText(err)}`);
    }
  }

  function pickDiscovered(dev: DiscoveredDevice) {
    setAddress(dev.address);
    setDeviceCode(formatDeviceCodeDisplay(dev.deviceCode));
    setNotice(`已选择「${dev.deviceName}」，请填写主机屏幕上的一次性同步码。`);
  }

  async function handleConnect() {
    const who = identityRef.current;
    if (!who) return;
    if (phaseRef.current === "connecting") return;
    const addr = address.trim();
    const devCode = normalizeDeviceCodeInput(deviceCode);
    const code = normalizeSyncCodeInput(syncCode);
    if (!addr) {
      setError("请填写主机地址（IP:端口）或先搜索附近设备。");
      return;
    }
    if (!/^[^:]+:\d+$/.test(addr.replace(/^https?:\/\//, "").replace(/\/$/, ""))) {
      setError("主机地址格式应类似 192.168.1.5:47832。");
      return;
    }
    if (devCode.replace(/^QC/, "").length !== 8) {
      setError("请填写主机设备码（QC-XXXX-XXXX，共 8 位字母数字）。");
      return;
    }
    if (code.length !== 8) {
      setError("请填写主机屏幕上的 8 位一次性同步码。");
      return;
    }
    setError("");
    setNotice("");
    setClientResult(null);
    remotePackageRef.current = null;
    pendingMergedRef.current = null;
    setPreview(null);
    setPhase("connecting");
    connectCancelledRef.current = false;
    try {
      const res = await lanSyncApi.clientConnect({
        address: addr,
        deviceCode: devCode,
        syncCode: code,
        clientId: who.deviceId,
        clientName: who.deviceName,
      });
      if (connectCancelledRef.current) {
        void lanSyncApi.clientClose().catch(() => {});
        return;
      }
      if (!mountedRef.current) return;
      clientActiveRef.current = true;
      setServerName(res.serverName || "主机");
      serverNameRef.current = res.serverName || "主机";
      setPhase("waiting_package");
      setNotice("已在主机上确认连接，正在请求同步数据…");
      await lanSyncApi.clientSend(JSON.stringify({ type: "sync_request", protocol: 1 }));
    } catch (err) {
      if (connectCancelledRef.current) {
        setPhase("idle");
        return;
      }
      setError(errorText(err));
      setPhase("error");
      void lanSyncApi.clientClose().catch(() => {});
    }
  }

  async function cancelConnect() {
    connectCancelledRef.current = true;
    setNotice("已取消连接。");
    setError("");
    setPhase("idle");
    try {
      await lanSyncApi.clientClose();
    } catch {
      /* ignore */
    }
  }

  async function resetClient() {
    clientActiveRef.current = false;
    remotePackageRef.current = null;
    pendingMergedRef.current = null;
    hostSummaryRef.current = null;
    setPreview(null);
    setClientResult(null);
    setServerName("");
    setNotice("");
    setError("");
    setDeviceCode("");
    setSyncCode("");
    setPhase("idle");
    try {
      await lanSyncApi.clientClose();
    } catch {
      /* ignore */
    }
  }

  function toggleWork(workId: string) {
    setSelectedWorkIds((cur) => {
      const next = new Set(cur);
      if (next.has(workId)) next.delete(workId);
      else next.add(workId);
      selectedWorkIdsRef.current = next;
      return next;
    });
  }

  function selectAllWorks() {
    if (!preview) return;
    const next = new Set(preview.works.map((w) => w.workId));
    selectedWorkIdsRef.current = next;
    setSelectedWorkIds(next);
  }

  function clearAllWorks() {
    const next = new Set<string>();
    selectedWorkIdsRef.current = next;
    setSelectedWorkIds(next);
  }

  function changeConflictChoice(chapterId: string, choice: ConflictChoice) {
    setConflictChoices((cur) => {
      const next = { ...cur, [chapterId]: choice };
      conflictChoicesRef.current = next;
      return next;
    });
  }

  async function startSync() {
    if (phaseRef.current === "sending" || phaseRef.current === "waiting_host") return;
    const remote = remotePackageRef.current;
    if (!remote) return;
    setError("");
    setPhase("sending");
    try {
      const selected = [...selectedWorkIdsRef.current];
      const { mergedPackage, summary } = await buildMergedSyncPackage({
        remote,
        selectedWorkIds: selected,
        conflictChoices: conflictChoicesRef.current,
      });
      pendingMergedRef.current = { mergedPackage, selectedWorkIds: selected, summary };
      await lanSyncApi.clientSend(
        JSON.stringify({ type: "apply_proposal", protocol: 1, mergedPackage, selectedWorkIds: selected, summary }),
      );
      setPhase("waiting_host");
      setNotice("已把合并方案发给主机，等待主机应用后确认…");
    } catch (err) {
      setError(`准备同步失败：${errorText(err)}`);
      setPhase("preview");
    }
  }

  const hostAddresses = hostSession?.addresses?.length ? hostSession.addresses : [];
  const countdown = hostSession ? formatClock((hostSession.expiresAt || 0) - nowTick) : "";
  const expired = !!hostSession && hostSession.expiresAt > 0 && hostSession.expiresAt <= nowTick && phase !== "done";
  const pendingClient = hostInfo?.pendingClient;

  const conflictCount = preview?.conflicts.length ?? 0;
  const selectedCount = selectedWorkIds.size;
  const globalPreview = preview?.globalInspirations;
  const hasGlobalChanges = !!globalPreview && (globalPreview.newFromRemote > 0 || globalPreview.update > 0 || globalPreview.upload > 0 || globalPreview.deletedLocal > 0);

  const identityCard = (
    <section className="lansync-card lansync-identity">
      <div className="lansync-card-head">
        <h2>本机设备信息</h2>
        <span className="lansync-badge">仅局域网</span>
      </div>
      {identity ? (
        <>
          <div className="lansync-identity-row">
            <span className="lansync-identity-label">设备码</span>
            <code className="lansync-code">{formatDeviceCodeDisplay(identity.deviceCode)}</code>
            <button
              type="button"
              className="lansync-copy"
              onClick={() => {
                void navigator.clipboard?.writeText(formatDeviceCodeDisplay(identity.deviceCode)).then(() => setNotice("已复制设备码"));
              }}
            >
              复制
            </button>
          </div>
          <div className="lansync-identity-row">
            <span className="lansync-identity-label">设备名称</span>
            <input
              className="lansync-input lansync-name-input"
              value={nameDraft}
              maxLength={24}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder="给这台设备起个名字"
            />
            <button type="button" className="lansync-copy" disabled={nameSaving || nameDraft.trim() === identity.deviceName} onClick={() => void saveName()}>
              {nameSaving ? "保存中…" : "保存"}
            </button>
          </div>
          <p className="lansync-hint">
            设备码是这台设备的公开标识；每次开启同步会生成一个一次性同步码，只在 2 分钟内有效，对方必须同时输入设备码和同步码才能发起连接。
          </p>
        </>
      ) : (
        <p className="lansync-hint">正在读取设备信息…</p>
      )}
    </section>
  );

  return (
    <div className={embedded ? "lansync-page settings-embedded" : "screen lansync-page"}>
      <header className="style-page-head lansync-top">
        {embedded ? (
          <span className="ws-top-spacer" aria-hidden="true" />
        ) : (
          <button type="button" className="ws-back" onClick={onBack}>
            ← 设置
          </button>
        )}
        <h1>局域网同步</h1>
        <span className="ws-top-spacer" />
      </header>

      <div className="lansync-tabs" role="tablist" aria-label="同步角色">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "host"}
          className={`lansync-tab${tab === "host" ? " on" : ""}`}
          onClick={() => switchTab("host")}
        >
          接收同步（主机）
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "client"}
          className={`lansync-tab${tab === "client" ? " on" : ""}`}
          onClick={() => switchTab("client")}
        >
          连接主机（另一台设备）
        </button>
      </div>

      {notice ? (
        <p className="lansync-notice" role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="lansync-error" role="alert">
          {error}
        </p>
      ) : null}

      {tab === "host" ? (
        <div className="lansync-body">
          {identityCard}

          {!hostSession ? (
            <section className="lansync-card">
              <div className="lansync-card-head">
                <h2>作为主机接收同步</h2>
              </div>
              <ol className="lansync-steps">
                <li>点下方「开启同步」，本机会生成一次性同步码（2 分钟有效）。</li>
                <li>在另一台设备上打开「局域网同步 → 连接主机」，搜索本机或手动输入地址、设备码和同步码。</li>
                <li>本机弹出连接请求时点「允许」；对方选择要合并的作品和冲突章节处理方式。</li>
                <li>本机会先自动备份并保存章节快照，再应用合并结果，并把结果回执发给对方。</li>
              </ol>
              <p className="lansync-hint">
                作为主机不会覆盖本机较新的内容；两端都改过的章节会按对方（客户端）选择的方案处理，本机被覆盖的章节内容会先进入历史快照。
              </p>
              <div className="lansync-actions">
                <button type="button" className="primary lansync-primary" disabled={!identity || phase === "starting"} onClick={() => void startHost()}>
                  {phase === "starting" ? "正在开启…" : "开启同步"}
                </button>
              </div>
            </section>
          ) : (
            <>
              <section className="lansync-card lansync-host-code-card">
                <div className="lansync-card-head">
                  <h2>一次性同步码</h2>
                  <span className={`lansync-countdown${expired ? " expired" : ""}`}>
                    {expired ? "已过期" : `剩余 ${countdown}`}
                  </span>
                </div>
                <div className="lansync-sync-code-row">
                  <code className="lansync-sync-code">{formatSyncCode(hostSession.syncCode)}</code>
                  <button
                    type="button"
                    className="lansync-copy"
                    onClick={() => {
                      void navigator.clipboard?.writeText(formatSyncCode(hostSession.syncCode)).then(() => setNotice("已复制同步码"));
                    }}
                  >
                    复制同步码
                  </button>
                </div>
                <div className="lansync-address-block">
                  <div className="lansync-identity-row">
                    <span className="lansync-identity-label">本机设备码</span>
                    <code className="lansync-code">{formatDeviceCodeDisplay(identity?.deviceCode || "")}</code>
                  </div>
                  <div className="lansync-identity-row">
                    <span className="lansync-identity-label">主机地址</span>
                    <span className="lansync-addresses">
                      {hostAddresses.length ? (
                        hostAddresses.map((a) => (
                          <code key={a} className="lansync-code">
                            {a}
                          </code>
                        ))
                      ) : (
                        <span className="lansync-hint">未检测到局域网地址，请确认已连接 Wi-Fi，并在对方设备手动输入本机 IP:端口（端口 {hostSession.port}）</span>
                      )}
                    </span>
                  </div>
                </div>
                <p className="lansync-hint">
                  对方开启「连接主机」后也能自动搜索到本机；若搜不到，请把上面的主机地址、设备码和 8 位同步码填到对方设备上。
                </p>
                <div className="lansync-actions">
                  {phase === "done" ? (
                    <button type="button" className="primary lansync-primary" onClick={() => void stopHost(true)}>
                      完成并关闭同步服务
                    </button>
                  ) : (
                    <button type="button" className="ghost lansync-primary" onClick={() => void stopHost(true)}>
                      停止同步
                    </button>
                  )}
                  {expired && !phaseIs(phase, "done") ? (
                    <button type="button" className="primary lansync-primary" onClick={() => void startHost()}>
                      重新生成同步码
                    </button>
                  ) : null}
                  {!expired && phaseIs(phase, "waiting", "pending") ? (
                    <button type="button" className="ghost lansync-primary" onClick={() => void startHost()}>
                      重置同步码
                    </button>
                  ) : null}
                </div>
              </section>

              <section className="lansync-card">
                <div className="lansync-card-head">
                  <h2>同步状态</h2>
                  <span className={`lansync-tag ${phase === "done" ? "ok" : phase === "error" ? "danger" : "info"}`}>
                    {phase === "waiting"
                      ? "等待连接"
                      : phase === "pending"
                        ? "等待确认"
                        : phase === "connected"
                          ? "已连接"
                          : phase === "negotiating"
                            ? "交换数据中"
                            : phase === "applying"
                              ? "正在应用"
                              : phase === "done"
                                ? "同步完成"
                                : phase === "error"
                                  ? "出现问题"
                                  : "准备中"}
                  </span>
                </div>

                {phase === "pending" && pendingClient ? (
                  <div className="lansync-approval">
                    <div>
                      <strong>「{pendingClient.deviceName || "另一台设备"}」请求连接</strong>
                      <span className="lansync-hint">来源地址：{pendingClient.remoteAddr || "局域网设备"}</span>
                    </div>
                    <div className="lansync-actions">
                      <button type="button" className="primary lansync-primary" onClick={() => void hostApprove(true)}>
                        允许
                      </button>
                      <button type="button" className="ghost lansync-primary" onClick={() => void hostApprove(false)}>
                        拒绝
                      </button>
                    </div>
                  </div>
                ) : null}

                {phase === "waiting" && !expired ? (
                  <p className="lansync-hint">等待另一台设备输入设备码和同步码发起连接。请保持两台设备连接同一 Wi-Fi，并停留在当前页面。</p>
                ) : null}
                {phase === "connected" || phase === "negotiating" ? (
                  <p className="lansync-hint">
                    {hostClientNameRef.current ? `已与「${hostClientNameRef.current}」建立加密连接。` : "已建立加密连接。"}
                    {phase === "connected" ? "等待对方发起同步请求…" : "正在发送本机作品数据，请稍候…"}
                  </p>
                ) : null}
                {phase === "applying" ? <p className="lansync-hint">正在应用对方发来的合并方案，并在覆盖前自动保存备份与章节快照…</p> : null}

                {phase === "done" && hostResult ? (
                  <div className="lansync-done">
                    <div className="lansync-done-title">已与「{hostResult.peerName}」完成同步</div>
                    <ul className="lansync-done-list">
                      <li>本机应用了 {hostResult.result.appliedWorks} 部作品/全局灵感变更</li>
                      <li>覆盖前保存章节快照 {hostResult.result.snapshotsCreated} 份</li>
                      <li>{hostResult.result.backupWritten ? `已先生成本地自动备份${hostResult.result.backupSlot ? `（备份 #${hostResult.result.backupSlot}）` : ""}` : "自动备份未写入（请留意本机存储空间）"}</li>
                      {hostResult.summary ? (
                        <li>
                          共处理 {hostResult.summary.changedWorks} 部有变化的作品，解决冲突 {hostResult.summary.conflictsResolved} 处
                        </li>
                      ) : null}
                    </ul>
                    <p className="lansync-hint">对方设备收到主机确认后会更新本机数据。可以先保持连接，确认对方完成后点上方「完成并关闭同步服务」。</p>
                  </div>
                ) : null}
              </section>
            </>
          )}
        </div>
      ) : (
        <div className="lansync-body">
          {identityCard}

          {phase === "done" && clientResult ? (
            <section className="lansync-card">
              <div className="lansync-card-head">
                <h2>同步完成</h2>
                <span className="lansync-tag ok">完成</span>
              </div>
              <div className="lansync-done-title">已与主机「{clientResult.peerName}」完成同步</div>
              <ul className="lansync-done-list">
                <li>本机更新了 {clientResult.applyResult.appliedWorks} 部作品（含因作品删除而移入全局灵感的处理）</li>
                <li>本机覆盖前保存章节快照 {clientResult.applyResult.snapshotsCreated} 份</li>
                <li>
                  {clientResult.applyResult.backupWritten
                    ? `本机已先生成自动备份${clientResult.applyResult.backupSlot ? `（备份 #${clientResult.applyResult.backupSlot}）` : ""}`
                    : "本机自动备份未写入（请留意本机存储空间）"}
                </li>
                {clientResult.hostSummary ? (
                  <li>
                    共同步 {clientResult.hostSummary.selectedWorks} 部所选作品，新增 {clientResult.hostSummary.newWorks} 部、删除{" "}
                    {clientResult.hostSummary.deletedWorks} 部；章节新增 {clientResult.hostSummary.chaptersAdded}、更新{" "}
                    {clientResult.hostSummary.chaptersUpdated}、删除 {clientResult.hostSummary.chaptersDeleted}；处理冲突{" "}
                    {clientResult.hostSummary.conflictsResolved} 处
                    {clientResult.hostSummary.conflictCopiesCreated > 0 ? `，另存冲突副本 ${clientResult.hostSummary.conflictCopiesCreated} 份` : ""}
                  </li>
                ) : null}
              </ul>
              <div className="lansync-actions">
                <button type="button" className="primary lansync-primary" onClick={() => void resetClient()}>
                  完成
                </button>
              </div>
            </section>
          ) : phaseIs(phase, "preview", "sending", "waiting_host", "applying") && preview ? (
            <>
              <section className="lansync-card">
                <div className="lansync-card-head">
                  <h2>选择要同步的作品</h2>
                  <span className="lansync-hint">主机：{preview.remoteDeviceName}</span>
                </div>
                <p className="lansync-hint">
                  默认勾选有变化的作品。同步按作品双向合并：本机较新的修改会发给主机，主机较新的修改会合并到本机。
                </p>
                <div className="lansync-work-actions">
                  <button type="button" className="ghost lansync-small" onClick={selectAllWorks}>
                    全选
                  </button>
                  <button type="button" className="ghost lansync-small" onClick={clearAllWorks}>
                    全不选
                  </button>
                  <span className="lansync-hint">
                    已选 {selectedCount} / {preview.works.length} 部
                  </span>
                </div>
                <div className="lansync-work-list">
                  {preview.works.map((item) => (
                    <WorkRow key={item.workId} item={item} selected={selectedWorkIds.has(item.workId)} onToggle={() => toggleWork(item.workId)} />
                  ))}
                </div>
                {hasGlobalChanges && globalPreview ? (
                  <p className="lansync-hint lansync-global-line">
                    全局灵感库也会一并合并：对方新增 {globalPreview.newFromRemote} 条，可能更新 {globalPreview.update + globalPreview.upload} 条，删除 {globalPreview.deletedLocal} 条；当前合并后共 {globalPreview.total} 条。
                  </p>
                ) : null}
                {!preview.works.length && !hasGlobalChanges ? (
                  <p className="lansync-hint">两端内容完全一致，没有需要同步的变化。</p>
                ) : null}
              </section>

              {conflictCount > 0 ? (
                <section className="lansync-card">
                  <div className="lansync-card-head">
                    <h2>章节冲突（{conflictCount}）</h2>
                    <span className="lansync-tag warn">需要确认</span>
                  </div>
                  <p className="lansync-hint">
                    以下章节在两台设备上都被改动过，且内容不同。请选择每一章的处理方式；选「两份都保留」时，本机版本留在原章节，对方版本会另存为带来源标记的冲突副本，两份都不会丢。
                  </p>
                  <div className="lansync-conflict-list">
                    {preview.conflicts.map((c) => (
                      <ConflictCard
                        key={c.chapterId}
                        conflict={c}
                        choice={conflictChoices[c.chapterId] ?? c.defaultChoice}
                        onChange={(choice) => changeConflictChoice(c.chapterId, choice)}
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              <section className="lansync-card lansync-confirm-card">
                <div className="lansync-card-head">
                  <h2>确认同步</h2>
                </div>
                <p className="lansync-hint">
                  点击开始后：本机会生成合并后的数据包并发送给主机；主机先自动备份、保存章节快照并应用合并结果，确认成功后再把回执发回本机应用。任何一端都不会丢失被覆盖的章节内容。
                </p>
                <div className="lansync-actions">
                  <button
                    type="button"
                    className="primary lansync-primary"
                    disabled={phaseIs(phase, "sending", "waiting_host", "applying")}
                    onClick={() => void startSync()}
                  >
                    {phaseIs(phase, "sending", "waiting_host", "applying") ? "等待主机确认…" : "开始同步"}
                  </button>
                  <button
                    type="button"
                    className="ghost lansync-primary"
                    disabled={phaseIs(phase, "sending", "waiting_host", "applying")}
                    onClick={() => void resetClient()}
                  >
                    取消本次同步
                  </button>
                </div>
              </section>
            </>
          ) : (
            <>
              <section className="lansync-card">
                <div className="lansync-card-head">
                  <h2>搜索附近主机</h2>
                  <span className="lansync-badge">同一 Wi-Fi</span>
                </div>
                <div className="lansync-actions">
                  <button type="button" className="ghost lansync-primary" disabled={phase === "discovering" || phase === "connecting"} onClick={() => void handleDiscover()}>
                    {phase === "discovering" ? "正在搜索…" : "搜索附近设备"}
                  </button>
                </div>
                {discovered.length ? (
                  <div className="lansync-discovered">
                    {discovered.map((dev) => (
                      <button key={`${dev.deviceId}:${dev.address}`} type="button" className="lansync-device" onClick={() => pickDiscovered(dev)}>
                        <span className="lansync-device-main">
                          <strong>{dev.deviceName}</strong>
                          <span className="lansync-device-meta">
                            设备码 {formatDeviceCodeDisplay(dev.deviceCode)} · {dev.address}
                          </span>
                        </span>
                        <span className="style-entry-arrow">选择 ›</span>
                      </button>
                    ))}
                  </div>
                ) : discoverTried ? (
                  <p className="lansync-hint">没有搜到设备。请确认主机已点「开启同步」，两台设备在同一局域网且未开启 AP 隔离，或直接在下方手动填写。</p>
                ) : null}
              </section>

              <section className="lansync-card">
                <div className="lansync-card-head">
                  <h2>手动连接主机</h2>
                </div>
                <label className="lansync-field">
                  <span>主机地址（IP:端口）</span>
                  <input
                    className="lansync-input"
                    value={address}
                    placeholder="例如 192.168.1.5:47832"
                    disabled={phase === "connecting" || phase === "waiting_package"}
                    onChange={(e) => setAddress(e.target.value)}
                  />
                </label>
                <label className="lansync-field">
                  <span>主机设备码</span>
                  <input
                    className="lansync-input"
                    value={deviceCode}
                    placeholder="QC-XXXX-XXXX"
                    disabled={phase === "connecting" || phase === "waiting_package"}
                    onChange={(e) => setDeviceCode(e.target.value.toUpperCase())}
                  />
                </label>
                <label className="lansync-field">
                  <span>一次性同步码（8 位）</span>
                  <input
                    className="lansync-input lansync-sync-input"
                    value={syncCode}
                    placeholder="XXXX XXXX"
                    maxLength={9}
                    disabled={phase === "connecting" || phase === "waiting_package"}
                    onChange={(e) => setSyncCode(e.target.value.toUpperCase())}
                  />
                </label>
                <p className="lansync-hint">
                  地址、设备码和同步码都显示在主机屏幕上。同步码 2 分钟内有效且只能用于本次连接；连接发起后还需要主机点「允许」。
                </p>
                <div className="lansync-actions">
                  {phase === "connecting" ? (
                    <button type="button" className="ghost lansync-primary" onClick={() => void cancelConnect()}>
                      取消连接
                    </button>
                  ) : (
                    <button type="button" className="primary lansync-primary" disabled={!identity} onClick={() => void handleConnect()}>
                      连接并请求同步
                    </button>
                  )}
                </div>
                {phase === "connecting" ? (
                  <p className="lansync-hint lansync-connecting">正在与主机建立加密连接，请在主机上点「允许」…</p>
                ) : null}
                {phase === "waiting_package" && clientActiveRef.current ? (
                  <p className="lansync-hint lansync-connecting">已连接「{serverName}」，正在接收主机数据并分析差异…</p>
                ) : null}
                {phase === "sending" || phase === "waiting_host" ? (
                  <p className="lansync-hint lansync-connecting">合并方案已发送，等待主机应用并回执…</p>
                ) : null}
                {phase === "applying" ? <p className="lansync-hint lansync-connecting">正在把同步结果写入本机…</p> : null}
              </section>
            </>
          )}
        </div>
      )}
    </div>
  );
}