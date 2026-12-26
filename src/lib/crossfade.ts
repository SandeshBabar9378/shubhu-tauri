/**
 * Shared crossfade preference.
 *
 * Crossfade blends one song into the next at a natural track change: the
 * outgoing song fades out over the last N seconds and the incoming song
 * fades in over its first N seconds. The player renders with a single
 * engine (YouTube iframe or a local <audio>), so this is a smooth
 * fade-out / fade-in transition rather than two songs playing at once —
 * but there is no silence gap and no abrupt cut.
 *
 * Settings (Settings page → Playback):
 *   enabled — master on/off switch. Default off.
 *   seconds — fade length, one of 6 / 8 / 10 / 12 / 14. Default 8.
 *
 * Like `audioQuality.ts`, this module has no React import so non-React
 * callers (the player context) can read the current value. React
 * components subscribe through `useCrossfade`.
 *
 * Storage: `shubhu_crossfade_enabled` ("true"/"false") and
 * `shubhu_crossfade_seconds` ("4".."14"). The older single key
 * `shubhu_crossfade` (a JSON number or `null`, written by an earlier
 * unfinished version) is migrated on first read.
 */

export const CROSSFADE_DURATIONS = [6, 8, 10, 12, 14] as const;
export type CrossfadeDuration = (typeof CROSSFADE_DURATIONS)[number];

export const CROSSFADE_ENABLED_STORAGE_KEY = "shubhu_crossfade_enabled";
export const CROSSFADE_SECONDS_STORAGE_KEY = "shubhu_crossfade_seconds";
export const CROSSFADE_LEGACY_STORAGE_KEY = "shubhu_crossfade";
export const CROSSFADE_EVENT = "shubhu:crossfade";

/** One transition mode at a time: plain playback, a gentle crossfade, or DJ Mix. */
export type TransitionMode = "off" | "crossfade" | "dj";
export type DjStyle = "seamless" | "party-cut" | "club-blend";

export const DJ_STYLES: DjStyle[] = ["seamless", "party-cut", "club-blend"];
export const DJ_MIX_DURATIONS = [8, 12, 16, 20] as const;
export type DjMixDuration = (typeof DJ_MIX_DURATIONS)[number];

export const TRANSITION_MODE_STORAGE_KEY = "shubhu_transition_mode";
/** When DJ Mode was last turned on (ms timestamp). */
export const DJ_MODE_STORAGE_KEY = "shubhu_dj_mode_at";
/**
 * DJ Mode is a temporary choice. A reload within this window (10 minutes)
 * keeps it on; after a longer break the app starts with DJ Mode off.
 */
export const DJ_MODE_MAX_AGE_MS = 10 * 60_000;
export const DJ_STYLE_STORAGE_KEY = "shubhu_dj_style";
export const DJ_SECONDS_STORAGE_KEY = "shubhu_dj_seconds";

export interface CrossfadeSettings {
  /** Back-compat: true whenever any transition (crossfade or DJ) is active. */
  enabled: boolean;
  seconds: CrossfadeDuration;
  mode: TransitionMode;
  djStyle: DjStyle;
  djSeconds: DjMixDuration;
}

export const DEFAULT_CROSSFADE_SETTINGS: CrossfadeSettings = {
  enabled: false,
  seconds: 8,
  mode: "off",
  djStyle: "seamless",
  djSeconds: 12,
};

/** Snaps any number to the closest allowed DJ mix length (ties round up). */
export function normaliseDjSeconds(value: number | null | undefined): DjMixDuration {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return DEFAULT_CROSSFADE_SETTINGS.djSeconds;
  }
  let best: DjMixDuration = DJ_MIX_DURATIONS[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const option of DJ_MIX_DURATIONS) {
    const distance = Math.abs(option - value);
    if (distance <= bestDistance) {
      best = option;
      bestDistance = distance;
    }
  }
  return best;
}

/** True when the saved DJ Mode timestamp is recent enough to restore DJ Mode. */
export function isDjModeStampFresh(
  stamp: string | number | null | undefined,
  now: number = Date.now(),
): boolean {
  const at = typeof stamp === "number" ? stamp : Number(stamp);
  if (!Number.isFinite(at) || at <= 0) return false;
  const age = now - at;
  return age >= 0 && age <= DJ_MODE_MAX_AGE_MS;
}

export function normaliseDjStyle(value: string | null | undefined): DjStyle {
  return value === "party-cut" || value === "club-blend" ? value : "seamless";
}

export interface DjTransitionSpec {
  /** Seconds of fade-out before the track ends (party-cut stays full, then crashes). */
  fadeOutSeconds: number;
  /** Seconds for the incoming track to reach full volume. */
  fadeInSeconds: number;
  /** Seconds skipped at the start of the incoming track (dead intro air). */
  introSkipSeconds: number;
}

