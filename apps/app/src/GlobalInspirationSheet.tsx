import { useEffect, useRef } from "react";
import InspirationLibrary from "./InspirationLibrary";
import type { InspirationRecord, Work } from "./db";
import { useAndroidBack } from "./backNav";
import { useSwipeDismiss } from "./useSwipeDismiss";

type GlobalInspirationSheetProps = {
  presentation?: "sheet" | "page";
  works: Work[];
  onClose: () => void;
  onCreateWorkFromInspiration: (item: InspirationRecord) => void;
  onToast: (msg: string) => void;
};

export default function GlobalInspirationSheet({
  presentation = "sheet",
  works,
  onClose,
  onCreateWorkFromInspiration,
  onToast,
}: GlobalInspirationSheetProps) {
  const isPage = presentation === "page";
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const { dragY, dragging } = useSwipeDismiss(sheetRef, !isPage, onClose, ".wc-global-sheet-body");

  useAndroidBack(() => {
    onClose();
    return true;
  });

  useEffect(() => {
    if (!isPage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      // 上方还有搜索 / 新建作品 / 编辑页等弹层时，Esc 只关闭最上层弹层
      if (document.querySelector(".overlay, .editor-page-layer")) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isPage, onClose]);

  if (isPage) {
    return (
      <section className="page-view shelf-page global-insp-page" aria-label="全局灵感库">
        <header className="page-view-head">
          <div className="page-view-titles">
            <h1>灵感库</h1>
            <p>不关联任何作品的灵感都可以先放这里，之后可移入作品、转人物设定或新建作品</p>
          </div>
          <span className="page-view-head-spacer" aria-hidden="true" />
        </header>
        <div className="wc-global-sheet-body page-view-body">
          <div className="page-view-inner">
            <InspirationLibrary
              mode="global"
              hideHint
              works={works}
              onCreateWorkFromInspiration={onCreateWorkFromInspiration}
              onToast={onToast}
            />
          </div>
        </div>
      </section>
    );
  }

  return (
    <div className="overlay wc-global-overlay" onClick={onClose}>
      <div
        ref={sheetRef}
        className={`sheet wc-global-sheet ${dragging ? "dragging" : ""}`}
        style={{ transform: `translateY(${dragY}px)` }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-handle" />
        <div className="wc-global-head">
          <h2>灵感库</h2>
          <button type="button" className="ghost" onClick={onClose}>
            完成
          </button>
        </div>
        <div className="wc-global-sheet-body">
          <InspirationLibrary
            mode="global"
            works={works}
            onCreateWorkFromInspiration={onCreateWorkFromInspiration}
            onToast={onToast}
          />
        </div>
      </div>
    </div>
  );
}