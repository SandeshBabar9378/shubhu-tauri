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

const MAX_STACK = 24;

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
    return { currentView, stack };
  } catch {
    return emptyState();
  }
}
