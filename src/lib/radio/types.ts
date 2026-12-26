/**
 * Shared radio types. Kept free of runtime imports so both the browser bundle
 * and Node tests can use them.
 */

export type RadioSource = "curated" | "radio-browser";

export interface RadioStation {
  /** Stable id: `curated:<slug>` or `rb:<stationuuid>`. */
  id: string;
  name: string;
  countryCode: string;
  state?: string | null;
  /** Lowercase language keys (e.g. "hindi", "tamil"). */
  languages: string[];
  tags: string[];
  /** Real HTTPS stream URL (may be rewritten to the same-origin proxy on play). */
  streamUrl: string;
  /** Normalised codec: mp3 | aac | aac+ | ogg | opus | hls. */
  codec: string;
  bitrate: number;
  favicon?: string | null;
  homepage?: string | null;
  source: RadioSource;
  /** True for stations in our pre-verified editorial catalog. */
  curated?: boolean;
  /** Official broadcaster stream (e.g. Prasar Bharati / AIR, Radio Mirchi). */
  official?: boolean;
  /** All India Radio / Akashvani station. */
  isAir?: boolean;
  description?: string;
  /** Real Radio Browser community votes/clicks, never invented. */
  votes?: number;
  clickCount?: number;
}

export type RadioFeedbackType = "more" | "less";

export interface RadioPreferences {
  countryCode: string;
  state: string | null;
  preferredLanguages: string[];
  onboardingComplete: boolean;
}

export interface RadioState {
  preferences: RadioPreferences;
  /** Favorites, newest first. */
  favorites: RadioStation[];
  /** Recently played, newest first, deduped, max 20. */
  recentlyPlayed: RadioStation[];
  lastPlayed: RadioStation | null;
  /** stationId -> "more" | "less". One record per station. */
  feedback: Record<string, RadioFeedbackType>;
}

export type RadioEngineStatus =
  | "idle"
  | "connecting"
  | "playing"
  | "paused"
  | "reconnecting"
  | "error";

export type RadioTasteSource = "history" | "languages" | "mixed";

export interface RadioDiscoveryResponse {
  sections: {
    similar: {
      stations: RadioStation[];
      basis: string;
      tasteSource: RadioTasteSource;
      /** Short human reason per station, keyed by station id. */
      reasons: Record<string, string>;
    };
    trending: {
      stations: RadioStation[];
      countryCode: string;
      source: "radio-browser" | "verified-fallback";
    };
    popular: {
      stations: RadioStation[];
    };
    air: {
      stations: RadioStation[];
    };
  };
  meta: {
    generatedAt: number;
    countryCode: string;
    state: string | null;
    languages: string[];
    poolSize: number;
  };
}

export const DEFAULT_RADIO_PREFERENCES: RadioPreferences = {
  countryCode: "IN",
  state: null,
  preferredLanguages: [],
  onboardingComplete: false,
};

export function emptyRadioState(): RadioState {
  return {
    preferences: { ...DEFAULT_RADIO_PREFERENCES, preferredLanguages: [] },
    favorites: [],
    recentlyPlayed: [],
    lastPlayed: null,
    feedback: {},
  };
}
