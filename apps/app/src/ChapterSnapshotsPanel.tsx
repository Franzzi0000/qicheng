import { useCallback, useEffect, useMemo, useState } from "react";
import ConfirmDialog from "./ConfirmDialog";
import {
  deleteChapterSnapshot,
  listChapterSnapshots,
  setChapterSnapshotPinned,
  type ChapterSnapshot,
} from "./db";

type ChapterSnapshotsPanelProps = {
  chapterId: string;
  chapterTitle: string;
  /** 返回当前编辑器中本章的纯文本，用于与历史快照做段落级对照。 */
  getCurrentText: () => string;
  onRestore: (snapshot: ChapterSnapshot) => Promise<boolean>;
  onToast: (msg: string) => void;
};

type DiffLine = { type: "same" | "add" | "del"; text: string };

const MAX_DIFF_RENDER = 60;

function fmtTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function toParagraphs(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** 段落级 LCS 对照：snapshot 为旧版本，current 为当前正文。 */
export function diffParagraphs(currentText: string, snapshotText: string): DiffLine[] {
  const current = toParagraphs(currentText);
  const old = toParagraphs(snapshotText);
  const n = old.length;
  const m = current.length;
  if (n === 0 && m === 0) return [];
  // 段落过多时退化为直接标示整段删改，避免对照计算拖慢界面。
  if (n * m > 1_500_000) {
    return [
      ...old.map((text) => ({ type: "del" as const, text })),
      ...current.map((text) => ({ type: "add" as const, text })),
    ];
  }
  const dp = new Int32Array((n + 1) * (m + 1));
  const w = m + 1;
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * w + j] =
        old[i] === current[j]
          ? dp[(i + 1) * w + j + 1] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (old[i] === current[j]) {
      out.push({ type: "same", text: old[i] });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
      out.push({ type: "del", text: old[i] });
      i += 1;
    } else {
      out.push({ type: "add", text: current[j] });
      j += 1;
    }
  }
  while (i < n) {
    out.push({ type: "del", text: old[i] });
    i += 1;
  }
  while (j < m) {
    out.push({ type: "add", text: current[j] });
    j += 1;
  }
  return out;
}

