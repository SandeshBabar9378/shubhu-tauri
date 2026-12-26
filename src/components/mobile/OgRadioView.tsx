"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useConnectivity } from "@/lib/connectivity";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Globe2,
  History,
  Languages,
  Loader2,
  MapPin,
  Play,
  Radio as RadioIcon,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  TrendingUp,
  X,
} from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import {
  getRadioDeviceId,
  saveRadioPreferences,
  useRadioStore,
} from "@/lib/radio/clientStore";
import {
  RADIO_ALL_COUNTRIES,
  RADIO_COUNTRIES,
  countrySupportsState,
  getLanguagesForCountry,
  getRadioCountry,
  getStatesForCountry,
  isAllCountries,
  radioCountryName,
} from "@/lib/radio/options";
import type {
  RadioDiscoveryResponse,
  RadioPreferences,
  RadioStation,
} from "@/lib/radio/types";
import { stationQuality, stationSubtitle } from "@/lib/radio/format";
import { emitRadioToast } from "@/lib/radio/toast";
import { StationArt } from "@/components/radio/StationArt";
import { StationCard } from "@/components/radio/StationCard";
import { RadioFavoriteButton } from "@/components/radio/RadioFavoriteButton";

// ─── Small presentational helpers ────────────────────────────────────────────

function SectionHeader({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
}) {
  return (
    <div className="mb-2.5 flex items-end justify-between gap-3">
      <div className="min-w-0">
        <h2 className="font-display text-[18px] font-bold leading-tight tracking-[-0.01em] text-white sm:text-[21px]">
          {title}
        </h2>
        {subtitle && (
          <p className="mt-0.5 line-clamp-2 max-w-[640px] text-[11.5px] leading-snug text-neutral-400">
            {subtitle}
          </p>
        )}
      </div>
      {right}
    </div>
  );
}

function Shelf({ children }: { children: React.ReactNode }) {
  return (
    <div className="-mx-1 flex snap-x gap-2.5 overflow-x-auto px-1 pb-1 pt-0.5 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden sm:gap-3">
      {children}
    </div>
  );
}

function ShelfSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="flex gap-3 overflow-hidden" aria-hidden="true">
      {Array.from({ length: count }).map((_, index) => (
        <div key={index} className="w-[136px] shrink-0 sm:w-[168px]">
          <div className="aspect-square w-full animate-pulse rounded-2xl bg-white/[0.05]" />
          <div className="mt-2.5 h-3 w-4/5 animate-pulse rounded-full bg-white/[0.06]" />
          <div className="mt-1.5 h-2.5 w-3/5 animate-pulse rounded-full bg-white/[0.04]" />
        </div>
      ))}
    </div>
  );
}

function EmptyNote({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-5 text-[12.5px] leading-relaxed text-neutral-400">
      {children}
    </div>
  );
}

function RowSkeleton() {
  return (
    <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-3" aria-hidden="true">
      <div className="flex items-center gap-3">
        <div className="h-12 w-12 animate-pulse rounded-xl bg-white/[0.06]" />
        <div className="min-w-0 flex-1">
          <div className="h-3 w-1/2 animate-pulse rounded-full bg-white/[0.07]" />
          <div className="mt-2 h-2.5 w-1/3 animate-pulse rounded-full bg-white/[0.05]" />
        </div>
        <div className="h-9 w-9 animate-pulse rounded-full bg-white/[0.06]" />
      </div>
    </div>
  );
}

// ─── Filter select ───────────────────────────────────────────────────────────

function FilterSelect({
  label,
  value,
  options,
  onChange,
  dataAttr,
  icon,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  dataAttr: string;
  icon?: React.ReactNode;
}) {
  const selectedLabel = options.find((option) => option.value === value)?.label ?? "";
  return (
    <label className="relative inline-block shrink-0">
      <span className="sr-only">{label}</span>
      {/* Invisible sizer keeps the pill exactly as wide as the chosen label. */}
      <span
        aria-hidden="true"
        className="invisible block h-8 whitespace-nowrap pl-8 pr-7 text-[12px] font-semibold leading-8"
      >
        {selectedLabel}
      </span>
      <span className="pointer-events-none absolute left-2.5 top-1/2 z-10 flex -translate-y-1/2 items-center text-neutral-400">
        {icon}
      </span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        data-radio-filter={dataAttr}
        aria-label={label}
        className="absolute inset-0 h-8 w-full min-w-0 cursor-pointer appearance-none rounded-full border border-white/10 bg-neutral-900/80 pl-8 pr-7 text-[12px] font-semibold text-white outline-none transition-colors hover:border-white/20 focus:border-[var(--theme-accent)]"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown
        className="pointer-events-none absolute right-2 top-1/2 z-10 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400"
        aria-hidden="true"
      />
    </label>
  );
}

// ─── First-time onboarding ───────────────────────────────────────────────────