/** Concrete timing for a DJ style at the chosen mix length. */
export function getDjTransitionSpec(style: DjStyle, seconds: DjMixDuration): DjTransitionSpec {
  switch (style) {
    case "party-cut":
      // Full energy to the last moment, a fast crash, next track punches in.
      return { fadeOutSeconds: 2.5, fadeInSeconds: 0.6, introSkipSeconds: 3 };
    case "club-blend":
      // Long overlap: outgoing melts slowly, incoming rises underneath.
      return { fadeOutSeconds: seconds, fadeInSeconds: seconds * 0.5, introSkipSeconds: 2 };
    default:
      // Apple-Music-AutoMix-like: smooth equal-power handoff from the top.
      return { fadeOutSeconds: seconds, fadeInSeconds: seconds * 0.75, introSkipSeconds: 0 };
  }
}

/** DJ fade-out gain. `remainingFraction` runs 1 (fade starts) → 0 (track end). */
export function djFadeOutGain(style: DjStyle, remainingFraction: number): number {
  const r = clamp01(remainingFraction);
  switch (style) {
    case "party-cut":
      // Hold full volume, then crash in the final quarter.
      return r > 0.25 ? 1 : (r / 0.25) ** 2;
    case "club-blend":
      return r ** 0.7;
    default:
      // Equal-power style sine curve.
      return Math.sin((r * Math.PI) / 2);
  }
}

/** DJ fade-in gain. `progressFraction` runs 0 (track start) → 1 (full volume). */
export function djFadeInGain(style: DjStyle, progressFraction: number): number {
  const p = clamp01(progressFraction);
  switch (style) {
    case "party-cut":
      // Punch straight in: almost full volume within the first moments.
      return p < 0.3 ? p / 0.3 : 1;
    case "club-blend":
      return p ** 1.5;
    default:
      return Math.sin((p * Math.PI) / 2);
  }
}

/** DJ Mode (single behaviour): play the famous part, then a short fade handoff. */
export const DJ_SEGMENT_SECONDS = 60;
export const DJ_FADE_SECONDS = 3;

/**
 * Where the famous part (hook) starts, heuristically: most pop/party songs
 * land their hook between ~half a minute and a minute in. Short songs just
 * play from the top.
 */
export function getDjSegmentStart(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 75) return 0;
  return Math.min(35, Math.max(12, durationSeconds * 0.18));
}

/** End of the famous-part segment (never past the track end). */
export function getDjSegmentEnd(durationSeconds: number, startSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return startSeconds + DJ_SEGMENT_SECONDS;
  }
  return Math.min(durationSeconds, startSeconds + DJ_SEGMENT_SECONDS);
}

/**
 * What the player should actually do right now, resolved from the mode.
 * Returns null in "off" mode (normal playback, no transitions at all).
 */
export type ActiveTransition =
  | { kind: "crossfade"; fadeOutSeconds: number; fadeInSeconds: number }
  | { kind: "dj"; style: DjStyle; fadeOutSeconds: number; fadeInSeconds: number; introSkipSeconds: number };

export function getActiveTransition(settings: CrossfadeSettings): ActiveTransition | null {
  if (settings.mode === "dj") {
    // One DJ behaviour only: famous part, then a 3s fade-out / 3s fade-in
    // handoff into the next track's famous part. No styles to choose.
    return {
      kind: "dj",
      style: "seamless",
      fadeOutSeconds: DJ_FADE_SECONDS,
      fadeInSeconds: DJ_FADE_SECONDS,
      introSkipSeconds: 0,
    };
  }
  if (settings.mode === "crossfade" || (settings.mode === "off" && settings.enabled)) {
    return {
      kind: "crossfade",
      fadeOutSeconds: settings.seconds,
      fadeInSeconds: settings.seconds,
    };
  }
  return null;
}

/**
 * Fade curve strength. A plain sine dip only reaches ~71% gain halfway
 * through the fade, which is barely audible — a power curve drops much
 * more decisively (halfway ≈ 33% gain), so the user clearly hears the
 * blend. Both directions use the same power so out/in feel symmetric.
 */
export const CROSSFADE_FADE_POWER = 1.6;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Gain while fading out, given the fraction of fade time remaining (1→0). */
export function crossfadeFadeOutGain(remainingFraction: number): number {
  return clamp01(remainingFraction) ** CROSSFADE_FADE_POWER;
}

/** Gain while fading in, given the fraction of fade time elapsed (0→1). */
export function crossfadeFadeInGain(progressFraction: number): number {
  return clamp01(progressFraction) ** CROSSFADE_FADE_POWER;
}

