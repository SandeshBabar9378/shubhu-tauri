"use client";

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Type } from "lucide-react";
import {
  getPlaybackClockSnapshot,
  subscribePlaybackClock,
} from "@/context/playbackClock";
import type { ParsedTtmlLyrics, TtmlLine, TtmlPart } from "@/lib/lyrics/ttml";
import { isRtlLanguage } from "@/lib/lyrics/ttml";
import { findActiveLineIndex, getGapWindow, getPartFills } from "@/lib/lyrics/karaoke";
import type { LyricsAttribution } from "@/lib/lyrics/providers";
import { hasNonLatinLetters, isValidTranscript } from "@/lib/transcript";
import { loadTranscripts } from "@/lib/transcriptClient";

interface PanelSource {
  attribution?: LyricsAttribution;
}

interface BetterLyricsPanelProps {
  lyrics: ParsedTtmlLyrics;
  isPlaying: boolean;
  playbackRate: number;
  /** False while the queue view (or the overlay) is showing. */
  active: boolean;
  onSeek: (seconds: number) => void;
  /** The source that produced the current lyrics. */
  source?: PanelSource;
  /** Track id, used to cache/load the Roman transcript for non-Latin lines. */
  songId?: string;
  error?: string | null;
}

interface Prefs {
  translation: boolean;
  romanization: boolean;
}

/** A line ready for display: the Roman (Hinglish) line is the big one. */
interface DisplayLine extends TtmlLine {
  /** Native-script text shown small under the Roman line, when swapped. */
  nativeText: string | null;
}

const PREFS_KEY = "shubhu-karaoke-prefs-v2";
const DEFAULT_PREFS: Prefs = { translation: true, romanization: true };

