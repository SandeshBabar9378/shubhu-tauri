"use client";

/**
 * Router shim for the bundled Tauri shell.
 *
 * The offline build is a static export with a single `/` document. Tauri's
 * asset protocol has no SPA fallback, so detail routes (/album/:id,
 * /playlist/:id, /settings, ...) cannot be real filesystem routes. On the web
 * this module is a pass-through to Next's router. Inside the Tauri shell it
 * keeps a virtual path stack in memory + history.state so the exact same
 * `useRouter().push(...)`, `usePathname()` and `<Link href>` calls work and
 * Android's back button walks browser history naturally.
 */

import React, { useSyncExternalStore } from "react";
import {
  usePathname as useNextPathname,
  useRouter as useNextRouter,
} from "next/navigation";
import type { NavigateOptions, PrefetchOptions } from "next/dist/shared/lib/app-router-context.shared-runtime";
import NextLink from "next/link";
import { isTauriShell } from "@/lib/offlineRuntime";

interface VirtualHistoryState {
  __shubhuPath?: string;
  __shubhuDepth?: number;
}

const ROUTE_EVENT = "shubhu:routechange";
const listeners = new Set<() => void>();

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalisePath(raw: string): string {
  if (!raw) return "/";
  let path = raw;
  if (/^https?:\/\//i.test(path)) {
    try {
      const url = new URL(path);
      path = url.pathname + url.search + url.hash;
    } catch {
      /* keep raw */
    }
  }
  if (!path.startsWith("/")) path = `/${path}`;
  // Static export files land on /index.html in the asset protocol.
  if (path === "/index.html") return "/";
  if (path === "/settings.html" || path.startsWith("/settings.html?")) {
    return `/settings${path.slice("/settings.html".length)}`;
  }
  if (path.length > 1 && path.endsWith("/")) path = path.replace(/\/+$/, "") || "/";
  return path;
}

function currentBasePath(): string {
  if (typeof window === "undefined") return "/";
  const state = (window.history.state || {}) as VirtualHistoryState;
  if (typeof state.__shubhuPath === "string") return state.__shubhuPath;
  return normalisePath(window.location.pathname || "/");
}

let virtualPath = "/";
let virtualInitialised = false;

function initVirtualHistory() {
  if (virtualInitialised || typeof window === "undefined") return;
  virtualInitialised = true;
  const base = currentBasePath();
  virtualPath = base;
  try {
    const state = { ...(window.history.state || {}), __shubhuPath: base, __shubhuDepth: 0 };
    window.history.replaceState(state, "");
  } catch {
    /* ignore */
  }
  window.addEventListener("popstate", () => {
    const next = currentBasePath();
    if (next !== virtualPath) {
      virtualPath = next;
      notify();
    }
  });
}

function notify() {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      /* isolate */
    }
  });
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent(ROUTE_EVENT, { detail: { path: virtualPath } }));
    } catch {
      /* ignore */
    }
  }
}

function setVirtualPath(nextRaw: string, mode: "push" | "replace") {
  initVirtualHistory();
  const next = normalisePath(nextRaw);
  const state = (window.history.state || {}) as VirtualHistoryState;
  const depth = typeof state.__shubhuDepth === "number" ? state.__shubhuDepth : 0;
  const nextState: VirtualHistoryState = {
    ...state,
    __shubhuPath: next,
    __shubhuDepth: mode === "push" ? depth + 1 : depth,
  };
  try {
    if (mode === "push") window.history.pushState(nextState, "", window.location.href);
    else window.history.replaceState(nextState, "", window.location.href);
  } catch {
    /* state is still updated in memory below */
  }
  if (next !== virtualPath) {
    virtualPath = next;
    notify();
  }
}

function subscribeVirtual(listener: () => void): () => void {
  initVirtualHistory();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getVirtualPath(): string {
  initVirtualHistory();
  return virtualPath;
}

function formatHref(href: string | { pathname?: string | null; query?: Record<string, unknown> | string | null; hash?: string | null }): string {
  if (typeof href === "string") return href;
  let out = href.pathname || "/";
  if (href.query) {
    if (typeof href.query === "string") {
      if (href.query) out += `?${href.query.replace(/^\?/, "")}`;
    } else {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(href.query)) {
        if (value === undefined || value === null) continue;
        params.set(key, String(value));
      }
      const q = params.toString();
      if (q) out += `?${q}`;
    }
  }
  if (href.hash) out += href.hash.startsWith("#") ? href.hash : `#${href.hash}`;
  return out;
}

type LinkHref = React.ComponentProps<typeof NextLink>["href"];

export function usePathname(): string {
  const nextPathname = useNextPathname();
  const virtual = useSyncExternalStore(subscribeVirtual, getVirtualPath, () => "/");
  if (isTauriShell()) return virtual;
  return nextPathname || "/";
}

export function useRouter() {
  const nextRouter = useNextRouter();
  const tauri = isTauriShell();

  if (!tauri) {
    return {
      push: (href: string, options?: NavigateOptions) => nextRouter.push(href, options),
      replace: (href: string, options?: NavigateOptions) => nextRouter.replace(href, options),
      back: () => nextRouter.back(),
      forward: () => nextRouter.forward(),
      refresh: () => nextRouter.refresh(),
      prefetch: (href: string, options?: PrefetchOptions) => nextRouter.prefetch(href, options),
    };
  }

  return {
    push(href: string, _options?: NavigateOptions) {
      setVirtualPath(String(href), "push");
    },
    replace(href: string, _options?: NavigateOptions) {
      setVirtualPath(String(href), "replace");
    },
    back() {
      const state = (typeof window !== "undefined" ? window.history.state : null) as VirtualHistoryState | null;
      const depth = typeof state?.__shubhuDepth === "number" ? state.__shubhuDepth : 0;
      if (depth > 0) {
        window.history.back();
      } else {
        setVirtualPath("/", "replace");
      }
    },
    forward() {
      window.history.forward();
    },
    refresh() {
      notify();
    },
    prefetch(_href: string, _options?: PrefetchOptions) {
      /* static routes need no prefetch */
    },
  };
}

interface ShimLinkProps extends Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  href: LinkHref;
  children?: React.ReactNode;
  prefetch?: boolean | null;
  replace?: boolean;
  scroll?: boolean;
  shallow?: boolean;
  passHref?: boolean;
  legacyBehavior?: boolean;
  locale?: string | false;
  onClick?: React.MouseEventHandler<HTMLAnchorElement>;
}

const Link = React.forwardRef<HTMLAnchorElement, ShimLinkProps>(function Link(
  { href, onClick, replace, prefetch: _prefetch, scroll: _scroll, shallow: _shallow, passHref: _passHref, legacyBehavior: _legacy, locale: _locale, ...rest },
  ref,
) {
  const tauri = isTauriShell();
  const router = useRouter();
  const formatted = typeof href === "string" ? href : formatHref(href as Parameters<typeof formatHref>[0]);

  if (!tauri) {
    return (
      <NextLink ref={ref} href={href} replace={replace} onClick={onClick} {...rest}>
        {rest.children as React.ReactNode}
      </NextLink>
    );
  }

  const handleClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (rest.target && rest.target !== "_self") return;
    // External links keep browser behavior.
    if (/^(https?:)?\/\//i.test(formatted) || formatted.startsWith("mailto:") || formatted.startsWith("tel:")) {
      return;
    }
    event.preventDefault();
    if (replace) router.replace(formatted);
    else router.push(formatted);
  };

  return <a ref={ref} href={formatted} onClick={handleClick} {...rest} />;
});

export default Link;
export type { LinkHref };