type Listener = (settings: CrossfadeSettings) => void;

const listeners = new Set<Listener>();
let activeSettings: CrossfadeSettings | null = null;
let eventsBound = false;
let hydrated = false;

/** Snaps any number to the closest allowed duration (ties round up). */
export function normaliseCrossfadeSeconds(
  value: number | null | undefined,
): CrossfadeDuration {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return DEFAULT_CROSSFADE_SETTINGS.seconds;
  }
  let best: CrossfadeDuration = CROSSFADE_DURATIONS[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const option of CROSSFADE_DURATIONS) {
    const distance = Math.abs(option - value);
    // `<=` makes an exact tie (e.g. 5 between 4 and 6) pick the longer fade.
    if (distance <= bestDistance) {
      best = option;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Parses the legacy `shubhu_crossfade` value. It held either `null`
 * (crossfade off) or a bare number like `"8"` / `"8.5"`. Anything
 * unrecognised means "never set".
 */
export function parseLegacyCrossfade(
  raw: string | null | undefined,
): CrossfadeSettings | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (raw === "null") return { ...DEFAULT_CROSSFADE_SETTINGS };
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return {
    ...DEFAULT_CROSSFADE_SETTINGS,
    enabled: true,
    seconds: normaliseCrossfadeSeconds(parsed),
    mode: "crossfade" as TransitionMode,
  };
}

export function markCrossfadeHydrated(): void {
  if (hydrated) return;
  hydrated = true;
  syncFromStorage();
}

function readStoredSettings(): CrossfadeSettings {
  if (typeof window === "undefined" || !hydrated) return DEFAULT_CROSSFADE_SETTINGS;
  try {
    const enabledRaw = window.localStorage.getItem(CROSSFADE_ENABLED_STORAGE_KEY);
    const secondsRaw = window.localStorage.getItem(CROSSFADE_SECONDS_STORAGE_KEY);
    const modeRaw = window.localStorage.getItem(TRANSITION_MODE_STORAGE_KEY);
    const djStyleRaw = window.localStorage.getItem(DJ_STYLE_STORAGE_KEY);
    const djSecondsRaw = window.localStorage.getItem(DJ_SECONDS_STORAGE_KEY);
    if (
      enabledRaw !== null ||
      secondsRaw !== null ||
      modeRaw !== null ||
      djStyleRaw !== null ||
      djSecondsRaw !== null
    ) {
      let mode: TransitionMode =
        modeRaw === "dj" || modeRaw === "crossfade" || modeRaw === "off"
          ? modeRaw
          : enabledRaw === "true"
            ? "crossfade"
            : "off";
      // DJ Mode only survives a quick reload. After a long break (10 min) it
      // falls back to the default, while the DJ style/length stay saved.
      if (
        mode === "dj" &&
        !isDjModeStampFresh(window.localStorage.getItem(DJ_MODE_STORAGE_KEY))
      ) {
        mode = "off";
      }
      return {
        enabled: mode !== "off",
        seconds: normaliseCrossfadeSeconds(
          secondsRaw !== null ? Number(secondsRaw) : undefined,
        ),
        mode,
        djStyle: normaliseDjStyle(djStyleRaw),
        djSeconds: normaliseDjSeconds(
          djSecondsRaw !== null ? Number(djSecondsRaw) : undefined,
        ),
      };
    }
    // First run after the settings became two keys: migrate the legacy key.
    const legacy = parseLegacyCrossfade(
      window.localStorage.getItem(CROSSFADE_LEGACY_STORAGE_KEY),
    );
    if (legacy) return legacy;
  } catch {
    // Fall through to defaults; storage can be unavailable.
  }
  return DEFAULT_CROSSFADE_SETTINGS;
}

function applySettings(next: CrossfadeSettings) {
  activeSettings = next;
  listeners.forEach((listener) => listener(next));
}

function syncFromStorage() {
  applySettings(readStoredSettings());
}

function onStorage(event: StorageEvent) {
  if (
    event.key !== CROSSFADE_ENABLED_STORAGE_KEY &&
    event.key !== CROSSFADE_SECONDS_STORAGE_KEY &&
    event.key !== CROSSFADE_LEGACY_STORAGE_KEY &&
    event.key !== TRANSITION_MODE_STORAGE_KEY &&
    event.key !== DJ_STYLE_STORAGE_KEY &&
    event.key !== DJ_SECONDS_STORAGE_KEY &&
    event.key !== DJ_MODE_STORAGE_KEY
  ) {
    return;
  }
  syncFromStorage();
}

function onCustomEvent() {
  syncFromStorage();
}

function bindWindowEvents() {
  if (eventsBound || typeof window === "undefined") return;
  window.addEventListener("storage", onStorage);
  window.addEventListener(CROSSFADE_EVENT, onCustomEvent);
  eventsBound = true;
}

/** Current settings for non-React callers, available before the first render. */
export function getActiveCrossfade(): CrossfadeSettings {
  if (!hydrated) return DEFAULT_CROSSFADE_SETTINGS;
  if (activeSettings === null) activeSettings = readStoredSettings();
  return activeSettings;
}

export function subscribeCrossfade(listener: Listener): () => void {
  listeners.add(listener);
  bindWindowEvents();
  return () => {
    listeners.delete(listener);
  };
}

function persistSettings(next: CrossfadeSettings) {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(CROSSFADE_ENABLED_STORAGE_KEY, next.mode === "crossfade" ? "true" : "false");
      window.localStorage.setItem(CROSSFADE_SECONDS_STORAGE_KEY, String(next.seconds));
      window.localStorage.setItem(TRANSITION_MODE_STORAGE_KEY, next.mode);
      window.localStorage.setItem(DJ_STYLE_STORAGE_KEY, next.djStyle);
      window.localStorage.setItem(DJ_SECONDS_STORAGE_KEY, String(next.djSeconds));
      if (next.mode === "dj") {
        window.localStorage.setItem(DJ_MODE_STORAGE_KEY, String(Date.now()));
      } else {
        window.localStorage.removeItem(DJ_MODE_STORAGE_KEY);
      }
      // The legacy key is now redundant; clear it so another tab still on the
      // old build cannot resurrect it.
      window.localStorage.removeItem(CROSSFADE_LEGACY_STORAGE_KEY);
    }
  } catch {
    // Storage can be unavailable; the in-memory value still updates below.
  }

  if (typeof window !== "undefined") {
    // The subscription handler applies the change synchronously so the
    // player picks it up without a reload.
    window.dispatchEvent(new CustomEvent(CROSSFADE_EVENT, { detail: next }));
  } else {
    applySettings(next);
  }
}

