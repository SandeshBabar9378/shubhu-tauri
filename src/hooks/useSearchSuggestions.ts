"use client";

import { useEffect, useRef, useState } from "react";
import { getActivePodcastsEnabled } from "@/lib/podcastSettings";
import { getActiveRadioEnabled, getActiveRadioSearchEnabled } from "@/lib/radioSettings";
import { isDesktopViewport } from "@/lib/theme";
import { resolveAssetUrl } from "@/lib/offlineRuntime";

export type SuggestionType = "song" | "artist" | "playlist" | "podcast" | "podcaster" | "radio";

export interface SearchSuggestion {
  type: SuggestionType;
  id: string;
  title: string;
  subtitle: string;
  cover: string;
}

interface UseSearchSuggestionsResult {
  items: SearchSuggestion[];
  loading: boolean;
}

interface SuggestionState {
  key: string;
  items: SearchSuggestion[];
  loading: boolean;
}

const MIN_QUERY_LENGTH = 2;
const DEBOUNCE_MS = 275;
const CACHE_MAX = 30;
const SUGGESTION_TYPES: readonly SuggestionType[] = [
  "song",
  "artist",
  "playlist",
  "podcast",
  "podcaster",
  "radio",
];

function isSuggestion(value: unknown): value is SearchSuggestion {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.type === "string" &&
    (SUGGESTION_TYPES as readonly string[]).includes(item.type) &&
    typeof item.id === "string" &&
    item.id.length > 0 &&
    typeof item.title === "string" &&
    item.title.length > 0 &&
    typeof item.subtitle === "string" &&
    typeof item.cover === "string"
  );
}

interface RadioStationSuggestion {
  id?: unknown;
  name?: unknown;
  countryCode?: unknown;
  languages?: unknown;
  favicon?: unknown;
}

function toRadioSuggestion(value: unknown): SearchSuggestion | null {
  if (typeof value !== "object" || value === null) return null;
  const station = value as RadioStationSuggestion;
  if (typeof station.id !== "string" || typeof station.name !== "string") return null;
  const name = station.name.trim();
  if (!name) return null;
  const region = typeof station.countryCode === "string" ? station.countryCode : "";
  const language = Array.isArray(station.languages) && typeof station.languages[0] === "string"
    ? station.languages[0]
    : "";
  // Station favicons live on arbitrary hosts; proxy them through /api/image so
  // next/image in the suggestion row never rejects an unconfigured hostname.
  const favicon = typeof station.favicon === "string" ? station.favicon.trim() : "";
  const cover = /^https?:\/\//i.test(favicon)
    ? resolveAssetUrl(`/api/radio/favicon?url=${encodeURIComponent(favicon)}`)
    : "";
  return {
    type: "radio",
    id: station.id,
    title: name,
    subtitle: [region, language].filter(Boolean).join(" • ") || "Radio station",
    cover,
  };
}

/**
 * Phone-only preference (Radio in search) and laptop preference (Radio switch)
 * decide together whether radio stations may appear in suggestions.
 */
function isRadioShownInSearch(): boolean {
  return isDesktopViewport() ? getActiveRadioEnabled() : getActiveRadioSearchEnabled();
}

/**
 * Debounced, abortable search suggestions.
 *
 * - No request until the query is at least two characters.
 * - Every new query aborts the previous request, so a late response can never
 *   overwrite a newer one.
 * - A small per-hook Map caches successful queries (max 30, oldest evicted).
 * - Podcast/Podcaster rows follow Settings -> Podcasts; Radio rows follow the
 *   Radio setting (desktop) or Settings -> Radio in search (phone). Radio is
 *   fetched separately so songs never wait for it.
 *
 * The returned items are derived from `state.key === query`, so a query change
 * shows an empty list immediately without a synchronous setState in an effect.
 */
