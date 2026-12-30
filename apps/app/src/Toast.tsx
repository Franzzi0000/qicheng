import { useLayoutEffect, useRef } from "react";
import { animateIn, animateOut, MOTION, prefersReducedMotion, type MotionHandle } from "./motion";

type ToastProps = {
  message: string;
  onDone: () => void;
  hold?: number;
};

/** 统一 Toast：入场轻微上浮，停留后淡出，退场动画结束再卸载。 */
export default function Toast({ message, onDone, hold = MOTION.toastHold }: ToastProps) {
  const textRef = useRef<HTMLSpanElement | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    const enter = animateIn(el, { y: 10, duration: MOTION.base });
    let exit: MotionHandle | null = null;
    const timer = window.setTimeout(() => {
      if (prefersReducedMotion() || !textRef.current) {
        onDoneRef.current();
        return;
      }
      exit = animateOut(textRef.current, {
        y: -4,
        duration: MOTION.fast,
        onComplete: () => onDoneRef.current(),
      });
    }, hold);
    return () => {
      window.clearTimeout(timer);
      enter.cancel();
      exit?.cancel();
    };
  }, [message, hold]);

  return (
    <div className="toast" role="status" aria-live="polite">
      <span ref={textRef} className="toast-text">
        {message}
      </span>
    </div>
  );
}