/**
 * Updates crossfade. Enabling it (or setting a duration while a mode is off)
 * switches the mode to "crossfade" — DJ Mix turns off automatically, so the
 * they can never be active together. `enabled:false` turns everything off.
 */
export function setActiveCrossfade(
  partial: Partial<CrossfadeSettings> & { enabled?: boolean },
): void {
  hydrated = true;
  const current = getActiveCrossfade();
  let mode: TransitionMode = current.mode;
  if (partial.mode !== undefined) mode = partial.mode;
  else if (partial.enabled === true) mode = "crossfade";
  else if (partial.enabled === false) mode = "off";
  else if (partial.seconds !== undefined && mode === "off") mode = "crossfade";

  const next: CrossfadeSettings = {
    enabled: mode !== "off",
    seconds: normaliseCrossfadeSeconds(
      partial.seconds !== undefined ? partial.seconds : current.seconds,
    ),
    mode,
    djStyle: normaliseDjStyle(partial.djStyle !== undefined ? partial.djStyle : current.djStyle),
    djSeconds: normaliseDjSeconds(
      partial.djSeconds !== undefined ? partial.djSeconds : current.djSeconds,
    ),
  };
  persistSettings(next);
}

/**
 * Updates DJ Mix. Enabling it switches the mode to "dj" (crossfade turns off
 * automatically); disabling turns every transition off.
 */
export function setActiveDjMix(partial: {
  enabled?: boolean;
  style?: DjStyle;
  seconds?: number;
}): void {
  hydrated = true;
  const current = getActiveCrossfade();
  const mode: TransitionMode =
    partial.enabled === true
      ? "dj"
      : partial.enabled === false
        ? "off"
        : partial.style !== undefined || partial.seconds !== undefined
          ? current.mode === "off"
            ? "dj"
            : current.mode
          : current.mode;
  const next: CrossfadeSettings = {
    ...current,
    enabled: mode !== "off",
    mode,
    djStyle: normaliseDjStyle(partial.style !== undefined ? partial.style : current.djStyle),
    djSeconds: normaliseDjSeconds(
      partial.seconds !== undefined ? partial.seconds : current.djSeconds,
    ),
  };
  persistSettings(next);
}

/** Switches the whole transition mode in one call (Settings segmented control). */
export function setTransitionMode(mode: TransitionMode): void {
  if (mode === "dj") setActiveDjMix({ enabled: true });
  else if (mode === "crossfade") setActiveCrossfade({ enabled: true });
  else setActiveCrossfade({ enabled: false });
}