export default function ChapterSnapshotsPanel({
  chapterId,
  chapterTitle,
  getCurrentText,
  onRestore,
  onToast,
}: ChapterSnapshotsPanelProps) {
  const [items, setItems] = useState<ChapterSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [diffId, setDiffId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState("");
  const [confirm, setConfirm] = useState<{ type: "restore" | "delete"; snapshot: ChapterSnapshot } | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await listChapterSnapshots(chapterId));
    } catch (err) {
      console.error(err);
      onToast("读取历史快照失败，请重试");
    } finally {
      setLoading(false);
    }
  }, [chapterId, onToast]);

  useEffect(() => {
    setLoading(true);
    setExpandedId(null);
    setDiffId(null);
    void load();
  }, [load]);

  const currentText = useMemo(
    () => (diffId ? getCurrentText() : ""),
    // getCurrentText 读取编辑器实时内容，仅在切换对照目标时取样即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [diffId, items],
  );

  const diffFor = useMemo(() => {
    if (!diffId) return null;
    const snap = items.find((item) => item.id === diffId);
    if (!snap) return null;
    const lines = diffParagraphs(currentText, snap.plainText);
    return {
      lines,
      added: lines.filter((l) => l.type === "add").length,
      removed: lines.filter((l) => l.type === "del").length,
    };
  }, [diffId, items, currentText]);

  async function handleRestore(snapshot: ChapterSnapshot) {
    if (busyId) return;
    setBusyId(snapshot.id);
    try {
      const ok = await onRestore(snapshot);
      if (ok) {
        await load();
        onToast("已恢复快照，恢复前的版本也保存在快照列表里");
      }
    } finally {
      setBusyId("");
      setConfirm(null);
    }
  }

  async function handleTogglePin(snapshot: ChapterSnapshot) {
    if (busyId) return;
    setBusyId(snapshot.id);
    try {
      await setChapterSnapshotPinned(snapshot.id, !snapshot.pinned);
      await load();
      onToast(snapshot.pinned ? "已取消固定" : "已固定到列表顶部，自动清理时会跳过固定快照");
    } catch (err) {
      console.error(err);
      onToast("更新固定状态失败，请重试");
    } finally {
      setBusyId("");
    }
  }

  async function handleDelete(snapshot: ChapterSnapshot) {
    if (busyId) return;
    setBusyId(snapshot.id);
    try {
      await deleteChapterSnapshot(snapshot.id);
      setItems((prev) => prev.filter((s) => s.id !== snapshot.id));
      if (expandedId === snapshot.id) setExpandedId(null);
      if (diffId === snapshot.id) setDiffId(null);
      onToast("已删除这份快照");
    } catch (err) {
      console.error(err);
      onToast("删除快照失败，请重试");
    } finally {
      setBusyId("");
      setConfirm(null);
    }
  }

  const pinnedCount = items.filter((item) => item.pinned).length;

  return (
    <div className="tool-sheet-body snapshot-body">
      <p className="snapshot-note">
        每次用 AI 改写、一键排版、全书替换或恢复快照前，会先保存「{chapterTitle || "当前章节"}」当时的版本；同内容不重复保存，每章最多保留 20 份（固定快照不占清理名额）。
      </p>

      {loading ? (
        <p className="snapshot-empty">正在读取历史快照…</p>
      ) : items.length === 0 ? (
        <div className="snapshot-empty">
          <p>还没有历史快照。</p>
          <span>用 AI 改写、排版或替换前，会自动在这里留一份旧版本。</span>
        </div>
      ) : (
        <div className="snapshot-list">
          {pinnedCount > 0 ? (
            <p className="snapshot-pin-summary">已固定 {pinnedCount} 份 · 固定项始终排在顶部</p>
          ) : null}
          {items.map((snap) => {
            const expanded = expandedId === snap.id;
            const showingDiff = diffId === snap.id;
            return (
              <article
                className={`snapshot-item${snap.pinned ? " pinned" : ""}`}
                key={snap.id}
              >
                <div className="snapshot-item-head">
                  {snap.pinned ? <span className="snapshot-pin-badge">已固定</span> : null}
                  <span className="snapshot-reason">{snap.reason || "历史版本"}</span>
                  <span className="snapshot-meta">
                    {fmtTime(snap.createdAt)} · {snap.wordCount} 字
                  </span>
                </div>
                <p className={`snapshot-preview${expanded ? " expanded" : ""}`}>
                  {snap.plainText.trim() || "（空白正文）"}
                </p>

                {showingDiff && diffFor ? (
                  <div className="snapshot-diff" aria-label="与当前正文的差异">
                    <div className="snapshot-diff-head">
                      <span>与当前正文对照</span>
                      <span className="snapshot-diff-stat">
                        <span className="diff-add">当前新增 {diffFor.added} 段</span>
                        <span className="diff-del">快照特有 {diffFor.removed} 段</span>
                      </span>
                    </div>
                    {diffFor.lines.length === 0 ? (
                      <p className="tool-hint">当前正文与这份快照没有段落差异。</p>
                    ) : (
                      <div className="snapshot-diff-lines">
                        {diffFor.lines.slice(0, MAX_DIFF_RENDER).map((line, index) => (
                          <div
                            className={`snapshot-diff-line ${line.type}`}
                            key={`${line.type}-${index}`}
                          >
                            <span className="snapshot-diff-mark">
                              {line.type === "add" ? "+" : line.type === "del" ? "−" : " "}
                            </span>
                            <span>{line.text}</span>
                          </div>
                        ))}
                        {diffFor.lines.length > MAX_DIFF_RENDER ? (
                          <p className="tool-hint">
                            差异较多，仅显示前 {MAX_DIFF_RENDER} 段（共 {diffFor.lines.length} 段）。
                          </p>
                        ) : null}
                      </div>
                    )}
                  </div>
                ) : null}

                <div className="snapshot-item-actions">
                  <button
                    type="button"
                    className={`ghost snapshot-pin-btn${snap.pinned ? " on" : ""}`}
                    disabled={!!busyId}
                    onClick={() => void handleTogglePin(snap)}
                  >
                    {snap.pinned ? "取消固定" : "固定"}
                  </button>
                  <button
                    type="button"
                    className={`ghost snapshot-expand-btn${showingDiff ? " on" : ""}`}
                    onClick={() => setDiffId(showingDiff ? null : snap.id)}
                  >
                    {showingDiff ? "收起对照" : "与当前对照"}
                  </button>
                  <button
                    type="button"
                    className="ghost snapshot-expand-btn"
                    onClick={() => setExpandedId(expanded ? null : snap.id)}
                  >
                    {expanded ? "收起预览" : "展开预览"}
                  </button>
                  <span className="snapshot-action-spacer" />
                  <button
                    type="button"
                    className="ghost snapshot-delete-btn"
                    disabled={!!busyId}
                    onClick={() => setConfirm({ type: "delete", snapshot: snap })}
                  >
                    删除
                  </button>
                  <button
                    type="button"
                    className="primary snapshot-restore-btn"
                    disabled={!!busyId}
                    onClick={() => setConfirm({ type: "restore", snapshot: snap })}
                  >
                    {busyId === snap.id ? "恢复中…" : "恢复此版本"}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {confirm ? (
        <ConfirmDialog
          title={confirm.type === "restore" ? "恢复历史快照" : "删除这份快照"}
          message={
            confirm.type === "restore"
              ? "将用这份快照覆盖当前章节正文。恢复前会自动保存当前版本，之后可再次找回；恢复后也可以在编辑器里撤销。"
              : confirm.snapshot.pinned
                ? "这是一份已固定的快照，确定删除吗？删除后无法恢复。"
                : "确定删除这份历史快照吗？删除后无法恢复。"
          }
          confirmText={confirm.type === "restore" ? "恢复" : "删除"}
          busyText={confirm.type === "restore" ? "恢复中…" : "删除中…"}
          busy={!!busyId}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            if (confirm.type === "restore") void handleRestore(confirm.snapshot);
            else void handleDelete(confirm.snapshot);
          }}
        />
      ) : null}
    </div>
  );
}