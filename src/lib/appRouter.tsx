"use client";

import { forwardRef, useMemo, useSyncExternalStore } from "react";
import NextLink from "next/link";
import { usePathname as useNextPathname, useRouter as useNextRouter } from "next/navigation";
import { enterRoute, leaveRoute, routeContext, ROUTE_NAV_KEY, SHELL_NAV_STORAGE_KEY, type RouteNavState } from "./shellNavigation";
import { isBundledShell } from "./offlineRuntime";

const detailPath = /^\/(?:settings(?:[/?#]|$)|(?:album|artist|mix|playlist|podcast|replay|u|p)\/[^/?#]+)/;
const listeners = new Set<() => void>();
let routeMemory: RouteNavState | null = null;
function actualPath() {
  return getVirtualHref() || (window.location.pathname === "/index.html" ? "/" : window.location.pathname + window.location.search);
}
export function getRouteMemory(): RouteNavState {
  if (routeMemory) return routeMemory;
  if (typeof window === "undefined") return { paths: ["/"] };
  let raw: string | null = null;
  try { raw = window.sessionStorage.getItem(ROUTE_NAV_KEY); } catch {}
  routeMemory = routeContext(raw, actualPath());
  return routeMemory;
}
function storeRoute(state: RouteNavState) {
  routeMemory = state;
  try { window.sessionStorage.setItem(ROUTE_NAV_KEY, JSON.stringify(state)); } catch {}
}
export function resetRouteContext() { storeRoute({ paths: ["/"] }); }
export function routeFrames(): string[] { return getRouteMemory().paths.slice(1); }
export function restoreBundledRoute() {
  if (!isBundledShell() || !["/", "/index.html"].includes(window.location.pathname)) return;
  const paths = getRouteMemory().paths;
  const href = paths[paths.length - 1] || "/";
  if (href === "/" || detailPath.test(href)) writeVirtual(href, true);
}
export function ensureBundledBackAnchor() {
  if (!isBundledShell() || !["/", "/index.html"].includes(window.location.pathname)) return;
  const state = window.history.state || {};
  if (state.__shubhuBackAnchor) return;
  window.history.pushState({ ...state, __shubhuBackAnchor: true }, "", window.location.href);
}


function getVirtualHref(): string {
  if (!isBundledShell() || !["/", "/index.html"].includes(window.location.pathname)) return "";
  const href = window.location.hash.slice(1);
  return detailPath.test(href) ? href : "";
}

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  if (!isBundledShell()) return () => {};
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  window.addEventListener("hashchange", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
    window.removeEventListener("hashchange", listener);
  };
}

function getServerHref() {
  return "";
}

function writeVirtual(href: string, replace: boolean) {
  const state = window.history.state || {};
  const depth = Number(state.__shubhuDepth) || 0;
  const url = href === "/" ? "/" : "/#" + href;
  if (window.location.pathname + window.location.search + window.location.hash === url) { notify(); return; }
  const next = { ...state, __shubhuDepth: depth + (replace ? 0 : 1) };
  if (replace) window.history.replaceState(next, "", url);
  else window.history.pushState(next, "", url);
  notify();
}

export function usePathname(): string {
  const pathname = useNextPathname();
  const virtual = useSyncExternalStore(subscribe, getVirtualHref, getServerHref);
  return virtual ? virtual.split(/[?#]/, 1)[0] : pathname || "/";
}

export function useRouter() {
  const next = useNextRouter();
  return useMemo(() => {
    const write = (href: string, replace: boolean, options?: Parameters<typeof next.push>[1]) => {
      const method = replace ? next.replace : next.push;
      if (isBundledShell()) {
        const onHome = ["/", "/index.html"].includes(window.location.pathname);
        if (detailPath.test(href)) {
          if (onHome) writeVirtual(href, replace);
          else method("/#" + href, options);
          return;
        }
        if (href === "/" && getVirtualHref()) { writeVirtual(href, replace); return; }
      }
      method(href, options);
    };
    const navigate = (href: string, replace: boolean, options?: Parameters<typeof next.push>[1]) => {
      if (!href.startsWith("/") || href.startsWith("//")) { write(href, replace, options); return; }
      if (href.split(/[?#]/)[0] === "/settings") {
        try { window.sessionStorage.setItem(SHELL_NAV_STORAGE_KEY, JSON.stringify({ currentView: "home", stack: [] })); } catch {}
      }
      storeRoute(enterRoute(getRouteMemory(), href, replace));
      write(href, replace, options);
    };
    return {
      ...next,
      push: (href: string, options?: Parameters<typeof next.push>[1]) => navigate(href, false, options),
      replace: (href: string, options?: Parameters<typeof next.replace>[1]) => navigate(href, true, options),
      back() {
        const state = leaveRoute(getRouteMemory());
        storeRoute(state);
        write(state.paths[state.paths.length - 1] || "/", true, { scroll: false });
      },
    };
  }, [next]);
}

type LinkProps = React.ComponentPropsWithoutRef<typeof NextLink>;
export type LinkHref = LinkProps["href"];

const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link(
  { href, onClick, replace, scroll, ...props },
  ref,
) {
  const router = useRouter();
  return (
    <NextLink
      {...props}
      href={href}
      ref={ref}
      replace={replace}
      scroll={scroll}
      prefetch={process.env.NEXT_PUBLIC_SHUBHU_BUNDLED === "1" ? false : props.prefetch}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || props.download ||
            event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
            (props.target && props.target !== "_self")) return;
        const target = new URL(event.currentTarget.href);
        if (target.host !== window.location.host || target.protocol !== window.location.protocol) return;
        const path = target.pathname + target.search + target.hash;
        if (path.startsWith("/api/") || (target.pathname === window.location.pathname && target.hash && !detailPath.test(target.hash.slice(1)))) return;
        event.preventDefault();
        if (replace) router.replace(path, { scroll });
        else router.push(path, { scroll });
      }}
    />
  );
});

export default Link;
