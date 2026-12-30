import { useState } from "react";
import type { LintHit } from "./textLint";

function totalOf(hits: LintHit[]): number {
  return hits.reduce((sum, hit) => sum + hit.count, 0);
}

type LintHitsNoticeProps = {
  hits: LintHit[];
  /** 是否显示“按偏好再修”按钮。 */
  onRepair?: () => void;
  repairLabel?: string;
  repairing?: boolean;
  repairDisabled?: boolean;
  /** 面板较窄时默认只展开前 2 条。 */
  compact?: boolean;
  className?: string;
};

/**
 * 统一的本地复查结果展示：规则名、命中次数、命中词、原句摘录与修改建议。
 * 写作辅助、对话修改与 AI 创作草稿共用，避免只显示规则名而无法定位问题。
 */
export default function LintHitsNotice({
  hits,
  onRepair,
  repairLabel = "按偏好再修一轮",
  repairing = false,
  repairDisabled = false,
  compact = false,
  className = "",
}: LintHitsNoticeProps) {
  const [expanded, setExpanded] = useState(false);
  if (!hits.length) return null;
  const total = totalOf(hits);
  const initial = compact ? 2 : 3;
  const shown = expanded ? hits : hits.slice(0, initial);
  return (
    <div className={`lint-notice${className ? ` ${className}` : ""}`} role="status">
      <div className="lint-notice-head">
        <span className="lint-notice-title">
          <b>行文偏好提示</b>
          <span>
            命中 {hits.length} 类 / {total} 处
          </span>
        </span>
        {onRepair ? (
          <button
            type="button"
            className="lint-repair-btn"
            disabled={repairing || repairDisabled}
            onClick={onRepair}
          >
            {repairing ? "正在按偏好修正…" : repairLabel}
          </button>
        ) : null}
      </div>
      <ul className="lint-notice-list">
        {shown.map((hit) => (
          <li key={hit.id} className={`lint-hit sev-${hit.severity}`}>
            <div className="lint-hit-head">
              <strong>{hit.label}</strong>
              <span className="lint-hit-meta">
                {hit.category} · {hit.count} 次
              </span>
            </div>
            {hit.matchedTerms.length > 0 ? (
              <div className="lint-hit-terms">
                {hit.matchedTerms.slice(0, 6).map((term) => (
                  <span className="lint-term" key={term.term}>
                    {term.term}
                    {term.count > 1 ? ` ×${term.count}` : ""}
                  </span>
                ))}
              </div>
            ) : null}
            {hit.occurrences.length > 0 && hit.occurrences[0].kind !== "structure" ? (
              <div className="lint-hit-samples">
                {hit.occurrences.slice(0, expanded ? 3 : 1).map((occ, idx) => (
                  <q key={`${occ.index}-${idx}`}>{occ.context}</q>
                ))}
              </div>
            ) : hit.occurrences.length > 0 ? (
              <div className="lint-hit-samples">
                <q>{hit.occurrences[0].context}</q>
              </div>
            ) : null}
            {hit.advice ? <div className="lint-hit-advice">建议：{hit.advice}</div> : null}
          </li>
        ))}
      </ul>
      {hits.length > initial ? (
        <button
          type="button"
          className="lint-notice-more"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "收起明细" : `展开全部 ${hits.length} 类命中`}
        </button>
      ) : null}
    </div>
  );
}