function OnboardingDialog({ preferences }: { preferences: RadioPreferences }) {
  const [countryCode, setCountryCode] = useState(preferences.countryCode || "IN");
  const [stateName, setStateName] = useState<string>(preferences.state ?? "");
  const [languages, setLanguages] = useState<string[]>(preferences.preferredLanguages);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const states = getStatesForCountry(countryCode);
  const showState = countrySupportsState(countryCode);
  const languageOptions = getLanguagesForCountry(countryCode);

  const handleCountry = (next: string) => {
    setCountryCode(next);
    setStateName("");
    const allowed = new Set(getLanguagesForCountry(next).map((l) => l.key));
    setLanguages((prev) => prev.filter((key) => allowed.has(key)));
  };

  const toggleLanguage = (key: string) => {
    setLanguages((prev) => (prev.includes(key) ? prev.filter((l) => l !== key) : [...prev, key]));
  };

  const finish = async (skip: boolean) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    const result = await saveRadioPreferences(
      skip
        ? {
            countryCode: preferences.countryCode,
            state: preferences.state,
            preferredLanguages: preferences.preferredLanguages,
            onboardingComplete: true,
          }
        : {
            countryCode,
            state: showState ? stateName || null : null,
            preferredLanguages: languages,
            onboardingComplete: true,
          },
    );
    if (!result.ok) {
      setError(result.error || "Couldn't save your choices. Please try again.");
      setSaving(false);
    }
  };

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center bg-black/70 px-2 backdrop-blur-sm sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="radio-onboarding-title"
      data-radio-onboarding="true"
    >
      <div className="radio-dark-region relative flex max-h-[100dvh] w-full max-w-none flex-col overflow-hidden rounded-none rounded-b-[26px] border-0 bg-[#101014] text-[#ffffff] shadow-[0_40px_120px_rgba(0,0,0,0.7)] ring-1 ring-white/10 sm:max-h-[88dvh] sm:max-w-[480px] sm:rounded-[24px] sm:border sm:border-white/10 sm:ring-0">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-44"
          style={{
            background:
              "radial-gradient(ellipse 90% 100% at 50% 0%, rgba(var(--theme-accent-rgb), 0.28), transparent 70%)",
          }}
        />

        <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4 pt-[max(20px,env(safe-area-inset-top))] sm:px-6 sm:pt-6">
          <p className="inline-flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--theme-accent)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--theme-accent)]" />
            Set up your radio
          </p>
          <h2
            id="radio-onboarding-title"
            className="mt-1.5 text-[22px] font-extrabold leading-[1.12] tracking-[-0.02em] sm:text-[26px]"
          >
            Live radio, tuned to you.
          </h2>
          <p className="mt-1.5 text-[12px] leading-relaxed text-white/55">
            Pick where you listen from and your languages. You can change this anytime
            from the Radio page filters.
          </p>

          <div className="mt-4 grid grid-cols-2 gap-2.5">
            <label className="block min-w-0">
              <span className="mb-1 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-white/55">
                <Globe2 className="h-3.5 w-3.5" aria-hidden="true" />
                Country
              </span>
              <span className="relative block">
                <select
                  value={countryCode}
                  onChange={(event) => handleCountry(event.target.value)}
                  data-radio-onboarding-country="true"
                  aria-label="Country"
                  className="h-10 w-full cursor-pointer appearance-none rounded-xl border border-white/12 bg-white/[0.06] pl-3 pr-9 text-[13px] font-medium text-white outline-none focus:border-[var(--theme-accent)]"
                >
                  {RADIO_COUNTRIES.map((country) => (
                    <option key={country.code} value={country.code} className="bg-[#18181d] text-white">
                      {country.name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-white/50" aria-hidden="true" />
              </span>
            </label>

            {showState && (
              <label className="block min-w-0">
                <span className="mb-1 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-white/55">
                  <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                  State
                </span>
                <span className="relative block">
                  <select
                    value={stateName}
                    onChange={(event) => setStateName(event.target.value)}
                    data-radio-onboarding-state="true"
                    aria-label="State"
                    className="h-10 w-full cursor-pointer appearance-none rounded-xl border border-white/12 bg-white/[0.06] pl-3 pr-9 text-[13px] font-medium text-white outline-none focus:border-[var(--theme-accent)]"
                  >
                    <option value="" className="bg-[#18181d] text-white">
                      All states
                    </option>
                    {states.map((state) => (
                      <option key={state} value={state} className="bg-[#18181d] text-white">
                        {state}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-white/50" aria-hidden="true" />
                </span>
              </label>
            )}
          </div>

          <div className="mt-3.5">
            <p className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-white/55">
              <Languages className="h-3.5 w-3.5" aria-hidden="true" />
              Preferred languages
              <span className="font-medium normal-case tracking-normal text-white/35">
                · pick one or more
              </span>
            </p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Preferred languages">
              {languageOptions.map((language) => {
                const selected = languages.includes(language.key);
                return (
                  <button
                    key={language.key}
                    type="button"
                    aria-pressed={selected}
                    data-radio-onboarding-lang={language.key}
                    onClick={() => toggleLanguage(language.key)}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-semibold transition-all active:scale-95 ${
                      selected
                        ? "border-transparent bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)]"
                        : "border-white/12 bg-white/[0.05] text-white/80 hover:border-white/25 hover:bg-white/[0.1] hover:text-white"
                    }`}
                  >
                    {selected && <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />}
                    {language.label}
                  </button>
                );
              })}
            </div>
          </div>

          {error && (
            <p className="mt-3 flex items-center gap-1.5 text-[12px] text-rose-300" role="alert">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {error}
            </p>
          )}

        </div>

        <div className="relative z-10 shrink-0 border-t border-white/10 bg-[#101014]/95 px-5 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 backdrop-blur-xl sm:px-6">
          <div className="flex flex-row-reverse items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => void finish(false)}
              disabled={saving}
              data-radio-onboarding-save="true"
              className="inline-flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--theme-accent)] px-5 py-2.5 text-[13px] font-bold text-[var(--theme-accent-contrast)] shadow-[0_12px_32px_rgba(var(--theme-accent-rgb),0.32)] transition-transform hover:scale-[1.01] active:scale-95 disabled:cursor-wait disabled:opacity-70 sm:flex-none"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />}
              Save changes
            </button>
            <button
              type="button"
              onClick={() => void finish(true)}
              disabled={saving}
              data-radio-onboarding-skip="true"
              className="shrink-0 cursor-pointer rounded-full px-3 py-2.5 text-[12.5px] font-semibold text-white/55 transition-colors hover:text-white disabled:cursor-wait disabled:opacity-60"
            >
              Skip for now
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ─── Radio page ──────────────────────────────────────────────────────────────

export function OgRadioView() {
  const {
    playRadioStation,
    radioStation,
    radioStatus,
    retryRadio,
    toggleRadioPlay,
  } = usePlayer();
  const { online, isOnline, isOffline, retry } = useConnectivity();
  const { state, hydrated } = useRadioStore();
  const prefs = state.preferences;

  const [discovery, setDiscovery] = useState<RadioDiscoveryResponse | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const refreshing = discovering && Boolean(discovery);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<RadioStation[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const discoveryQuery = useMemo(() => {
    const params = new URLSearchParams();
    params.set("country", prefs.countryCode);
    params.set("state", prefs.state ?? "");
    params.set("langs", prefs.preferredLanguages.join(","));
    return params.toString();
  }, [prefs.countryCode, prefs.state, prefs.preferredLanguages]);

  // Feedback and favorites change ranking / exclusions, so they refresh the
  // discover payload (debounced so the mutation reaches the server first).
  const feedbackKey = useMemo(
    () =>
      Object.entries(state.feedback)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, verdict]) => `${id}:${verdict}`)
        .join("|"),
    [state.feedback],
  );
  const favoritesKey = state.favorites.map((station) => station.id).join(",");

  useEffect(() => {
    if (!hydrated || !prefs.onboardingComplete) return;
    let cancelled = false;
    const controller = new AbortController();
    setDiscovering(true);
    setDiscoverError(null);

    const timer = window.setTimeout(() => {
      const params = new URLSearchParams(discoveryQuery);
      params.set("userId", getRadioDeviceId());
      fetch(`/api/radio/discover?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then(async (response) => {
          if (!response.ok) throw new Error(`discover_${response.status}`);
          return (await response.json()) as RadioDiscoveryResponse;
        })
        .then((data) => {
          if (cancelled) return;
          setDiscovery(data);
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          if (error instanceof DOMException && error.name === "AbortError") return;
          setDiscoverError(
            "We couldn't reach the station directory. Check your connection and try again.",
          );
        })
        .finally(() => {
          if (!cancelled) setDiscovering(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [hydrated, prefs.onboardingComplete, discoveryQuery, feedbackKey, favoritesKey, refreshNonce]);

  const sections = discovery?.sections;
  const similar = sections?.similar;
  const trending = sections?.trending;
  const popular = sections?.popular;
  const air = sections?.air;

  const heroStation: RadioStation | null =
    state.lastPlayed ??
    state.favorites[0] ??
    state.recentlyPlayed[0] ??
    similar?.stations[0] ??
    popular?.stations[0] ??
    null;

  const lastPlayed = state.lastPlayed;
  const heroPlaying = Boolean(heroStation) && radioStation?.id === heroStation?.id && radioStatus === "playing";

  const trimmedQuery = searchQuery.trim();
  const isSearching = trimmedQuery.length > 0;

  // Global station search (catalog + every country). The saved filters are
  // intentionally NOT sent, so search always covers the whole directory.
  useEffect(() => {
    if (!trimmedQuery) {
      setSearchResults([]);
      setSearchLoading(false);
      setSearchError(null);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setSearchLoading(true);
    setSearchError(null);
    const timer = window.setTimeout(() => {
      fetch(`/api/radio/search?q=${encodeURIComponent(trimmedQuery)}`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then(async (response) => {
          if (!response.ok) throw new Error(`search_${response.status}`);
          return (await response.json()) as { stations?: RadioStation[] };
        })
        .then((data) => {
          if (cancelled) return;
          setSearchResults(Array.isArray(data.stations) ? data.stations : []);
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          if (error instanceof DOMException && error.name === "AbortError") return;
          setSearchError("Couldn't search stations right now. Please try again.");
          setSearchResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearchLoading(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmedQuery]);

  const persistPrefs = (next: RadioPreferences) => {
    void saveRadioPreferences(next).then((result) => {
      if (!result.ok && result.error) emitRadioToast(result.error);
    });
  };

  const handleCountryChange = (code: string) => {
    persistPrefs({
      countryCode: isAllCountries(code) ? RADIO_ALL_COUNTRIES : getRadioCountry(code).code,
      state: null,
      preferredLanguages: [],
      onboardingComplete: true,
    });
  };

  const handleStateChange = (value: string) => {
    persistPrefs({ ...prefs, state: value || null, onboardingComplete: true });
  };

  const toggleLanguage = (key: string) => {
    const next = prefs.preferredLanguages.includes(key)
      ? prefs.preferredLanguages.filter((language) => language !== key)
      : [...prefs.preferredLanguages, key];
    persistPrefs({ ...prefs, preferredLanguages: next, onboardingComplete: true });
  };

  const resetFilters = () => {
    persistPrefs({ ...prefs, state: null, preferredLanguages: [], onboardingComplete: true });
  };

  const clearLanguages = () => {
    persistPrefs({ ...prefs, preferredLanguages: [], onboardingComplete: true });
  };

  const handleHeroStart = () => {
    if (!heroStation) return;
    if (radioStation?.id === heroStation.id) {
      if (radioStatus === "error") retryRadio();
      else toggleRadioPlay();
      return;
    }
    playRadioStation(heroStation);
  };

  const hasActiveFilters =
    isAllCountries(prefs.countryCode) ||
    Boolean(prefs.state) ||
    prefs.preferredLanguages.length > 0;
  const showSkeletons = !discovery && !discoverError;
  const countries = [
    { value: RADIO_ALL_COUNTRIES, label: "All countries" },
    ...RADIO_COUNTRIES.map((country) => ({
      value: country.code,
      label: country.name,
    })),
  ];
  const stateOptions = [
    { value: "", label: "All states" },
    ...getStatesForCountry(prefs.countryCode).map((name) => ({ value: name, label: name })),
  ];
  const languageOptions = getLanguagesForCountry(prefs.countryCode);
  // Same order rule as Library filters: All first, picked languages next to it
  // in the order they were picked, then the rest.
  const orderedLanguageOptions = useMemo(() => {
    const selected = prefs.preferredLanguages.flatMap((key) => {
      const option = languageOptions.find((item) => item.key === key);
      return option ? [option] : [];
    });
    const selectedKeys = new Set(selected.map((item) => item.key));
    const rest = languageOptions.filter((item) => !selectedKeys.has(item.key));
    return [...selected, ...rest];
  }, [languageOptions, prefs.preferredLanguages]);
  const filtersScrollRef = useRef<HTMLDivElement | null>(null);
  const languageKey = prefs.preferredLanguages.join("|");
  useEffect(() => {
    filtersScrollRef.current?.scrollTo({ left: 0, behavior: "smooth" });
  }, [languageKey]);

  const lastPlayedStatusNote = (() => {
    if (!heroStation) return null;
    const active = radioStation?.id === heroStation.id;
    if (active && radioStatus === "error") {
      return (
        <p className="mt-1 text-[11px] leading-snug text-rose-300" role="alert">
          Couldn&rsquo;t reach this stream right now — it may be offline.
        </p>
      );
    }
    if (active && (radioStatus === "connecting" || radioStatus === "reconnecting")) {
      return (
        <p className="mt-1 text-[11px] leading-snug text-amber-200">
          {radioStatus === "reconnecting"
            ? "Connection lost — reconnecting…"
            : "Tuning in to this station…"}
        </p>
      );
    }
    if (active && radioStatus === "paused") {
      return <p className="mt-1 text-[11px] leading-snug text-neutral-400">Paused — pick up where you left off.</p>;
    }
    return null;
  })();

  return (
    <div
      className="radio-page relative -mx-4 -mt-4 px-4 pb-6 pt-5 sm:-mx-8 sm:-mt-6 sm:px-8 sm:pb-4 sm:pt-7"
      data-radio-page="true"
    >
      {/* Soft accent atmosphere, theme-aware */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 -z-0 h-[420px] opacity-70"
        style={{
          background:
            "radial-gradient(ellipse 70% 60% at 12% 0%, rgba(var(--theme-accent-rgb), 0.14), transparent 65%), radial-gradient(ellipse 50% 50% at 92% 6%, rgba(var(--theme-accent-rgb), 0.08), transparent 70%)",
        }}
      />

      <div className="relative mx-auto w-full max-w-[1240px]">
        {/* Header */}
        <header className="relative">
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.2em] text-[var(--theme-accent)]">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--theme-accent)] shadow-[0_0_10px_rgba(var(--theme-accent-rgb),0.7)]"
              />
              Always on
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchOpen((open) => !open);
                if (searchOpen) setSearchQuery("");
              }}
              aria-label={searchOpen ? "Close station search" : "Search radio stations"}
              aria-expanded={searchOpen}
              data-radio-search-toggle="true"
              className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-neutral-200 transition-colors hover:border-white/20 hover:bg-white/[0.1] hover:text-white active:scale-95 sm:hidden"
            >
              {searchOpen ? (
                <X className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Search className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>
          <div className="mt-1 flex flex-wrap items-end justify-between gap-2 sm:gap-6">
            <h1 className="font-display text-[34px] font-extrabold leading-[1.02] tracking-[-0.025em] text-white sm:text-[44px]">
              Radio
            </h1>
            {/* Phone: shown after tapping the search icon. Laptop: always open. */}
            <div
              className={`${searchOpen ? "block" : "hidden"} relative w-full sm:block sm:w-[300px]`}
            >
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400"
                aria-hidden="true"
              />
              <input
                type="text"
                inputMode="search"
                autoComplete="off"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Search stations by name, language…"
                aria-label="Search radio stations"
                data-radio-search-input="true"
                className="h-9 w-full rounded-full border border-white/12 bg-neutral-900/80 pl-8 pr-8 text-[12.5px] font-medium text-white outline-none placeholder:text-neutral-500 focus:border-[var(--theme-accent)]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear search"
                  data-radio-search-clear="true"
                  className="absolute right-2.5 top-1/2 flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-white/10 text-neutral-300 hover:text-white"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </div>
            {!searchOpen && (
              <p className="hidden max-w-[420px] text-[12.5px] leading-relaxed text-neutral-400 sm:text-right sm:text-[13px]">
                Real, verified live streams — no playlists, no skipping. Tune in and let it play.
              </p>
            )}
          </div>
        </header>

        {/* ── Filters: one-line bar (Country · State · Languages) ──────────── */}
        <section aria-label="Radio filters" className="mt-3" data-radio-filters="true">
          <div
            ref={filtersScrollRef}
            className="flex items-center gap-1.5 overflow-x-auto rounded-full border border-white/10 bg-white/[0.03] px-2 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <span className="flex shrink-0 items-center gap-1.5 pl-1 pr-0.5 text-[10px] font-bold uppercase tracking-[0.16em] text-neutral-500">
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              Filters
            </span>
            <FilterSelect
              label="Country"
              dataAttr="country"
              icon={<Globe2 className="h-3.5 w-3.5" aria-hidden="true" />}
              value={prefs.countryCode}
              options={countries}
              onChange={handleCountryChange}
            />
            {countrySupportsState(prefs.countryCode) && (
              <FilterSelect
                label="State"
                dataAttr="state"
                icon={<MapPin className="h-3.5 w-3.5" aria-hidden="true" />}
                value={prefs.state ?? ""}
                options={stateOptions}
                onChange={handleStateChange}
              />
            )}
            <span className="mx-0.5 h-4 w-px shrink-0 bg-white/10" aria-hidden="true" />
            <div className="flex shrink-0 items-center gap-1.5" role="group" aria-label="Filter by language">
              <button
                type="button"
                aria-pressed={prefs.preferredLanguages.length === 0}
                data-radio-filter-lang="all"
                onClick={clearLanguages}
                className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-semibold transition-all active:scale-95 ${
                  prefs.preferredLanguages.length === 0
                    ? "border-transparent bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)]"
                    : "border-white/10 bg-white/[0.04] text-neutral-300 hover:border-white/20 hover:bg-white/[0.08] hover:text-white"
                }`}
              >
                {prefs.preferredLanguages.length === 0 && (
                  <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />
                )}
                All
              </button>
              {orderedLanguageOptions.map((language) => {
                const selected = prefs.preferredLanguages.includes(language.key);
                return (
                  <button
                    key={language.key}
                    type="button"
                    aria-pressed={selected}
                    data-radio-filter-lang={language.key}
                    onClick={() => toggleLanguage(language.key)}
                    className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-semibold transition-all active:scale-95 ${
                      selected
                        ? "border-transparent bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)]"
                        : "border-white/10 bg-white/[0.04] text-neutral-300 hover:border-white/20 hover:bg-white/[0.08] hover:text-white"
                    }`}
                  >
                    {selected && <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />}
                    {language.label}
                  </button>
                );
              })}
            </div>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                data-radio-reset-filters="true"
                className="ml-0.5 shrink-0 cursor-pointer rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] font-semibold text-neutral-300 transition-colors hover:bg-white/[0.1] hover:text-white"
              >
                Reset
              </button>
            )}
          </div>
        </section>

        {!isSearching && (
          <>
        {/* ── Hero: Last Played Radio (falls back to a seeded station) ─────── */}
        <section
          aria-label="Last Played Radio"
          className="mt-5"
          data-radio-your-station="true"
          data-radio-last-played={lastPlayed ? "true" : "false"}
        >
          {heroStation ? (
            <div className="relative overflow-hidden rounded-[20px] border border-white/10 bg-neutral-900/60 p-3 shadow-[0_28px_70px_-36px_rgba(0,0,0,0.7)] sm:p-4">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{
                  background:
                    "linear-gradient(115deg, rgba(var(--theme-accent-rgb), 0.26) 0%, rgba(var(--theme-accent-rgb), 0.06) 46%, transparent 78%)",
                }}
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full opacity-40 blur-3xl"
                style={{ background: "rgba(var(--theme-accent-rgb), 0.35)" }}
              />
              <div className="relative flex items-center gap-3.5 sm:gap-4">
                <button
                  type="button"
                  onClick={handleHeroStart}
                  aria-label={`${heroPlaying ? "Pause" : "Start"} Last Played Radio: ${heroStation.name}`}
                  className="relative shrink-0 cursor-pointer transition-transform hover:scale-[1.02] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)]"
                >
                  <StationArt
                    station={heroStation}
                    className="h-16 w-16 rounded-xl shadow-[0_18px_40px_rgba(0,0,0,0.45)] ring-1 ring-white/15 sm:h-20 sm:w-20 sm:rounded-2xl"
                    textClassName="text-lg sm:text-2xl"
                    iconClassName="h-5 w-5 sm:h-6 sm:w-6"
                  />
                  {heroPlaying && (
                    <span className="absolute -bottom-1.5 -right-1.5 flex h-6 w-6 items-center justify-center rounded-full border border-black/40 bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)] shadow-lg">
                      <span className="scale-110">
                        <HeroLiveBars />
                      </span>
                    </span>
                  )}
                </button>

                <div className="min-w-0 flex-1">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/20 px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.16em] text-[var(--theme-accent)]">
                    <RadioIcon className="h-2.5 w-2.5" aria-hidden="true" />
                    {lastPlayed ? "Last Played Radio" : "Your Station"}
                  </span>
                  <h2 className="mt-1.5 font-display text-[20px] font-extrabold leading-none tracking-[-0.02em] text-white sm:text-[26px]">
                    {lastPlayed ? "Last Played Radio" : "Your Radio"}
                  </h2>
                  <p className="mt-1 truncate text-[12px] text-neutral-300" title={heroStation.name}>
                    {heroStation.name}
                    <span className="mx-1.5 text-neutral-600">·</span>
                    {stationSubtitle(heroStation)}
                    <span className="mx-1.5 text-neutral-600">·</span>
                    {stationQuality(heroStation)}
                  </p>
                  {lastPlayedStatusNote}
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleHeroStart}
                      data-radio-start="true"
                      className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-[var(--theme-accent)] px-4 py-1.5 text-[12px] font-bold text-[var(--theme-accent-contrast)] shadow-[0_10px_28px_rgba(var(--theme-accent-rgb),0.3)] transition-transform hover:scale-[1.03] active:scale-95 sm:px-5 sm:py-2 sm:text-[13px]"
                    >
                      {heroPlaying ? (
                        <HeroLiveBars />
                      ) : (
                        <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                      )}
                      {heroPlaying ? "On air" : lastPlayed ? "Play again" : "Start radio"}
                    </button>
                    {lastPlayed && (
                      <RadioFavoriteButton station={heroStation} size="sm" />
                    )}
                  </div>
                </div>
              </div>
            </div>
          ) : showSkeletons || (!discoverError && discovering) ? (
            <div
              className="flex items-center gap-4 rounded-[24px] border border-white/10 bg-neutral-900/50 p-4 sm:p-5"
              aria-hidden="true"
              data-radio-hero-skeleton="true"
            >
              <div className="h-16 w-16 shrink-0 animate-pulse rounded-xl bg-white/[0.06] sm:h-20 sm:w-20 sm:rounded-2xl" />
              <div className="min-w-0 flex-1">
                <div className="h-4 w-24 animate-pulse rounded-full bg-white/[0.07]" />
                <div className="mt-2.5 h-6 w-40 animate-pulse rounded-full bg-white/[0.08]" />
                <div className="mt-2 h-3 w-52 max-w-full animate-pulse rounded-full bg-white/[0.05]" />
                <div className="mt-3.5 h-8 w-32 animate-pulse rounded-full bg-white/[0.07]" />
              </div>
            </div>
          ) : null}
        </section>

        {/* ── Your Favorites (hidden when empty) ────────────────────────────── */}
        {state.favorites.length > 0 && (
          <section aria-label="Your Favorites" className="mt-7" data-radio-favorites="true">
            <SectionHeader
              title="Your Favorites"
              subtitle="Stations you saved. Tap any to go live; the heart removes it."
              right={
                <span className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10.5px] font-semibold text-neutral-400 sm:inline-flex">
                  <Star className="h-3 w-3" aria-hidden="true" />
                  {state.favorites.length} saved
                </span>
              }
            />
            <Shelf>
              {state.favorites.map((station) => (
                <StationCard key={station.id} station={station} />
              ))}
            </Shelf>
          </section>
        )}

        {/* ── 4. Recently Played (hidden when empty) ────────────────────────── */}
        {state.recentlyPlayed.length > 0 && (
          <section aria-label="Recently Played" className="mt-7" data-radio-recently-played="true">
            <SectionHeader
              title="Recently Played"
              subtitle="Live stations you tuned into — most recent first. Separate from your song history."
            />
            <Shelf>
              {state.recentlyPlayed.slice(0, 12).map((station) => (
                <StationCard key={station.id} station={station} />
              ))}
            </Shelf>
          </section>
        )}

        {/* ── Discovery-driven sections ─────────────────────────────────────── */}
        {discoverError && (
          <div
            role="alert"
            data-radio-discover-error="true"
            className="mt-6 flex flex-col items-center gap-3 rounded-2xl border border-rose-400/25 bg-rose-500/[0.08] px-4 py-5 text-center sm:flex-row sm:text-left"
          >
            <AlertTriangle className="h-5 w-5 shrink-0 text-rose-300" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[13.5px] font-semibold text-rose-100">
                Couldn&rsquo;t load live stations
              </p>
              <p className="mt-0.5 text-[12px] leading-snug text-rose-100/70">{discoverError}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                retry();
                setRefreshNonce((value) => value + 1);
              }}
              data-radio-discover-retry="true"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.08] px-4 py-2 text-[12px] font-semibold text-white transition-colors hover:bg-white/[0.14]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </button>
          </div>
        )}

        {isOffline && !discovery && (
          <div
            role="alert"
            data-radio-offline="true"
            className="mt-6 flex flex-col items-center gap-3 rounded-2xl border border-rose-400/25 bg-rose-500/[0.08] px-4 py-5 text-center sm:flex-row sm:text-left"
          >
            <AlertTriangle className="h-5 w-5 shrink-0 text-rose-300" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[13.5px] font-semibold text-rose-100">
                You are offline
              </p>
              <p className="mt-0.5 text-[12px] leading-snug text-rose-100/70">
                No live stations available. Tap Retry when you have connectivity.
              </p>
            </div>
            <button
              type="button"
              onClick={() => retry()}
              data-radio-offline-retry="true"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.08] px-4 py-2 text-[12px] font-semibold text-white transition-colors hover:bg-white/[0.14]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </button>
          </div>
        )}

        {/* 5. Similar to Your Taste */}
        <section aria-label="Similar to Your Taste" className="mt-7" data-radio-similar="true">
          <SectionHeader
            title="Similar to Your Taste"
            subtitle={
              similar?.basis ||
              (showSkeletons ? "Building your taste shelf from verified live stations…" : undefined)
            }
            right={
              refreshing ? (
                <span className="inline-flex items-center gap-1.5 text-[11px] text-neutral-500">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  Updating
                </span>
              ) : similar && similar.stations.length > 0 ? (
                <span className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-neutral-400 sm:inline-flex">
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                  For you
                </span>
              ) : null
            }
          />
          {showSkeletons && !discovery ? (
            <ShelfSkeleton />
          ) : similar && similar.stations.length > 0 ? (
            <Shelf>
              {similar.stations.map((station) => (
                <StationCard
                  key={station.id}
                  station={station}
                  reason={similar.reasons[station.id]}
                />
              ))}
            </Shelf>
          ) : !discoverError ? (
            <EmptyNote>
              {prefs.preferredLanguages.length > 0
                ? "No more matching stations to suggest right now. Try another language above or play a new station and rate it."
                : "Pick one or more languages above and we'll line up live stations that match your taste."}
            </EmptyNote>
          ) : null}
        </section>

        {/* 6. Trending Stations */}
        <section aria-label="Trending Stations" className="mt-7" data-radio-trending="true">
          <SectionHeader
            title="Trending Stations"
            subtitle={
              trending
                ? trending.source === "radio-browser"
                  ? `The most-voted live stations in ${radioCountryName(trending.countryCode)} on Radio Browser, checked playable just now.`
                  : `Verified stations on air in ${radioCountryName(trending.countryCode)} right now.`
                : showSkeletons
                  ? "Checking what's live and playable right now…"
                  : undefined
            }
            right={
              trending && trending.stations.length > 0 ? (
                <span className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-neutral-400 sm:inline-flex">
                  <TrendingUp className="h-3 w-3" aria-hidden="true" />
                  {radioCountryName(trending.countryCode)}
                </span>
              ) : null
            }
          />
          {showSkeletons && !discovery ? (
            <ShelfSkeleton />
          ) : trending && trending.stations.length > 0 ? (
            <Shelf>
              {trending.stations.map((station) => (
                <StationCard key={station.id} station={station} />
              ))}
            </Shelf>
          ) : !discoverError ? (
            <EmptyNote>
              No trending stations are available for {radioCountryName(prefs.countryCode)}{" "}
              right now. Try another country or retry in a moment.
            </EmptyNote>
          ) : null}
        </section>

        {/* 7. Popular Stations */}
        <section aria-label="Popular Stations" className="mt-7" data-radio-popular="true">
          <SectionHeader
            title="Popular Stations"
            subtitle="The stations people look for first — every one with a stream we verified plays in the browser."
            right={
              popular && popular.stations.length > 0 ? (
                <span className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-neutral-400 sm:inline-flex">
                  <Star className="h-3 w-3" aria-hidden="true" />
                  Verified streams
                </span>
              ) : null
            }
          />
          {showSkeletons && !discovery ? (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2" aria-hidden="true">
              {Array.from({ length: 4 }).map((_, index) => (
                <RowSkeleton key={index} />
              ))}
            </div>
          ) : popular && popular.stations.length > 0 ? (
            <Shelf>
              {popular.stations.map((station) => (
                <StationCard key={station.id} station={station} />
              ))}
            </Shelf>
          ) : !discoverError ? (
            <EmptyNote>Popular stations aren&rsquo;t available right now.</EmptyNote>
          ) : null}
          {popular && popular.stations.length > 0 && (
            <p className="mt-1.5 text-[11px] leading-relaxed text-neutral-500">
              Only stations with verified, browser-playable HTTPS streams are listed — if a
              big-name frequency isn&rsquo;t here, it&rsquo;s because no working public stream was found.
            </p>
          )}
        </section>

        {/* 8. All India Radio (AIR) — dedicated section */}
        <section aria-label="All India Radio" className="mt-7" data-radio-air="true">
          <div className="relative overflow-hidden rounded-[24px] border border-white/10 bg-neutral-900/50 p-4 sm:p-5">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  "linear-gradient(135deg, rgba(var(--theme-accent-rgb), 0.16) 0%, transparent 48%)",
              }}
            />
            <div className="relative">
              <div className="mb-3.5 flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/20 px-2.5 py-1 text-[9.5px] font-bold uppercase tracking-[0.18em] text-[var(--theme-accent)]">
                  <RadioIcon className="h-3 w-3" aria-hidden="true" />
                  Prasar Bharati · Official
                </span>
              </div>
              <SectionHeader
                title="All India Radio"
                subtitle="Official Akashvani / All India Radio streams — Vividh Bharati, FM Gold, FM Rainbow and regional AIR services, straight from the broadcaster."
                right={
                  air && air.stations.length > 0 ? (
                    <span className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-neutral-400 sm:inline-flex">
                      <RadioIcon className="h-3 w-3" aria-hidden="true" />
                      {air.stations.length} official streams
                    </span>
                  ) : null
                }
              />

              {showSkeletons && !discovery ? (
                <ShelfSkeleton count={7} />
              ) : air && air.stations.length > 0 ? (
                <Shelf>
                  {air.stations.map((station) => (
                    <StationCard key={station.id} station={station} badge="AIR" />
                  ))}
                </Shelf>
              ) : !discoverError ? (
                <EmptyNote>All India Radio streams aren&rsquo;t available right now.</EmptyNote>
              ) : null}
            </div>
          </div>
        </section>

          </>
        )}

        {/* ── Search results (shown while the search box has text) ─────────── */}
        {isSearching && (
          <section aria-label="Search results" className="mt-6" data-radio-search-results="true">
            <SectionHeader
              title={`Search results`}
              subtitle={
                searchLoading
                  ? `Searching all stations for “${trimmedQuery}”…`
                  : `${searchResults.length} station${searchResults.length === 1 ? "" : "s"} matching “${trimmedQuery}” across all countries`
              }
              right={
                searchLoading ? (
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-neutral-500">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    Searching
                  </span>
                ) : null
              }
            />
            {searchError ? (
              <EmptyNote>{searchError}</EmptyNote>
            ) : searchResults.length > 0 ? (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                {searchResults.map((station) => (
                  <StationCard key={station.id} station={station} fluid />
                ))}
              </div>
            ) : searchLoading ? (
              <ShelfSkeleton />
            ) : (
              <EmptyNote>
                No stations match “{trimmedQuery}”. Try another name, language or state.
              </EmptyNote>
            )}
          </section>
        )}

        {/* Footer note */}
        <p className="mt-6 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-neutral-500">
          <History className="h-3.5 w-3.5" aria-hidden="true" />
          Radio favorites, history and feedback are saved separately from your music library
          and song history.
        </p>
      </div>

      {/* First-time onboarding — shown once when no Radio preferences exist */}
      {hydrated && !prefs.onboardingComplete && <OnboardingDialog preferences={prefs} />}
    </div>
  );
}

/** Tiny equalizer used inside the hero badge (keeps StationCard self-contained). */
function HeroLiveBars() {
  return (
    <span className="radio-eq" data-on="true" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}