function readPrefs(): Prefs {
  if (typeof window === "undefined") return DEFAULT_PREFS;
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<Prefs>;
    return {
      translation: typeof parsed.translation === "boolean" ? parsed.translation : DEFAULT_PREFS.translation,
      romanization:
        typeof parsed.romanization === "boolean" ? parsed.romanization : DEFAULT_PREFS.romanization,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function writePrefs(prefs: Prefs): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Preferences are a convenience; storage may be unavailable.
  }
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Splits text into word and whitespace parts without any invented timing. */
function splitIntoParts(text: string): TtmlPart[] {
  const tokens = text.match(/\s+|\S+/g) ?? (text ? [text] : []);
  return tokens.map((token) => ({
    text: token,
    startMs: null,
    endMs: null,
    timed: false,
    isBackground: false,
  }));
}

/** A bare ♪ / ♫ line is an instrumental marker, not a lyric. */
function isInstrumentalMarker(text: string): boolean {
  return /^[♪♫♬♩\s]+$/.test(text.trim());
}

/**
 * Builds the karaoke parts for the Roman (Hinglish) line. Provider-supplied
 * transliteration parts are used first. When only the native words are timed,
 * those real timestamps are reused if the word counts match one to one;
 * otherwise the line window is spread by the karaoke helper, as usual.
 */
function buildRomanParts(line: TtmlLine, roman: string): TtmlPart[] {
  const provided = line.timedRomanization.filter((part) => part.text.length > 0);
  const parts: TtmlPart[] =
    provided.length > 0 ? provided.map((part) => ({ ...part })) : splitIntoParts(roman);

  if (!parts.some((part) => part.timed)) {
    const timedOriginal = line.parts.filter((part) => part.timed && part.startMs !== null);
    const wordParts = parts.filter((part) => part.text.trim().length > 0);
    if (timedOriginal.length > 0 && timedOriginal.length === wordParts.length) {
      wordParts.forEach((part, index) => {
        const source = timedOriginal[index];
        part.startMs = source.startMs;
        part.endMs = source.endMs;
        part.timed = true;
      });
    }
  }
  return parts;
}

// ─── One lyric line ────────────────────────────────────────────────────────

interface KaraokeRowProps {
  line: DisplayLine;
  index: number;
  isActive: boolean;
  distance: number;
  past: boolean;
  browsing: boolean;
  translation: string;
  registerRow: (index: number, node: HTMLButtonElement | null) => void;
  onSeek: (seconds: number) => void;
}

/**
 * A line renders its provider parts verbatim. Each syllable/word gets its own
 * element so the progressive fill moves left to right *inside* the line, and
 * the text of a part is never split (Devanagari conjuncts and combining marks
 * stay in one text node and keep their shaping).
 */
const KaraokeRow = memo(function KaraokeRow({
  line,
  index,
  isActive,
  distance,
  past,
  browsing,
  translation,
  registerRow,
  onSeek,
}: KaraokeRowProps) {
  // Depth like the provider's own player: the active line sits forward and
  // sharp, its neighbours fall back with blur and scale so the eye stays on the
  // line being sung. Beyond three lines the blur is pointless, so it is skipped
  // to avoid allocating a composited layer per row.
  // Normal mode: only the active line plus 3 lines on each side (7 in all)
  // stay visible. Those neighbours are very light, about 10-20% opacity.
  // While the user scrolls by hand (browsing), no line is hidden: every line
  // gets a readable look, so lines above and below can be read.
  const hidden = !browsing && distance > 3;
  const opacity = isActive
    ? 1
    : browsing
      ? distance === 0
          ? 1
          : distance === 1
            ? 0.5
          : distance === 2
            ? 0.3
          : distance >= 3
            ? 0.15
            : 0.15
      : past
        ? distance === 1
          ? 0.1
          : distance === 2
            ? 0.07
            : 0.05
        : distance === 1
          ? 0.2
          : distance === 2
            ? 0.15
            : distance === 3
              ? 0.1
              : 0;
  const blurPx = isActive || browsing ? 0 : distance === 1 ? 0.9 : distance === 2 ? 1.8 : 2.6;
  const scale = isActive ? 1.035 : browsing ? 1 : distance === 1 ? 0.99 : distance === 2 ? 0.965 : 0.95;
  const lift = isActive ? -2 : browsing ? 0 : distance === 1 ? 0 : 2;
  const close = !browsing && distance <= 3 && !hidden;

  return (
    <button
      type="button"
      data-line-idx={index}
      data-active={isActive || undefined}
      ref={(node) => registerRow(index, node)}
      onClick={() => onSeek(line.startMs / 1000)}
      className="block w-full max-w-full text-center rounded-2xl px-2 py-3.5 md:py-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
      style={{
        opacity,
        transform: `translate3d(0, ${lift}px, 0) scale(${scale})`,
        filter: close ? `blur(${blurPx}px)` : undefined,
        visibility: hidden ? "hidden" : undefined,
        pointerEvents: hidden ? "none" : undefined,
        transition:
          "opacity 560ms cubic-bezier(0.22, 1, 0.36, 1), transform 560ms cubic-bezier(0.22, 1, 0.36, 1), filter 560ms ease",
        willChange: close ? "opacity, transform, filter" : undefined,
      }}
      aria-hidden={hidden || undefined}
      tabIndex={hidden ? -1 : undefined}
      aria-label={`Jump to lyric line: ${line.text.trim()}`}
    >
      <span
        className={`shubhu-karaoke-line block font-display leading-snug text-2xl sm:text-[1.75rem] md:text-[2.05rem] font-bold ${
          isActive ? "shubhu-karaoke-line--active" : ""
        }`}
        dir="auto"
        style={{ whiteSpace: "pre-wrap" }}
      >
        {line.parts.map((part, partIndex) => (
          <span key={partIndex} data-karaoke-part className="shubhu-karaoke-part">
            {part.text}
          </span>
        ))}
      </span>

      {line.nativeText && (
        <span
          className="mt-1 block text-xs sm:text-sm md:text-[0.95rem] font-medium text-neutral-300/65"
          dir="auto"
        >
          {line.nativeText}
        </span>
      )}
      {translation && (
        <span className="mt-0.5 block text-xs sm:text-sm text-emerald-200/60" dir="auto">
          {translation}
        </span>
      )}
    </button>
  );
});

// ─── Panel ─────────────────────────────────────────────────────────────────

export function BetterLyricsPanel({
  lyrics,
  isPlaying,
  playbackRate,
  active,
  onSeek,
  source,
  songId,
  error = null,
}: BetterLyricsPanelProps) {
  const plainLines = useMemo(
    () => lyrics.untimedLines.filter((line) => line.trim().length > 0 && !isInstrumentalMarker(line)),
    [lyrics],
  );

  const [activeIndex, setActiveIndex] = useState(-1);
  const [inGap, setInGap] = useState(false);
  const [gapExiting, setGapExiting] = useState(false);
  const [gapAnchor, setGapAnchor] = useState(-1);
  const [panelHeight, setPanelHeight] = useState(0);
  const [prefsState, setPrefsState] = useState<Prefs>(DEFAULT_PREFS);
  const [transcripts, setTranscripts] = useState<string[]>([]);
  const [transcriptDisabled, setTranscriptDisabled] = useState(false);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);
  const [isManual, setIsManual] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rowNodes = useRef(new Map<number, HTMLButtonElement>());
  const gapRowRef = useRef<HTMLDivElement | null>(null);
  const gapDotsRef = useRef<HTMLSpanElement | null>(null);
  const activeIndexRef = useRef(-1);
  const gapRef = useRef(false);
  const gapAnchorRef = useRef(-1);
  const gapExitTimerRef = useRef<number | null>(null);
  const shownRef = useRef(0);
  const manualTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);

  useEffect(() => {
    setPrefsState(readPrefs());
  }, []);

  const updatePrefs = useCallback((patch: Partial<Prefs>) => {
    setPrefsState((current) => {
      const next = { ...current, ...patch };
      writePrefs(next);
      return next;
    });
  }, []);

  // Providers like LRCLIB send only the original script (for example Gurmukhi),
  // so the Roman line comes from /api/transcribe with the shared cache.
  const needsTranscript = useMemo(
    () =>
      lyrics.lines.some((line) => hasNonLatinLetters(line.text) && !line.romanization?.trim()),
    [lyrics],
  );

  useEffect(() => {
    setTranscripts([]);
    setTranscriptDisabled(false);
    setTranscriptError(null);
    if (!needsTranscript || !songId) return;
    let cancelled = false;
    const sourceLines = lyrics.lines.map((line) => line.text);
    loadTranscripts(songId, sourceLines).then((result) => {
      if (cancelled) return;
      if (result.transcriptions) setTranscripts(result.transcriptions);
      setTranscriptDisabled(result.disabled);
      setTranscriptError(result.errorCode && !result.disabled ? result.errorMessage || "Transcription unavailable" : null);
    });
    return () => {
      cancelled = true;
    };
  }, [lyrics, needsTranscript, songId]);

  const hasRomanization = useMemo(
    () =>
      lyrics.lines.some((line, index) => {
        if (line.romanization?.trim()) return true;
        const transcript = transcripts[index]?.trim();
        return Boolean(
          transcript &&
            hasNonLatinLetters(line.text) &&
            isValidTranscript(line.text, transcript),
        );
      }),
    [lyrics, transcripts],
  );

  // The Roman (Hinglish) line is the big karaoke line when the provider
  // supplied a Latin transliteration for non-Latin text. The native script
  // moves below it at the smaller secondary size.
  const displayLines = useMemo<DisplayLine[]>(() => {
    const out: DisplayLine[] = [];
    for (let index = 0; index < lyrics.lines.length; index += 1) {
      const line = lyrics.lines[index];
      // A bare music note marks an instrumental break, not a lyric. Keeping it
      // would delay the gap dots until after the note line and show a stray ♪.
      if (line.text.trim().length === 0 || isInstrumentalMarker(line.text)) continue;
      const providerRoman = line.romanization?.trim();
      const fetchedRoman = transcripts[index]?.trim();
      const roman =
        providerRoman ||
        (fetchedRoman &&
        hasNonLatinLetters(line.text) &&
        isValidTranscript(line.text, fetchedRoman)
          ? fetchedRoman
          : undefined);
      const useRoman =
        prefsState.romanization &&
        !!roman &&
        hasNonLatinLetters(line.text) &&
        roman.toLowerCase() !== line.text.trim().toLowerCase();
      if (!useRoman || !roman) {
        out.push({ ...line, nativeText: null });
        continue;
      }
      const parts = buildRomanParts(line, roman);
      out.push({
        ...line,
        text: roman,
        parts,
        hasWordTiming: parts.some((part) => part.timed),
        romanization: null,
        timedRomanization: [],
        nativeText: line.text.trim(),
      });
    }
    return out;
  }, [lyrics, prefsState.romanization, transcripts]);

  const translationLang = useMemo(() => {
    for (const line of displayLines) {
      const entry = Object.entries(line.translations).find(([, text]) => text.trim().length > 0);
      if (entry) return entry[0];
    }
    return null;
  }, [displayLines]);

  const hasTranslation = translationLang !== null;
  const showTranslation = hasTranslation && prefsState.translation;
  const wordSynced = useMemo(
    () => displayLines.some((line) => line.parts.some((part) => part.timed)),
    [displayLines],
  );

  const registerRow = useCallback((index: number, node: HTMLButtonElement | null) => {
    if (node) rowNodes.current.set(index, node);
    else rowNodes.current.delete(index);
  }, []);

  const releaseManual = useCallback(() => {
    if (manualTimerRef.current !== null) {
      window.clearTimeout(manualTimerRef.current);
      manualTimerRef.current = null;
    }
    setIsManual(false);
  }, []);

  const handleLineSeek = useCallback(
    (seconds: number) => {
      releaseManual();
      onSeek(seconds);
    },
    [onSeek, releaseManual],
  );

  // Reset when the song changes (not on the first mount, where the row refs
  // have already registered during commit).
  const lyricsRef = useRef(lyrics);
  useEffect(() => {
    if (lyricsRef.current === lyrics) return;
    lyricsRef.current = lyrics;
    setActiveIndex(-1);
    activeIndexRef.current = -1;
    gapRef.current = false;
    gapAnchorRef.current = -1;
    setGapAnchor(-1);
    if (gapExitTimerRef.current !== null) {
      window.clearTimeout(gapExitTimerRef.current);
      gapExitTimerRef.current = null;
    }
    setGapExiting(false);
    setInGap(false);
    releaseManual();
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [lyrics, releaseManual]);

  useEffect(() => {
    return () => {
      if (gapExitTimerRef.current !== null) {
        window.clearTimeout(gapExitTimerRef.current);
        gapExitTimerRef.current = null;
      }
    };
  }, []);

  // Track the visible height so the active line can sit in the middle, with
  // the first and last lines able to reach the centre too.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const height = element.clientHeight;
      setPanelHeight((previous) => (Math.abs(previous - height) > 1 ? height : previous));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Progressive fill: one rAF loop, no React state per frame. The playback
  // clock is the source of truth; between 250 ms ticks the position is
  // interpolated with the current playback rate.
  useEffect(() => {
    if (!active || displayLines.length === 0) return;

    const clockMs = getPlaybackClockSnapshot().currentTime * 1000;
    const shownMs = shownRef.current;
    // Keep the interpolated position across pause / rate changes. A larger gap
    // is a seek, which the clock already reports.
    const seeded = Math.abs(shownMs - clockMs) < 800 ? Math.max(shownMs, clockMs) : clockMs;

    let raf = 0;
    let baseMs = seeded;
    let baseAt = performance.now();
    let lastNow = baseAt;
    let shown = seeded;
    let paintedIndex = -2;
    let activeParts: HTMLElement[] = [];
    let softApplied: string[] = [];
    let sungApplied: boolean[] = [];
    let singingPart = -1;

    const resetOtherLines = (index: number) => {
      rowNodes.current.forEach((node, lineIndex) => {
        if (lineIndex === index) return;
        const fill = lineIndex < index ? "1" : "0";
        const parts = node.querySelectorAll<HTMLElement>("[data-karaoke-part]");
        parts.forEach((part) => {
          part.style.setProperty("--lyric-fill", fill);
          part.style.setProperty("--lyric-soft", "0em");
          part.classList.remove("is-singing");
          part.classList.remove("is-sung");
        });
      });
    };

    const clearGlow = () => {
      if (singingPart < 0) return;
      activeParts[singingPart]?.classList.remove("is-singing");
      singingPart = -1;
    };

    const paint = (timeMs: number) => {
      shownRef.current = timeMs;
      const index = findActiveLineIndex(displayLines, timeMs);
      const gapWindow = getGapWindow(displayLines, timeMs, lyrics.durationMs);
      const gap = gapWindow !== null;
      if (gap !== gapRef.current) {
        gapRef.current = gap;
        if (gap) {
          // Remember which line sits before the dots, so the row stays in the
          // same place while it fades out after the silent part.
          gapAnchorRef.current = index;
          setGapAnchor(index);
          if (gapExitTimerRef.current !== null) {
            window.clearTimeout(gapExitTimerRef.current);
            gapExitTimerRef.current = null;
          }
          setGapExiting(false);
        } else {
          setGapExiting(true);
          if (gapExitTimerRef.current !== null) window.clearTimeout(gapExitTimerRef.current);
          gapExitTimerRef.current = window.setTimeout(() => {
            gapExitTimerRef.current = null;
            setGapExiting(false);
          }, 340);
        }
        setInGap(gap);
      }
      if (gapWindow) {
        // A direct jump between two gaps keeps `gap` true, so refresh the
        // anchor here as well; the row must stay after the line that owns it.
        if (gapAnchorRef.current !== index) {
          gapAnchorRef.current = index;
          setGapAnchor(index);
        }
        // Dots work like a tiny seekbar. Each dot owns one third of the silent
        // window and fills left to right as the gap plays: passed dots stay
        // filled, the leading dot carries the glow, and the sweep never loops.
        const dots = gapDotsRef.current?.children;
        if (dots && dots.length > 0) {
          const progress = Math.min(
            1,
            Math.max(
              0,
              (timeMs - gapWindow.startMs) /
                Math.max(1, gapWindow.endMs - gapWindow.startMs),
            ),
          );
          const segment = 1 / dots.length;
          const reduceMotion = prefersReducedMotion();
          for (let dotIndex = 0; dotIndex < dots.length; dotIndex += 1) {
            const dot = dots[dotIndex] as HTMLElement;
            const fill = Math.min(1, Math.max(0, (progress - dotIndex * segment) / segment));
            dot.style.opacity = "1";
            if (fill <= 0) {
              dot.style.background = "rgba(255,255,255,0.22)";
            } else if (fill >= 1) {
              dot.style.background = "rgba(255,255,255,0.96)";
            } else {
              const pct = fill * 100;
              const edge = 6;
              const from = Math.max(0, pct - edge);
              const to = Math.min(100, pct + edge);
              dot.style.background = `linear-gradient(90deg, rgba(255,255,255,0.96) 0%, rgba(255,255,255,0.96) ${from}%, rgba(255,255,255,0.22) ${to}%, rgba(255,255,255,0.22) 100%)`;
            }
            if (reduceMotion) {
              dot.style.boxShadow = "none";
              continue;
            }
            const leading = fill > 0 && fill < 1;
            const glow = leading ? 1 : fill >= 1 ? 0.34 : 0;
            dot.style.boxShadow =
              glow > 0.02
                ? `0 0 ${8 + glow * 8}px ${1 + glow * 2}px rgba(255,255,255,${0.12 + glow * 0.5}), 0 0 ${18 + glow * 12}px ${4 + glow * 5}px rgba(255,255,255,${0.04 + glow * 0.16})`
                : "none";
          }
        }
      }
      if (index !== paintedIndex || (activeParts[0] && !activeParts[0].isConnected)) {
        clearGlow();
        paintedIndex = index;
        activeParts =
          index >= 0
            ? Array.from(
                rowNodes.current.get(index)?.querySelectorAll<HTMLElement>("[data-karaoke-part]") ?? [],
              )
            : [];
        softApplied = new Array(activeParts.length).fill("");
        sungApplied = new Array(activeParts.length).fill(false);
        resetOtherLines(index);
        if (index !== activeIndexRef.current) {
          activeIndexRef.current = index;
          setActiveIndex(index);
        }
      }
      if (index < 0) return;

      const fills = getPartFills(displayLines[index], timeMs);
      let tip = -1;
      for (let partIndex = 0; partIndex < activeParts.length; partIndex += 1) {
        const element = activeParts[partIndex];
        if (!element) continue;
        const fill = fills[partIndex] ?? 0;
        element.style.setProperty("--lyric-fill", String(fill));

        // The reveal edge is feathered only while a part is mid-fill, so a
        // pending part is never accidentally lit and a finished part is
        // solidly white.
        const soft = fill > 0 && fill < 1 ? "0.55em" : "0em";
        if (softApplied[partIndex] !== soft) {
          softApplied[partIndex] = soft;
          element.style.setProperty("--lyric-soft", soft);
        }

        // Every part that has started is "sung" and keeps a faint halo; the
        // trail of light grows along the line with the voice. Line-synced
        // documents spread their line window across the words, so a halo per
        // word is still meaningful and the glow is reserved for word-level
        // data to avoid lighting a single untimed part at once.
        const sung = wordSynced && fill > 0;
        if (sung !== sungApplied[partIndex]) {
          sungApplied[partIndex] = sung;
          element.classList.toggle("is-sung", sung);
        }

        if (sung) tip = partIndex;
      }

      // A single glow travels with the voice: only the part being sung right
      // now carries it, and CSS fades it out when the next part starts.
      if (tip !== singingPart) {
        clearGlow();
        if (tip >= 0) {
          activeParts[tip]?.classList.add("is-singing");
          singingPart = tip;
        }
      }
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const delta = Math.min(120, Math.max(0, now - lastNow));
      lastNow = now;

      const target = baseMs + (now - baseAt) * playbackRate;
      // A jump means a seek (or the start of a new pass): follow it directly.
      if (Math.abs(target - shown) > 400) {
        shown = target;
      } else {
        shown += (target - shown) * (1 - Math.exp(-delta / 90));
      }
      paint(shown);
    };

    const unsubscribe = subscribePlaybackClock(() => {
      baseMs = getPlaybackClockSnapshot().currentTime * 1000;
      baseAt = performance.now();
      // Nothing moves while paused, so one repaint per clock update is enough.
      if (!isPlaying) paint(baseMs);
    });

    if (!isPlaying) {
      paint(seeded);
      return unsubscribe;
    }

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      unsubscribe();
    };
  }, [active, displayLines, isPlaying, playbackRate, wordSynced, inGap, gapAnchor]);

  // Keep the active line (or the gap dots) centred. While the listener is
  // scrolling, auto-follow stays paused; it resumes after 5 seconds of rest.
  useEffect(() => {
    if (!active) return;
    if (isManual || gapExiting) return;

    const container = scrollRef.current;
    const node = rowNodes.current.get(activeIndex);
    if (!container || activeIndex < 0) return;

    const containerRect = container.getBoundingClientRect();
    const nodeRect = node?.getBoundingClientRect() ?? {
      top: 0,
      height: 0,
      bottom: 0,
    };
    const delta = nodeRect.top + nodeRect.height / 2 - (containerRect.top + containerRect.height / 2);
    const target = container.scrollTop + delta;
    const max = Math.max(0, container.scrollHeight - container.clientHeight);
    const to = Math.min(max, Math.max(0, target));
    const from = container.scrollTop;

    if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    if (Math.abs(to - from) < 1 || prefersReducedMotion()) {
      container.scrollTop = to;
      return;
    }

    const start = performance.now();
    const duration = 460;
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      container.scrollTop = from + (to - from) * eased;
      scrollRafRef.current = progress < 1 ? requestAnimationFrame(step) : null;
    };
    scrollRafRef.current = requestAnimationFrame(step);
  }, [activeIndex, active, panelHeight, displayLines, isManual, gapExiting]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
      if (manualTimerRef.current !== null) window.clearTimeout(manualTimerRef.current);
    };
  }, []);

  const markManual = useCallback(() => {
    setIsManual(true);
    if (manualTimerRef.current !== null) window.clearTimeout(manualTimerRef.current);
    manualTimerRef.current = window.setTimeout(() => {
      manualTimerRef.current = null;
      setIsManual(false);
    }, 5000);
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
  }, []);

  const isRtl = isRtlLanguage(lyrics.language);
  const hasTimedLines = displayLines.length > 0;

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* Toolbar: only the T (romanized/Hinglish) toggle remains. */}
      {hasRomanization && (
        <div className="relative z-30 flex items-center justify-end gap-2 pb-2 shrink-0 px-1">
          <button
            type="button"
            onClick={() => updatePrefs({ romanization: !prefsState.romanization })}
            aria-pressed={prefsState.romanization}
            title={prefsState.romanization ? "Show original script" : "Show romanized (Hinglish) lyrics"}
            className={`p-1.5 rounded-full transition-colors cursor-pointer ${
              prefsState.romanization
                ? "bg-white/10 text-white"
                : "text-neutral-500 hover:text-white hover:bg-white/5"
            }`}
          >
            <Type className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {error && (
        <p className="px-1 pb-1.5 text-[10px] text-amber-400/90 shrink-0">{error}</p>
      )}
      {transcriptDisabled && (
        <p className="px-1 pb-1.5 text-[10px] text-amber-400/90 shrink-0">
          transcription disabled: no API key
        </p>
      )}
      {transcriptError && (
        <p className="px-1 pb-1.5 text-[10px] text-amber-400/90 shrink-0">
          {transcriptError}
        </p>
      )}

      <div
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden lyrics-scroll touch-pan-y px-1 sm:px-2"
        dir={isRtl ? "rtl" : "ltr"}
        onWheel={markManual}
        onTouchStart={markManual}
        onTouchMove={markManual}
        onPointerDown={markManual}
      >
        {!hasTimedLines && plainLines.length > 0 ? (
          <div className="h-full flex flex-col items-center justify-center gap-2 py-8 text-center">
            <p className="text-[10px] uppercase tracking-[0.18em] font-semibold text-neutral-500">
              Plain lyrics · not synced
            </p>
            {plainLines.map((line, index) => (
              <p
                key={`${index}-${line.slice(0, 12)}`}
                className="text-sm md:text-base text-neutral-300 leading-relaxed max-w-xl"
                dir="auto"
              >
                {line}
              </p>
            ))}
          </div>
        ) : !hasTimedLines ? (
          <div className="h-full flex flex-col items-center justify-center gap-2 text-center">
            <p className="text-sm font-semibold text-neutral-300">Lyrics not available</p>
            <p className="text-xs text-neutral-500">Enjoy the music</p>
          </div>
        ) : (
          <div
            className="flex flex-col gap-1.5 md:gap-2.5"
            style={{
              paddingTop: panelHeight / 2,
              paddingBottom: panelHeight / 2,
            }}
          >
            {(() => {
              const showGapRow = inGap || gapExiting;
              const gapInsertAt = showGapRow
                ? Math.max(0, gapAnchor + 1)
                : activeIndex >= 0
                  ? activeIndex + 1
                  : 0;
              const gapRow = (
                <div
                  ref={gapRowRef}
                  data-gap-row
                  className="flex items-center justify-center overflow-hidden py-4 md:py-5"
                  style={{
                    maxHeight: gapExiting ? 0 : 64,
                    opacity: gapExiting ? 0 : 1,
                    paddingTop: gapExiting ? 0 : undefined,
                    paddingBottom: gapExiting ? 0 : undefined,
                    transition: "opacity 260ms ease, max-height 340ms ease, padding 340ms ease",
                  }}
                  aria-label="No lyrics playing"
                  aria-hidden={gapExiting || undefined}
                >
                  <span
                    ref={gapDotsRef}
                    className="shubhu-gap-dots flex items-center gap-2"
                    aria-hidden="true"
                  >
                    <span className="h-2.5 w-2.5 rounded-full bg-white" style={{ animation: "none" }} />
                    <span className="h-2.5 w-2.5 rounded-full bg-white" style={{ animation: "none" }} />
                    <span className="h-2.5 w-2.5 rounded-full bg-white" style={{ animation: "none" }} />
                  </span>
                </div>
              );
              return (
                <>
                  {displayLines.map((line, index) => {
                    const distance = inGap
                      ? index < gapInsertAt
                        ? gapInsertAt - index
                        : index - gapInsertAt + 1
                      : Math.abs(index - activeIndex);
                    return (
                      <React.Fragment key={`${line.id}-${index}`}>
                        {showGapRow && index === gapInsertAt && gapRow}
                        <KaraokeRow
                          line={line}
                          index={index}
                          isActive={!inGap && index === activeIndex}
                          distance={distance}
                          past={activeIndex >= 0 && index < activeIndex}
                          browsing={isManual}
                          translation={
                            showTranslation && translationLang
                              ? line.translations[translationLang] ?? ""
                              : ""
                          }
                          registerRow={registerRow}
                          onSeek={handleLineSeek}
                        />
                      </React.Fragment>
                    );
                  })}
                  {showGapRow && gapInsertAt >= displayLines.length && gapRow}
                </>
              );
            })()}
          </div>
        )}
      </div>

      {source?.attribution && (
        <div className="shrink-0 pt-1 text-center text-[10px] text-neutral-500 select-none">
          <span>{source.attribution.text}</span>
          {source.attribution.submitter && (
            <span> · submitted by {source.attribution.submitter}</span>
          )}
        </div>
      )}
    </div>
  );
}
