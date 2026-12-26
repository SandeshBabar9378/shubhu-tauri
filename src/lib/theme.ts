export const THEME_STORAGE_KEY = "shubhu_theme";

export const THEME_IDS = ["ocean", "aurora", "graphite", "og"] as const;

export type ThemeId = (typeof THEME_IDS)[number];

/** Theme colours offered on phones for the Old / New / Apple layouts. */
export const PHONE_THEME_IDS = ["ocean", "aurora"] as const;

export type PhoneThemeId = (typeof PHONE_THEME_IDS)[number];

/** Fallback colour when a phone leaves OG without a saved Ocean/Aurora pick. */
export const DEFAULT_PHONE_LAYOUT_THEME: PhoneThemeId = "aurora";

/** Desktop default (OG is phone-only). */
export const DEFAULT_THEME: ThemeId = "aurora";

/** Fresh phones open on OG. */
export const DEFAULT_PHONE_THEME: ThemeId = "og";

/** Last non-OG theme, used when OG falls back on laptop. */
export const OG_PREV_THEME_KEY = "shubhu_og_prev_theme";

/** Matches the app's desktop breakpoint (`lg`). */
export const OG_DESKTOP_MEDIA_QUERY = "(min-width: 1024px)";

export function isThemeId(value: string | null | undefined): value is ThemeId {
  return value != null && (THEME_IDS as readonly string[]).includes(value);
}

export function isPhoneThemeId(value: string | null | undefined): value is PhoneThemeId {
  return value != null && (PHONE_THEME_IDS as readonly string[]).includes(value);
}

export function isDesktopViewport(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.matchMedia(OG_DESKTOP_MEDIA_QUERY).matches;
  } catch {
    return false;
  }
}

/** Saved Ocean / Aurora choice to restore when leaving OG on a phone. */
export function getSavedPhoneLayoutTheme(): PhoneThemeId {
  if (typeof window === "undefined") return DEFAULT_PHONE_LAYOUT_THEME;
  try {
    const previous = window.localStorage.getItem(OG_PREV_THEME_KEY);
    if (isPhoneThemeId(previous)) return previous;
  } catch {
    // Storage can be blocked; use the default phone layout colour.
  }
  return DEFAULT_PHONE_LAYOUT_THEME;
}

/**
 * Phone and desktop offer different theme sets:
 * - Phone: OG (default) plus Ocean Glow / Aurora Glow for Old / New / Apple.
 *   Graphite Ivory is desktop-only, so a leftover phone value falls back to Aurora.
 * - Desktop: Ocean / Aurora / Graphite. A stored "og" resolves to the last
 *   desktop theme, or Aurora, while the stored preference stays "og" for phones.
 */
export function resolveThemeForViewport(theme: ThemeId, desktop: boolean): ThemeId {
  if (!desktop) {
    return theme === "graphite" ? DEFAULT_PHONE_LAYOUT_THEME : theme;
  }
  if (theme !== "og") return theme;
  try {
    const previous = window.localStorage.getItem(OG_PREV_THEME_KEY);
    if (previous === "ocean" || previous === "aurora" || previous === "graphite") return previous;
  } catch {
    // Storage can be blocked; use the default theme.
  }
  return DEFAULT_THEME;
}

/** Resolve a stored value (or a missing one) into the theme for this viewport. */
export function resolveStoredTheme(
  stored: string | null | undefined,
  desktop: boolean,
): ThemeId {
  const theme: ThemeId = isThemeId(stored)
    ? stored
    : desktop
      ? DEFAULT_THEME
      : DEFAULT_PHONE_THEME;
  return resolveThemeForViewport(theme, desktop);
}
