import { useEffect, useRef, useState, type RefObject } from "react";

const DRAG_START_PX = 8;

/**
 * 底部弹层的统一下滑手势：
 * - 弹层内容滚动到顶部后，单指下滑超过阈值即可收起；
 * - 轻微移动仍按点击处理；确认拖动后会吞掉本次 click，避免误触里面的按钮；
 * - 可通过 scrollSelector 指定弹层内部真正滚动的元素（默认检查弹层自身）。
 */
export function useSwipeDismiss(
  sheetRef: RefObject<HTMLDivElement | null>,
  active: boolean,
  onDismiss: () => void,
  scrollSelector?: string,
) {
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    if (!active) {
      setDragY(0);
      setDragging(false);
      return;
    }
    const sheet = sheetRef.current;
    if (!sheet) return;

    let startY = 0;
    let startTime = 0;
    let tracking = false;
    let draggingNow = false;
    let moved = 0;
    let suppressClickUntil = 0;
    let dismissTimer = 0;

    const getScrollTop = () => {
      if (scrollSelector) {
        const el = sheet.querySelector<HTMLElement>(scrollSelector);
        return el ? el.scrollTop : 0;
      }
      return sheet.scrollTop;
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        tracking = false;
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && target.closest("input, textarea")) return;
      if (getScrollTop() > 0) return;
      if (dismissTimer) {
        window.clearTimeout(dismissTimer);
        dismissTimer = 0;
      }
      startY = e.touches[0].clientY;
      startTime = Date.now();
      tracking = true;
      draggingNow = false;
      moved = 0;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!tracking) return;
      const dy = e.touches[0].clientY - startY;
      if (dy <= 0) {
        if (draggingNow) {
          moved = 0;
          draggingNow = false;
          setDragging(false);
          setDragY(0);
        }
        return;
      }
      if (getScrollTop() > 0) {
        tracking = false;
        draggingNow = false;
        setDragging(false);
        setDragY(0);
        return;
      }
      if (!draggingNow) {
        if (dy < DRAG_START_PX) return;
        draggingNow = true;
        setDragging(true);
      }
      if (e.cancelable) e.preventDefault();
      moved = dy;
      setDragY(dy);
    };

    const finish = (cancelled: boolean) => {
      if (!tracking) return;
      tracking = false;
      const wasDragging = draggingNow;
      draggingNow = false;
      if (wasDragging) suppressClickUntil = Date.now() + 350;
      const elapsed = Math.max(Date.now() - startTime, 1);
      const velocity = moved / elapsed;
      setDragging(false);
      if (!cancelled && wasDragging && (moved > 90 || (moved > 36 && velocity > 0.55))) {
        const distance = sheet.getBoundingClientRect().height + 48;
        setDragY(distance);
        dismissTimer = window.setTimeout(() => {
          dismissTimer = 0;
          dismissRef.current();
        }, 180);
      } else {
        setDragY(0);
      }
    };

    const onTouchEnd = () => finish(false);
    const onTouchCancel = () => finish(true);
    const onClickCapture = (e: MouseEvent) => {
      if (Date.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    sheet.addEventListener("touchstart", onTouchStart, { passive: true });
    sheet.addEventListener("touchmove", onTouchMove, { passive: false });
    sheet.addEventListener("touchend", onTouchEnd, { passive: true });
    sheet.addEventListener("touchcancel", onTouchCancel, { passive: true });
    sheet.addEventListener("click", onClickCapture, true);
    return () => {
      if (dismissTimer) window.clearTimeout(dismissTimer);
      sheet.removeEventListener("touchstart", onTouchStart);
      sheet.removeEventListener("touchmove", onTouchMove);
      sheet.removeEventListener("touchend", onTouchEnd);
      sheet.removeEventListener("touchcancel", onTouchCancel);
      sheet.removeEventListener("click", onClickCapture, true);
    };
  }, [active, sheetRef, scrollSelector]);

  return { dragY, dragging };
}