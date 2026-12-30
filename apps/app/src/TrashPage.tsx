import { useCallback, useEffect, useState } from "react";
import ConfirmDialog from "./ConfirmDialog";
import { useAndroidBack } from "./backNav";
import {
  emptyTrash,
  listTrashItems,
  purgeTrashItem,
  restoreTrashItem,
  TRASH_RETENTION_DAYS,
  type TrashItem,
  type TrashKind,
} from "./db";

type TrashPageProps = {
  onBack: () => void;
  embedded?: boolean;
  backLabel?: string;
};

const KIND_LABEL: Record<TrashKind, string> = {
  work: "作品",
  chapter: "章节",
  asset: "资料",
  inspiration: "灵感",
};

function formatTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function TrashPage({ onBack, embedded = false, backLabel = "返回" }: TrashPageProps) {
  const [items, setItems] = useState<TrashItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState("");
  const [confirm, setConfirm] = useState<
    | { type: "purge"; item: TrashItem }
    | { type: "empty" }
    | null
  >(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await listTrashItems());
    } catch (err) {
      console.error(err);
      setNotice({ kind: "error", text: "读取回收站失败，请重试。" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useAndroidBack(() => {
    if (confirm) return false;
    onBack();
    return true;
  });

  async function handleRestore(item: TrashItem) {
    if (busyKey) return;
    setBusyKey(item.key);
    setNotice(null);
    try {
      await restoreTrashItem(item.kind, item.id);
      await load();
      setNotice({ kind: "ok", text: `已恢复${KIND_LABEL[item.kind]}「${item.title}」` });
    } catch (err) {
      console.error(err);
      setNotice({ kind: "error", text: "恢复失败，请重试。" });
    } finally {
      setBusyKey("");
    }
  }

  async function handlePurge() {
    if (!confirm || busyKey) return;
    setBusyKey(confirm.type === "empty" ? "__empty__" : confirm.item.key);
    setNotice(null);
    try {
      if (confirm.type === "empty") {
        const count = await emptyTrash();
        await load();
        setNotice({ kind: "ok", text: `已彻底删除 ${count} 项` });
      } else {
        await purgeTrashItem(confirm.item.kind, confirm.item.id);
        await load();
        setNotice({ kind: "ok", text: `已彻底删除「${confirm.item.title}」` });
      }
      setConfirm(null);
    } catch (err) {
      console.error(err);
      setNotice({ kind: "error", text: "彻底删除失败，请重试。" });
    } finally {
      setBusyKey("");
    }
  }

  return (
    <div className={embedded ? "settings-screen trash-screen settings-embedded" : "screen settings-screen trash-screen"}>
      <header className="settings-top">
        <button type="button" className="ws-back" onClick={onBack}>
          ← {backLabel}
        </button>
        <h1>回收站</h1>
        <span className="ws-top-spacer" />
      </header>

      <main className="settings-body">
        <div className="trash-intro">
          <p>
            删除的章节、作品、人物 / 世界观 / 资料和灵感会先放在这里，保留 {TRASH_RETENTION_DAYS} 天；到期后自动清理。
            恢复章节或资料时，如果所属作品也在回收站，会一并恢复该作品。
          </p>
        </div>

        {notice ? (
          <p className={`backup-notice ${notice.kind}`} role="status">
            {notice.text}
          </p>
        ) : null}

        {loading ? (
          <p className="trash-empty">正在读取回收站…</p>
        ) : items.length === 0 ? (
          <div className="trash-empty">
            <p>回收站是空的。</p>
            <span>之后删除的内容会出现在这里。</span>
          </div>
        ) : (
          <>
            <div className="trash-toolbar">
              <span>共 {items.length} 项</span>
              <button
                type="button"
                className="ghost trash-empty-btn"
                disabled={!!busyKey}
                onClick={() => setConfirm({ type: "empty" })}
              >
                清空回收站
              </button>
            </div>
            <div className="trash-list">
              {items.map((item) => (
                <article className="trash-item" key={item.key}>
                  <div className="trash-item-head">
                    <span className={`trash-kind ${item.kind}`}>{KIND_LABEL[item.kind]}</span>
                    <span className="trash-time">删除于 {formatTime(item.deletedAt)}</span>
                  </div>
                  <div className="trash-item-title">{item.title}</div>
                  <div className="trash-item-sub">{item.subtitle}</div>
                  <div className="trash-item-actions">
                    <button
                      type="button"
                      className="primary trash-restore-btn"
                      disabled={!!busyKey}
                      onClick={() => void handleRestore(item)}
                    >
                      {busyKey === item.key ? "恢复中…" : "恢复"}
                    </button>
                    <button
                      type="button"
                      className="ghost trash-purge-btn"
                      disabled={!!busyKey}
                      onClick={() => setConfirm({ type: "purge", item })}
                    >
                      彻底删除
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </main>

      {confirm ? (
        <ConfirmDialog
          title={confirm.type === "empty" ? "清空回收站" : "彻底删除"}
          message={
            confirm.type === "empty"
              ? `确定彻底删除回收站中的 ${items.length} 项内容吗？此操作无法恢复。`
              : `确定彻底删除${KIND_LABEL[confirm.item.kind]}「${confirm.item.title}」吗？此操作无法恢复。`
          }
          confirmText={confirm.type === "empty" ? "清空" : "彻底删除"}
          busyText="删除中…"
          busy={busyKey === "__empty__" || (confirm.type === "purge" && busyKey === confirm.item.key)}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void handlePurge()}
        />
      ) : null}
    </div>
  );
}