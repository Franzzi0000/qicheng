import { useEffect, useState } from "react";
import {
  FONT_SIZE_OPTIONS,
  LINE_HEIGHT_OPTIONS,
  MAX_WIDTH_OPTIONS,
  loadTypography,
  saveTypography,
  subscribeTypography,
  type TypographySettings,
} from "./editorPrefs";

export default function TypographySection() {
  const [typo, setTypo] = useState<TypographySettings>(() => loadTypography());

  useEffect(() => subscribeTypography(() => setTypo(loadTypography())), []);

  function update(patch: Partial<TypographySettings>) {
    setTypo(saveTypography(patch));
  }

  const isDefault =
    typo.fontSize === null &&
    typo.lineHeight === null &&
    typo.maxWidth === null &&
    typo.fontFamily === "serif" &&
    !typo.typewriter &&
    !typo.focusMode;

  return (
    <section>
      <h2 className="settings-section-title">正文排版与专注</h2>
      <div className="settings-card">
        <div className="setting-row column">
          <div>
            <div className="setting-name">字号</div>
            <div className="setting-desc">选「默认」时跟随窗口宽度（移动端 17px、宽屏 18px）。</div>
          </div>
          <div className="typo-options" role="radiogroup" aria-label="正文字号">
            <button
              type="button"
              role="radio"
              aria-checked={typo.fontSize === null}
              className={`typo-option${typo.fontSize === null ? " on" : ""}`}
              onClick={() => update({ fontSize: null })}
            >
              默认
            </button>
            {FONT_SIZE_OPTIONS.map((size) => (
              <button
                key={size}
                type="button"
                role="radio"
                aria-checked={typo.fontSize === size}
                className={`typo-option${typo.fontSize === size ? " on" : ""}`}
                onClick={() => update({ fontSize: size })}
              >
                {size}px
              </button>
            ))}
          </div>
        </div>

        <div className="setting-row column">
          <div>
            <div className="setting-name">行距</div>
            <div className="setting-desc">长段落建议 1.8 以上，减少串行。</div>
          </div>
          <div className="typo-options" role="radiogroup" aria-label="正文行距">
            <button
              type="button"
              role="radio"
              aria-checked={typo.lineHeight === null}
              className={`typo-option${typo.lineHeight === null ? " on" : ""}`}
              onClick={() => update({ lineHeight: null })}
            >
              默认
            </button>
            {LINE_HEIGHT_OPTIONS.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={typo.lineHeight === value}
                className={`typo-option${typo.lineHeight === value ? " on" : ""}`}
                onClick={() => update({ lineHeight: value })}
              >
                {value}
              </button>
            ))}
          </div>
        </div>

        <div className="setting-row column">
          <div>
            <div className="setting-name">每行宽度</div>
            <div className="setting-desc">
              默认随写作区宽度自适应：约 800–1000px（约每行 44–55 字），宽屏不会无限拉长。想固定版心可选其他宽度。
            </div>
          </div>
          <div className="typo-options" role="radiogroup" aria-label="正文每行宽度">
            <button
              type="button"
              role="radio"
              aria-checked={typo.maxWidth === null}
              className={`typo-option${typo.maxWidth === null ? " on" : ""}`}
              onClick={() => update({ maxWidth: null })}
            >
              默认
            </button>
            {MAX_WIDTH_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={typo.maxWidth === option.value}
                className={`typo-option${typo.maxWidth === option.value ? " on" : ""}`}
                onClick={() => update({ maxWidth: option.value })}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className="setting-row column">
          <div>
            <div className="setting-name">字体</div>
            <div className="setting-desc">衬线更适合长时间阅读；无衬线在低分屏上更清晰。</div>
          </div>
          <div className="typo-options" role="radiogroup" aria-label="正文字体">
            <button
              type="button"
              role="radio"
              aria-checked={typo.fontFamily === "serif"}
              className={`typo-option${typo.fontFamily === "serif" ? " on" : ""}`}
              onClick={() => update({ fontFamily: "serif" })}
            >
              衬线（宋体）
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={typo.fontFamily === "sans"}
              className={`typo-option${typo.fontFamily === "sans" ? " on" : ""}`}
              onClick={() => update({ fontFamily: "sans" })}
            >
              无衬线（黑体）
            </button>
          </div>
        </div>

        <div className="setting-row">
          <div>
            <div className="setting-name">打字机滚动</div>
            <div className="setting-desc">光标所在行始终保持在可视区域中部，输入时视线不用跟着往下跑。</div>
          </div>
          <input
            type="checkbox"
            className="switch-input setting-checkbox"
            checked={typo.typewriter}
            onChange={(e) => update({ typewriter: e.target.checked })}
            aria-label="打字机滚动"
          />
        </div>

        <div className="setting-row">
          <div>
            <div className="setting-name">专注模式</div>
            <div className="setting-desc">
              隐藏侧栏、顶部栏与格式工具栏，只留正文。可在写作页章节信息右侧点「专注」，或按 Ctrl+Shift+F 切换。
            </div>
          </div>
          <input
            type="checkbox"
            className="switch-input setting-checkbox"
            checked={typo.focusMode}
            onChange={(e) => update({ focusMode: e.target.checked })}
            aria-label="专注模式"
          />
        </div>

        {!isDefault ? (
          <div className="setting-row">
            <div>
              <div className="setting-name">恢复默认</div>
              <div className="setting-desc">字号、行距、每行宽度回到跟随窗口宽度，关闭打字机滚动与专注模式。</div>
            </div>
            <button
              type="button"
              className="ghost setting-action-btn"
              onClick={() =>
                update({
                  fontSize: null,
                  lineHeight: null,
                  maxWidth: null,
                  fontFamily: "serif",
                  typewriter: false,
                  focusMode: false,
                })
              }
            >
              恢复默认
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