export function useSearchSuggestions(query: string): UseSearchSuggestionsResult {
  const [state, setState] = useState<SuggestionState>({
    key: "",
    items: [],
    loading: false,
  });

  const cacheRef = useRef<Map<string, SearchSuggestion[]>>(new Map());
  const controllerRef = useRef<AbortController | null>(null);

  const key = query.trim().toLowerCase();
  const tooShort = key.length < MIN_QUERY_LENGTH;

  useEffect(() => {
    // Cancel whatever the previous query started before anything else.
    controllerRef.current?.abort();
    controllerRef.current = null;

    if (tooShort) return;

    const podcastsEnabled = getActivePodcastsEnabled();
    const showRadio = isRadioShownInSearch();
    // Settings are part of the cache key so toggling one never serves a list
    // built under the old preference.
    const cacheKey = `${key}|p${podcastsEnabled ? 1 : 0}|r${showRadio ? 1 : 0}`;

    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      // Re-insert to keep the most recently used entries at the end.
      cacheRef.current.delete(cacheKey);
      cacheRef.current.set(cacheKey, cached);
      // Deferred only so the effect body never calls setState synchronously.
      const cacheTimeout = setTimeout(() => {
        setState({ key, items: cached, loading: false });
      }, 0);
      return () => clearTimeout(cacheTimeout);
    }

    const debounce = setTimeout(() => {
      const controller = new AbortController();
      controllerRef.current = controller;
      setState({ key, items: [], loading: true });

      const encodedQuery = encodeURIComponent(query.trim());
      const suggestionPromise = fetch(`/api/suggest?q=${encodedQuery}`, {
        signal: controller.signal,
      })
        .then((res) => res.json())
        .then((data: unknown) => {
          const raw = typeof data === "object" && data !== null
            ? (data as { items?: unknown }).items
            : [];
          const items = Array.isArray(raw) ? raw.filter(isSuggestion) : [];
          return items;
        });

      // Radio stations come from their own endpoint and only when the user
      // opted in; a radio failure must never blank song suggestions.
      const radioPromise: Promise<SearchSuggestion[]> = showRadio
        ? fetch(`/api/radio/search?q=${encodedQuery}`, { signal: controller.signal })
            .then((res) => (res.ok ? res.json() : { stations: [] }))
            .then((data: unknown) => {
              const stations = typeof data === "object" && data !== null
                ? (data as { stations?: unknown }).stations
                : [];
              return Array.isArray(stations)
                ? stations.map(toRadioSuggestion).filter((item): item is SearchSuggestion => item !== null).slice(0, 3)
                : [];
            })
            .catch(() => [] as SearchSuggestion[])
        : Promise.resolve([] as SearchSuggestion[]);

      Promise.all([suggestionPromise, radioPromise])
        .then(([items, radioItems]) => {
          if (controller.signal.aborted) return;
          // Podcasts are opt-in (Settings -> Podcasts). When off, podcast and
          // podcaster suggestions must never surface even though /api/suggest
          // returns them — the server can't see this device-local setting, so
          // the gate lives here, at the consumer that owns the preference.
          const base = podcastsEnabled
            ? items
            : items.filter((item) => item.type !== "podcast" && item.type !== "podcaster");
          const next = showRadio && radioItems.length > 0
            ? [...base.slice(0, 2), ...radioItems, ...base.slice(2)].slice(0, 10)
            : base;

          cacheRef.current.set(cacheKey, next);
          while (cacheRef.current.size > CACHE_MAX) {
            const oldest = cacheRef.current.keys().next().value;
            if (oldest === undefined) break;
            cacheRef.current.delete(oldest);
          }

          setState({ key, items: next, loading: false });
        })
        .catch((error: unknown) => {
          if (
            typeof error === "object" &&
            error !== null &&
            (error as { name?: string }).name === "AbortError"
          ) {
            return;
          }
          if (!controller.signal.aborted) {
            setState({ key, items: [], loading: false });
          }
        });
    }, DEBOUNCE_MS);

    return () => {
      clearTimeout(debounce);
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, [key, tooShort, query]);

  if (tooShort || state.key !== key) {
    return { items: [], loading: false };
  }
  return { items: state.items, loading: state.loading };
}
