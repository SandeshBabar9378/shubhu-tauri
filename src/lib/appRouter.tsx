"use client";

import { forwardRef, useMemo, useSyncExternalStore } from "react";
import NextLink from "next/link";
import { usePathname as useNextPathname, useRouter as useNextRouter } from "next/navigation";
import { isBundledShell } from "./offlineRuntime";

const detailPath = /^\/(?:album|artist|mix|playlist|podcast|replay|u|p)\/[^/?#]+/;
const listeners = new Set<() => void>();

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
  if (window.location.pathname + window.location.search + window.location.hash === url) return;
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
    const navigate = (href: string, replace: boolean, options?: Parameters<typeof next.push>[1]) => {
      const method = replace ? next.replace : next.push;
      if (isBundledShell()) {
        const onHome = ["/", "/index.html"].includes(window.location.pathname);
        if (detailPath.test(href)) {
          if (onHome) writeVirtual(href, replace);
          else method("/#" + href, options);
          return;
        }
        if (href === "/" && getVirtualHref()) {
          writeVirtual(href, replace);
          return;
        }
      }
      method(href, options);
    };
    return {
      ...next,
      push: (href: string, options?: Parameters<typeof next.push>[1]) => navigate(href, false, options),
      replace: (href: string, options?: Parameters<typeof next.replace>[1]) => navigate(href, true, options),
      back() {
        if (getVirtualHref() && !window.history.state?.__shubhuDepth) {
          writeVirtual("/", true);
        } else {
          next.back();
        }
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
        if (!isBundledShell() || event.defaultPrevented || props.download ||
            event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
            (props.target && props.target !== "_self")) return;
        const target = new URL(event.currentTarget.href);
        if (target.host !== window.location.host || target.protocol !== window.location.protocol) return;
        const path = target.pathname + target.search + target.hash;
        if (!detailPath.test(path) && !(path === "/" && getVirtualHref())) return;
        event.preventDefault();
        if (replace) router.replace(path, { scroll });
        else router.push(path, { scroll });
      }}
    />
  );
});

export default Link;
