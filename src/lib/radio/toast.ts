"use client";

/**
 * Imperative, singleton toast for radio interactions (feedback, favorites).
 *
 * It lives directly on <body> with inline styles so it works from any radio
 * surface (full-screen player, footer, station lists on the Radio page) without
 * mounting a host component in several places. Repeated calls replace the text
 * and restart the ~3s timer instead of stacking duplicate toasts.
 */

const TOAST_ID = "shubhu-radio-toast";
const VISIBLE_MS = 3000;
const FADE_MS = 200;

let hideTimer: ReturnType<typeof setTimeout> | null = null;
let removeTimer: ReturnType<typeof setTimeout> | null = null;

function createToastElement(): HTMLDivElement {
  const el = document.createElement("div");
  el.id = TOAST_ID;
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.style.cssText = [
    "position:fixed",
    "left:50%",
    "bottom:calc(104px + env(safe-area-inset-bottom, 0px))",
    "z-index:95",
    "display:flex",
    "align-items:center",
    "justify-content:center",
    "gap:8px",
    "max-width:calc(100vw - 32px)",
    "padding:10px 18px",
    "border-radius:999px",
    "border:1px solid rgba(255,255,255,0.14)",
    "background:rgba(18,18,22,0.94)",
    "color:#ffffff",
    "font-size:13px",
    "font-weight:600",
    "line-height:1.25",
    "letter-spacing:0.005em",
    "text-align:center",
    "box-shadow:0 14px 44px rgba(0,0,0,0.55)",
    "backdrop-filter:blur(16px)",
    "-webkit-backdrop-filter:blur(16px)",
    "pointer-events:none",
    "opacity:0",
    "transform:translate(-50%, 8px)",
    "transition:opacity 180ms ease, transform 180ms ease",
  ].join(";");
  return el;
}

export function emitRadioToast(text: string): void {
  if (typeof document === "undefined" || !text) return;

  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  if (removeTimer) {
    clearTimeout(removeTimer);
    removeTimer = null;
  }

  let el = document.getElementById(TOAST_ID) as HTMLDivElement | null;
  const isNew = !el;
  if (!el) {
    el = createToastElement();
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.style.opacity = "1";
  el.style.transform = "translate(-50%, 0)";

  // Let a brand-new node paint its hidden state first so it slides in.
  if (isNew) {
    el.style.opacity = "0";
    el.style.transform = "translate(-50%, 8px)";
    const node = el;
    requestAnimationFrame(() => {
      node.style.opacity = "1";
      node.style.transform = "translate(-50%, 0)";
    });
  }

  hideTimer = setTimeout(() => {
    hideTimer = null;
    const node = document.getElementById(TOAST_ID) as HTMLDivElement | null;
    if (!node) return;
    node.style.opacity = "0";
    node.style.transform = "translate(-50%, 8px)";
    removeTimer = setTimeout(() => {
      removeTimer = null;
      document.getElementById(TOAST_ID)?.remove();
    }, FADE_MS);
  }, VISIBLE_MS);
}
