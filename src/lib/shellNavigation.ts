/**
 * Shell navigation memory.
 *
 * The app has two kinds of screens:
 *  - shell views (Home / Search / Library / Liked / Recent / Downloads / a local
 *    playlist) that all live on `/` and are held in React state, and
 *  - routed detail pages (`/playlist/[id]`, `/album/[id]`, `/artist/[id]`).
 *
 * This module is the single, pure source of truth for "where did the user come
 * from?". It keeps a small stack for shell views so every Back control can
 * return to the exact opener instead of a hard-coded Library/Home. The state is
 * serialised to sessionStorage by AppShell so a refresh on a detail route does
 * not forget the origin either.
 */

export const SHELL_NAV_STORAGE_KEY = "shubhu_shell_nav_v1";
export const DETAIL_FROM_SHELL_KEY = "shubhu_detail_from_shell_v1";
export const DEFAULT_SHELL_VIEW = "home";
export const DOWNLOADS_DEEP_LINK = "/?view=downloads";
export const OPEN_DOWNLOADS_EVENT = "shubhu:open-downloads";

/** A deep link is a one-shot shell navigation, not a persistent route. */
export function consumeDownloadsHref(pathname: string, search: string, hash = ""): string | null {
  if (pathname !== "/" && pathname !== "/index.html") return null;
  const params = new URLSearchParams(search);
  if (params.get("view") !== "downloads") return null;
  params.delete("view");
  const remaining = params.toString();
  return pathname + (remaining ? "?" + remaining : "") + hash;
}

/** Prefer the mounted shell (no playback/download restart). If the shell is
 * not ready, the URL itself carries the request across a cold navigation. */
export function requestDownloadsOpen(target: Pick<Window, "dispatchEvent" | "location">): void {
  if (target.dispatchEvent(new Event(OPEN_DOWNLOADS_EVENT, { cancelable: true }))) {
    target.location.assign(DOWNLOADS_DEEP_LINK);
  }
}

const MAX_STACK = 24;
export const MAIN_SHELL_VIEWS = new Set(["home", "search", "library", "radio", "podcasts", "settings"]);
export function isMainShellView(view: string): boolean { return MAIN_SHELL_VIEWS.has(view); }


export interface ShellNavState {
  currentView: string;
  stack: string[];
}

function emptyState(): ShellNavState {
  return { currentView: DEFAULT_SHELL_VIEW, stack: [] };
}

/** Human label for a shell view. Local playlists are `playlist:<id>`. */
export function viewLabel(view: string): string {
  if (view.startsWith("playlist:")) return "Playlist";
  if (view.startsWith("offline:")) return "Collection";
  if (view.startsWith("folder:")) return "Folder";
  switch (view) {
    case "home":
      return "Home";
    case "search":
      return "Search";
    case "library":
      return "Library";
    case "liked":
      return "Liked Songs";
    case "recent":
      return "Recently Played";
    case "downloads":
      return "Downloads";
    case "podcasts":
      return "Podcasts";
    case "radio":
      return "Radio";
    default:
      return "Home";
  }
}

/** Remember the screen we are leaving, then enter `nextView`. */
export function pushView(state: ShellNavState, nextView: string): ShellNavState {
  if (isMainShellView(nextView)) {
    const stack = nextView === DEFAULT_SHELL_VIEW ? [] : [DEFAULT_SHELL_VIEW];
    if (nextView === state.currentView && state.stack.join() === stack.join()) return state;
    return { currentView: nextView, stack };
  }
  if (nextView === state.currentView) return state;
  return {
    currentView: nextView,
    stack: [...state.stack, state.currentView].slice(-MAX_STACK),
  };
}

/** Leave the current screen and restore the one that opened it. */
export function popView(state: ShellNavState): ShellNavState {
  if (state.stack.length === 0) return emptyState();
  return {
    currentView: state.stack[state.stack.length - 1],
    stack: state.stack.slice(0, -1),
  };
}

/** Where a shell Back button lands: the stack top, or Home as the app root. */
export function getBackTarget(state: ShellNavState): string {
  return state.stack.length > 0 ? state.stack[state.stack.length - 1] : DEFAULT_SHELL_VIEW;
}

export function getBackLabel(state: ShellNavState): string {
  return `Back to ${viewLabel(getBackTarget(state))}`;
}

/** Validate untrusted sessionStorage before it drives UI state. */
export function parseShellNav(raw: string | null): ShellNavState {
  if (!raw) return emptyState();
  try {
    const parsed = JSON.parse(raw) as { currentView?: unknown; stack?: unknown };
    const currentView =
      typeof parsed.currentView === "string" && parsed.currentView.length > 0
        ? parsed.currentView
        : DEFAULT_SHELL_VIEW;
    const stack = Array.isArray(parsed.stack)
      ? parsed.stack
          .filter((view): view is string => typeof view === "string" && view.length > 0)
          .slice(-MAX_STACK)
      : [];
    if (isMainShellView(currentView)) return { currentView, stack: currentView === DEFAULT_SHELL_VIEW ? [] : [DEFAULT_SHELL_VIEW] };
    const lastMain = stack.reduce((last, view, index) => isMainShellView(view) ? index : last, -1);
    const tail = lastMain < 0 ? stack : stack.slice(lastMain);
    return { currentView, stack: [DEFAULT_SHELL_VIEW, ...tail.filter(view => view !== DEFAULT_SHELL_VIEW)].slice(-MAX_STACK) };
  } catch {
    return emptyState();
  }
}

/** Path stack for routed screens, separate from main shell tabs. */
export interface RouteNavState { paths: string[] }
export const ROUTE_NAV_KEY = "shubhu_route_context_v2";
export function routeContext(raw: string | null, current: string): RouteNavState {
  try {
    const paths = JSON.parse(raw || "null")?.paths;
    if (Array.isArray(paths) && paths.length && paths[0] === "/" && paths[paths.length - 1] === current && paths.every(p => typeof p === "string" && p.startsWith("/") && !p.startsWith("//"))) return { paths: paths.slice(-MAX_STACK) };
  } catch { /* Fresh deep link */ }
  return { paths: ["/", ...(current !== "/" ? [current] : [])] };
}
export function enterRoute(state: RouteNavState, href: string, replace = false): RouteNavState {
  if (href === "/" || href.split(/[?#]/)[0] === "/settings") return { paths: href === "/" ? ["/"] : ["/", href] };
  if (state.paths[state.paths.length - 1] === href) return state;
  const paths = replace && state.paths.length > 1 ? state.paths.slice(0, -1) : state.paths;
  return { paths: ["/", ...[...paths.filter((p, i) => i > 0 || p !== "/"), href].slice(-(MAX_STACK - 1))] };
}
export function leaveRoute(state: RouteNavState): RouteNavState {
  return { paths: state.paths.length > 1 ? state.paths.slice(0, -1) : ["/"] };
}
