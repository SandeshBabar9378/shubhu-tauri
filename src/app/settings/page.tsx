"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronDown,
  Check,
  Sparkles,
  Palette,
  Smartphone,
  User,
  Fingerprint,
  Copy,
  Download,
  Gauge,
  Headphones,
  Volume2,
  AudioLines,
  MoveHorizontal,
  Radio,
  RefreshCw,
  Sun,
  Redo,
  Settings,
  type LucideIcon,
} from "lucide-react";
import { useAppShell } from "@/context/AppShellContext";

// Shubhu native Android bridge type declaration.
// Exposed as window.ShubhuNative in the Tauri/android shell.
declare global {
  interface Window {
    ShubhuNative?: {
      initialize(): string;
      setSource(src: string, title: string, artist: string, artworkUrl: string): string;
      play(): string;
      pause(): string;
      seekTo(position: number): string;
      setRate(rate: number): string;
      getState(): string;
      diagnostics(): string;
      openNotificationSettings(): string;
      publicStorageStatus(): string;
      requestPublicStorageAccess(): string;
      resolveStream(videoId: string, quality: string): string;
      selfTest(videoId: string, quality: string): string;
      playDirectUrl(url: string, title: string, artist: string, artworkUrl: string): string;
      uploadLocalAudio(trackId: string, offset: number, base64Chunk: string, last: boolean): string;
      setDownloadTitle(jobId: string, title: string): string;
      startDownload(jobId: string, videoId: string, quality: string): string;
      getDownloadState(jobId: string): string;
      readDownloadChunk(jobId: string, offset: number, length: number): string;
      finishDownload(jobId: string): string;
      cancelDownload(jobId: string): string;
      scanLocalMusic(): string;
      rescanLocalMusic(): string;
      checkAudioPermission(): string;
      requestAudioPermission(): string;
      openAudioPermissionSettings(): string;
      getStorageStatus(): string;
      getLastScanResult(): string;
      exportDownloadedAudio(trackId: string, title: string, category: string, folder: string, mimeType: string): string;
    };
  }
}
import { DownloadSettings } from "@/components/DownloadSettings";
import { AiAssistantSettings } from "@/components/settings/AiAssistantSettings";
import { usePlayer } from "@/context/PlayerContext";
import { useTheme, type ThemeId } from "@/context/ThemeContext";
import {
  getSavedPhoneLayoutTheme,
  OG_PREV_THEME_KEY,
  type PhoneThemeId,
} from "@/lib/theme";
import { useImageQuality, type ImageQuality } from "@/hooks/useImageQuality";
import { useAudioQuality, type AudioQuality } from "@/hooks/useAudioQuality";
import {
  useSwipeDirection,
  type SwipeAction,
  type SwipeSideKey,
} from "@/hooks/useSwipeDirection";
import { useHomeMode } from "@/hooks/useHomeMode";
import { useFeedbackSound } from "@/hooks/useFeedbackSound";
import { useMiniPlayerSwipePreference } from "@/hooks/useMiniPlayerSwipePreference";
import {
  downloadLocationLabel,
  refreshDownloadPermission,
  useDownloadPermissionSnapshot,
} from "@/lib/downloadPermission";
import { usePodcastsEnabled } from "@/hooks/usePodcastsEnabled";
import { useRadioEnabled, useRadioSearchEnabled } from "@/hooks/useRadioEnabled";
import {
  useNowPlayingColor,
  type NowPlayingColorSource,
} from "@/hooks/useNowPlayingColor";
import {
  useOgAccent,
  OG_ACCENT_OPTIONS,
  type OgAccentId,
} from "@/hooks/useOgAccent";
import { TransitionControls } from "@/components/settings/TransitionControls";
import { playFeedbackTick, showSettingSaved } from "@/lib/settingsFeedback";
import { AvatarStudio } from "@/components/avatar/AvatarStudio";
import { UserAvatar } from "@/components/avatar/UserAvatar";
import { AccountSection } from "@/components/AccountSection";
import { InstallAppCard } from "@/components/InstallAppCard";
import { promptInstall, useInstallState } from "@/lib/pwaInstall";

const THEMES: { id: ThemeId; name: string; description: string; swatch: string }[] = [
  {
    id: "ocean",
    name: "Ocean Glow",
    description: "Oceanic Teal · Luminous",
    swatch: "var(--swatch-ocean)",
  },
  {
    id: "aurora",
    name: "Aurora Glow",
    description: "Midnight Violet · Atmospheric",
    swatch: "var(--swatch-aurora)",
  },
  {
    id: "graphite",
    name: "Graphite Ivory",
    description: "Muted Greige · Restrained Sage",
    swatch: "var(--swatch-graphite)",
  },
  {
    id: "og",
    name: "OG",
    description: "Classic phone Home · 5 accent colours",
    swatch: "var(--swatch-og)",
  },
];

// Phone Old / New / Apple layouts only switch between these two theme colours.
const PHONE_LAYOUT_THEME_OPTIONS: {
  id: PhoneThemeId;
  name: string;
  swatch: string;
}[] = [
  { id: "ocean", name: "Ocean Glow", swatch: "var(--swatch-ocean)" },
  { id: "aurora", name: "Aurora Glow", swatch: "var(--swatch-aurora)" },
];

const NAV: { id: string; label: string; icon: LucideIcon }[] = [
  { id: "install", label: "Get the app", icon: Smartphone },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "playback", label: "Playback", icon: AudioLines },
  { id: "local-music", label: "Local Music", icon: Smartphone },
  { id: "data", label: "Data usage", icon: Gauge },
  { id: "ai-assistant", label: "AI Assistant", icon: Sparkles },
  { id: "profile", label: "Your profile", icon: Sparkles },
];

// Phone Settings has its own shorter section strip; it renders this view.
const OG_NAV: typeof NAV = [
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "playback", label: "Playback", icon: AudioLines },
  { id: "data", label: "Data", icon: Gauge },
  { id: "ai-assistant", label: "AI Assistant", icon: Sparkles },
  { id: "profile", label: "Profile", icon: User },
];

// Hidden Advanced settings: 7 taps on the header avatar unlock it for good.
const ADV_UNLOCKED_KEY = "shubhu_og_advanced_unlocked";
const ADV_ENABLED_KEY = "shubhu_og_advanced_enabled";
const ADV_TAPS_TO_UNLOCK = 7;

const IMAGE_QUALITY_OPTIONS: {
  id: ImageQuality;
  name: string;
  description: string;
  badge: string;
  impact: string;
}[] = [
  {
    id: "data-saver",
    name: "Data saver",
    description: "Chhoti artwork, kam data. Thumbnail aur player cover halki load hongi.",
    badge: "Data saver on",
    impact: "~low data",
  },
  {
    id: "balanced",
    name: "Balanced",
    description: "Aaj ki recommended setting. Cover saaf dikhega, data bhi kam lagega.",
    badge: "Standard",
    impact: "~medium",
  },
  {
    id: "high",
    name: "High quality",
    description: "Bada, sharp artwork. Data zyada lagega, WiFi par best.",
    badge: "Sharp artwork on",
    impact: "~high",
  },
];

const IMAGE_SAVED_MESSAGES: Record<ImageQuality, string> = {
  "data-saver": "Data saver on, thumbnails halki load hongi",
  balanced: "Balanced artwork on, data bhi kam lagega",
  high: "High quality artwork on, sharp covers",
};

const AUDIO_SAVED_MESSAGES: Record<AudioQuality, string> = {
  high: "Audio quality: High, best sound",
  medium: "Audio quality: Medium, balanced data",
  low: "Audio quality: Low, data bachega",
};

const AUDIO_QUALITY_OPTIONS: {
  id: AudioQuality;
  name: string;
  description: string;
  detail: string;
}[] = [
  {
    id: "low",
    name: "Low",
    description: "About 32–40 kbps Opus",
    detail: "Smallest files — roughly 1–1.5 MB per song",
  },
  {
    id: "medium",
    name: "Medium",
    description: "About 128 kbps",
    detail: "The sweet spot for everyday phone listening",
  },
  {
    id: "high",
    name: "High",
    description: "Peak audio — 256–320 kbps",
    detail: "Source quality with no extra compression",
  },
];

const HOME_MODE_OPTIONS: {
  id: "old" | "new" | "apple";
  name: string;
  description: string;
}[] = [
  {
    id: "old",
    name: "Old",
    description: "The earlier Home layout",
  },
  {
    id: "new",
    name: "New",
    description: "The Home layout you see today",
  },
  {
    id: "apple",
    name: "Apple",
    description: "Apple-style Home layout",
  },
];

interface SectionCardProps {
  id: string;
  icon: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}

function SectionCard({ id, icon, title, description, action, children }: SectionCardProps) {
  return (
    <section id={id} className="scroll-mt-6">
      <div className="shubhu-card-surface overflow-hidden rounded-3xl border shadow-[0_24px_60px_-32px_rgba(var(--mp-shadow-rgb),0.85)] backdrop-blur-sm">
        <div className="flex items-start gap-3.5 border-b border-[var(--theme-border)] p-5 sm:gap-4 sm:p-6">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-emerald-500/10 text-emerald-400 ring-1 ring-inset ring-emerald-500/20">
            {icon}
          </span>
          <div className="min-w-0 flex-1 pt-0.5">
            <h2 className="text-base font-semibold tracking-tight text-white sm:text-lg">{title}</h2>
            {description ? (
              <p className="mt-0.5 text-xs leading-relaxed text-neutral-400 sm:text-[13px]">{description}</p>
            ) : null}
          </div>
          {action ? <div className="shrink-0">{action}</div> : null}
        </div>
        <div className="p-5 sm:p-6">{children}</div>
      </div>
    </section>
  );
}

/** "Feedback sound" switch, shown by the phone and desktop Appearance cards. */
function FeedbackSoundRow({
  enabled,
  onToggle,
}: {
  enabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      onClick={onToggle}
      className="flex w-full items-center gap-3 rounded-2xl border border-neutral-800/80 bg-neutral-950/40 p-3 text-left transition-all active:scale-[0.99] cursor-pointer"
    >
      <span
        className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl border ${
          enabled
            ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
            : "border-neutral-800 bg-neutral-900/60 text-neutral-500"
        }`}
      >
        <Volume2 className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold text-neutral-200">Feedback sound</span>
        <span className="mt-0.5 block text-[11px] leading-snug text-neutral-500">
          Chhota tick jab koi setting badle. Default off.
        </span>
      </span>
      <span
        aria-hidden="true"
        className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors ${
          enabled ? "border-emerald-400 bg-emerald-500/80" : "border-neutral-700 bg-neutral-800"
        }`}
      >
        <span
          className={`absolute h-4 w-4 rounded-full bg-white shadow transition-transform ${
            enabled ? "translate-x-[1.15rem]" : "translate-x-1"
          }`}
        />
      </span>
    </button>
  );
}

/** "Show Podcasts" switch. Default OFF — most listeners don't use podcasts.
 *  ON reveals the Podcasts sidebar entry + search section. Library and
 *  saved shows are never affected either way. */
function PodcastsRow({
  enabled,
  onToggle,
}: {
  enabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      onClick={onToggle}
      className="flex w-full items-center gap-3 rounded-2xl border border-neutral-800/80 bg-neutral-950/40 p-3 text-left transition-all active:scale-[0.99] cursor-pointer"
    >
      <span
        className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl border ${
          enabled
            ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
            : "border-neutral-800 bg-neutral-900/60 text-neutral-500"
        }`}
      >
        <AudioLines className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold text-neutral-200">Podcasts</span>
        <span className="mt-0.5 block text-[11px] leading-snug text-neutral-500">
          {enabled
            ? "ON hai — sidebar aur search mein Podcasts dikhenge. Search karke shows save bhi kar sakte ho."
            : "OFF hai — Podcasts chhupe rahenge. ON karke search aur save kar sakte ho. Library filter aur saved shows waise hi rahenge."}
        </span>
      </span>
      <span
        aria-hidden="true"
        className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors ${
          enabled ? "border-emerald-400 bg-emerald-500/80" : "border-neutral-700 bg-neutral-800"
        }`}
      >
        <span
          className={`absolute h-4 w-4 rounded-full bg-white shadow transition-transform ${
            enabled ? "translate-x-[1.15rem]" : "translate-x-1"
          }`}
        />
      </span>
    </button>
  );
}

/** "Show Radio" switch — laptop settings only. ON shows Radio in the left sidebar. */
function RadioRow({
  enabled,
  onToggle,
}: {
  enabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      onClick={onToggle}
      data-setting="radio"
      className="flex w-full items-center gap-3 rounded-2xl border border-neutral-800/80 bg-neutral-950/40 p-3 text-left transition-all active:scale-[0.99] cursor-pointer"
    >
      <span
        className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl border ${
          enabled
            ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
            : "border-neutral-800 bg-neutral-900/60 text-neutral-500"
        }`}
      >
        <Radio className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold text-neutral-200">Radio</span>
        <span className="mt-0.5 block text-[11px] leading-snug text-neutral-500">
          {enabled
            ? "ON hai — left sidebar aur Search page mein Radio dikhega. Live stations seedhe wahan se sun sakte ho."
            : "OFF hai — Radio sidebar aur Search page mein chhupa rahega. ON karke dono jagah se live radio khol sakte ho."}
        </span>
      </span>
      <span
        aria-hidden="true"
        className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors ${
          enabled ? "border-emerald-400 bg-emerald-500/80" : "border-neutral-700 bg-neutral-800"
        }`}
      >
        <span
          className={`absolute h-4 w-4 rounded-full bg-white shadow transition-transform ${
            enabled ? "translate-x-[1.15rem]" : "translate-x-1"
          }`}
        />
      </span>
    </button>
  );
}

/** "Now Playing color" choice: album thumbnail colour or theme colour. */
function NowPlayingColorRow({
  source,
  onChange,
}: {
  source: NowPlayingColorSource;
  onChange: (source: NowPlayingColorSource) => void;
}) {
  const options: { id: NowPlayingColorSource; name: string; hint: string }[] = [
    { id: "album", name: "Album", hint: "Thumbnail ke rang se" },
    { id: "theme", name: "Theme", hint: "Theme ke rang se" },
  ];
  return (
    <div className="rounded-2xl border border-neutral-800/80 bg-neutral-950/40 p-3">
      <div className="flex items-center gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-neutral-800 bg-neutral-900/60 text-neutral-400">
          <Sparkles className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-semibold text-neutral-200">Now Playing color</span>
          <span className="mt-0.5 block text-[11px] leading-snug text-neutral-500">
            Full-screen lyrics background — album cover ya theme.
          </span>
        </span>
      </div>
      <div className="mt-2.5 grid grid-cols-2 gap-2">
        {options.map((option) => {
          const selected = source === option.id;
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => onChange(option.id)}
              aria-pressed={selected}
              className={`rounded-xl border px-3 py-2 text-left transition-all cursor-pointer ${
                selected
                  ? "border-emerald-400/70 bg-emerald-500/[0.08] ring-1 ring-emerald-500/30"
                  : "border-neutral-800/80 bg-neutral-950/40 active:scale-[0.99]"
              }`}
            >
              <span className={`block text-[12px] font-semibold ${selected ? "text-white" : "text-neutral-300"}`}>
                {option.name}
              </span>
              <span className="mt-0.5 block text-[10px] leading-snug text-neutral-500">{option.hint}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface ColorPickerOption<T extends string> {
  id: T;
  name: string;
  swatch: string;
}

/**
 * Pill dropdown used by the phone Settings card: the trigger shows the current
 * colour dot + name, and the floating menu lists each colour with its dot on
 * the left of the name (no native OS select popup).
 */
function ColorPicker<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: readonly ColorPickerOption<T>[];
  onChange: (id: T) => void;
  ariaLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const current = options.find((option) => option.id === value) ?? options[0];

  // Close on an outside press or Escape while the menu is open.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // Move focus into the menu so arrow keys work straight away.
  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const target =
      list?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]') ??
      list?.querySelector<HTMLElement>('[role="option"]');
    target?.focus();
  }, [open]);

  const focusOption = (edge: "first" | "last" | number) => {
    const list = listRef.current;
    if (!list) return;
    const items = Array.from(list.querySelectorAll<HTMLElement>('[role="option"]'));
    if (items.length === 0) return;
    if (edge === "first") {
      items[0].focus();
      return;
    }
    if (edge === "last") {
      items[items.length - 1].focus();
      return;
    }
    const activeIndex = items.indexOf(document.activeElement as HTMLElement);
    const nextIndex = (activeIndex + edge + items.length) % items.length;
    items[nextIndex].focus();
  };

  return (
    <div ref={rootRef} className="shubhu-og-set-picker">
      <button
        ref={buttonRef}
        type="button"
        className="shubhu-og-set-select"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((wasOpen) => !wasOpen)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span
          aria-hidden="true"
          className="shubhu-og-set-dot"
          style={{ background: current.swatch }}
        />
        <span className="shubhu-og-set-select-value">{current.name}</span>
        <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
      {open ? (
        <div
          ref={listRef}
          role="listbox"
          aria-label={ariaLabel}
          className="shubhu-og-set-menu"
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              focusOption(1);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              focusOption(-1);
            } else if (event.key === "Home") {
              event.preventDefault();
              focusOption("first");
            } else if (event.key === "End") {
              event.preventDefault();
              focusOption("last");
            } else if (event.key === "Enter" || event.key === " ") {
              // Activate the focused option explicitly (role="option" on a
              // button does not consistently fire click on every engine).
              event.preventDefault();
              const active = document.activeElement as HTMLElement | null;
              if (active?.getAttribute("role") === "option") active.click();
            } else if (event.key === "Tab") {
              setOpen(false);
              buttonRef.current?.focus();
            }
          }}
        >
          {options.map((option) => {
            const selected = option.id === value;
            return (
              <button
                key={option.id}
                type="button"
                role="option"
                aria-selected={selected}
                tabIndex={-1}
                className="shubhu-og-set-option"
                onClick={() => {
                  setOpen(false);
                  buttonRef.current?.focus();
                  if (!selected) onChange(option.id);
                }}
              >
                <span
                  aria-hidden="true"
                  className="shubhu-og-set-dot"
                  style={{ background: option.swatch }}
                />
                <span className="shubhu-og-set-option-name">{option.name}</span>
                {selected ? <Check aria-hidden="true" className="h-3.5 w-3.5" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** Text-only dropdown for per-direction song swipe actions. */
function SwipeActionPicker({
  value,
  onChange,
  ariaLabel,
}: {
  value: SwipeAction;
  onChange: (id: SwipeAction) => void;
  ariaLabel: string;
}) {
  const options: readonly { id: SwipeAction; name: string }[] = [
    { id: "next", name: "Play next" },
    { id: "playlist", name: "Add to playlist" },
  ];
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const current = options.find((option) => option.id === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const target =
      list?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]') ??
      list?.querySelector<HTMLElement>('[role="option"]');
    target?.focus();
  }, [open]);

  return (
    <div ref={rootRef} className="shubhu-og-set-picker">
      <button
        ref={buttonRef}
        type="button"
        className="shubhu-og-set-select"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((wasOpen) => !wasOpen)}
      >
        <span className="shubhu-og-set-select-value">{current.name}</span>
        <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
      {open ? (
        <div
          ref={listRef}
          role="listbox"
          aria-label={ariaLabel}
          className="shubhu-og-set-menu"
        >
          {options.map((option) => {
            const selected = option.id === value;
            return (
              <button
                key={option.id}
                type="button"
                role="option"
                aria-selected={selected}
                tabIndex={-1}
                className="shubhu-og-set-option"
                onClick={() => {
                  setOpen(false);
                  buttonRef.current?.focus();
                  if (!selected) onChange(option.id);
                }}
              >
                <span className="shubhu-og-set-option-name">{option.name}</span>
                {selected ? <Check aria-hidden="true" className="h-3.5 w-3.5" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** Compact label + switch row used by the OG Settings skeleton. */
function OgToggleRow({
  label,
  description,
  enabled,
  onToggle,
  pulseKey,
  dataSetting,
}: {
  label: string;
  description?: string;
  enabled: boolean;
  onToggle: () => void;
  /** Change this number to replay the squash animation on the switch. */
  pulseKey?: number;
  /** Optional hook for settings selectors/tests. */
  dataSetting?: string;
}) {
  const descriptionId = useId();
  return (
    <div className="shubhu-og-set-row">
      {description ? (
        <span className="min-w-0">
          <span className="shubhu-og-set-label block">{label}</span>
          <span id={descriptionId} className="shubhu-og-set-muted mt-1 block text-left">{description}</span>
        </span>
      ) : <span className="shubhu-og-set-label">{label}</span>}
      <button
        key={pulseKey}
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={label}
        aria-describedby={description ? descriptionId : undefined}
        data-setting={dataSetting}
        onClick={onToggle}
        className={`shubhu-og-set-switch ${enabled ? "is-on" : ""} ${
          pulseKey ? "is-squashing" : ""
        }`}
      >
        <span />
      </button>
    </div>
  );
}

function MiniPlayerSwipeSetting({ og = false }: { og?: boolean }) {
  const { enabled, setEnabled } = useMiniPlayerSwipePreference();
  const descriptionId = useId();
  const label = "Mini player swipe gestures";
  const description = "Swipe left or right to change tracks.";
  const toggle = () => setEnabled(!enabled);

  if (og) return <OgToggleRow label={label} description={description} enabled={enabled} onToggle={toggle} />;

  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={label}
      aria-describedby={descriptionId}
      onClick={toggle}
      className="mt-3 flex w-full cursor-pointer items-center gap-3 rounded-2xl border border-neutral-800/80 bg-neutral-950/40 p-3 text-left transition-all active:scale-[0.99]"
    >
      <span aria-hidden="true" className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl border ${enabled ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300" : "border-neutral-800 bg-neutral-900/60 text-neutral-500"}`}>
        <MoveHorizontal className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold text-neutral-200">{label}</span>
        <span id={descriptionId} className="mt-0.5 block text-[11px] leading-snug text-neutral-500">{description}</span>
      </span>
      <span aria-hidden="true" className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors ${enabled ? "border-emerald-400 bg-emerald-500/80" : "border-neutral-700 bg-neutral-800"}`}>
        <span className={`absolute h-4 w-4 rounded-full bg-white shadow transition-transform ${enabled ? "translate-x-[1.15rem]" : "translate-x-1"}`} />
      </span>
    </button>
  );
}

export default function SettingsPage() {
  const { detailBack: goBack } = useAppShell();
  const { user, updateUser } = usePlayer();
  const { theme, setTheme } = useTheme();
  const { quality, setQuality } = useImageQuality();
  const { quality: audioQuality, setQuality: setAudioQuality } = useAudioQuality();
  const { actions: swipeActions, setAction: setSwipeAction } = useSwipeDirection();
  const { mode: homeMode, setMode: setHomeMode } = useHomeMode();
  const { enabled: feedbackSound, setEnabled: setFeedbackSound } = useFeedbackSound();
  const { enabled: podcastsEnabled, setEnabled: setPodcastsEnabled } = usePodcastsEnabled();
  const { enabled: radioEnabled, setEnabled: setRadioEnabled } = useRadioEnabled();
  const { enabled: radioSearchEnabled, setEnabled: setRadioSearchEnabled } = useRadioSearchEnabled();
  const { source: nowPlayingColorSource, setSource: setNowPlayingColorSource } = useNowPlayingColor();
  const { accent: ogAccent, setAccent: setOgAccent } = useOgAccent();
  const { installed, canPrompt, ios } = useInstallState();
  const [username, setUsername] = useState("");
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [activeSection, setActiveSection] = useState("install");
  // Advanced settings stay hidden until the avatar gets 7 quick taps.
  const [advUnlocked, setAdvUnlocked] = useState(false);
  const downloadPermission = useDownloadPermissionSnapshot();
  const downloadLocation = downloadLocationLabel(downloadPermission);
  const [scanStatus, setScanStatus] = useState("Ready");
  const [permissionStatus, setPermissionStatus] = useState("Not requested");
  const [hasAudioPermission, setHasAudioPermission] = useState(false);
  const [advEnabled, setAdvEnabled] = useState(false);
  const [advSquash, setAdvSquash] = useState(0);
  const advTaps = useRef(0);
  const advTapTimer = useRef<number | null>(null);
  const avatarSingleTimer = useRef<number | null>(null);
  // Ignore scroll-spy updates while a chip jump is still animating.
  const scrollJumpUntil = useRef(0);
  const mobileNavRef = useRef<HTMLElement | null>(null);

  // Read-only Downloads row: keep the path / permission status fresh, also
  // after returning from Android App Settings.
  useEffect(() => {
    refreshDownloadPermission();
    const onVisible = () => {
      if (document.visibilityState === "visible") refreshDownloadPermission();
    };
    window.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      window.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, []);

  // Restore the saved unlock + toggle state after mount (localStorage only).
  useEffect(() => {
    queueMicrotask(() => {
      try {
        const unlocked = window.localStorage.getItem(ADV_UNLOCKED_KEY) === "1";
        const enabled = window.localStorage.getItem(ADV_ENABLED_KEY) === "1";
        setAdvUnlocked(unlocked);
        setAdvEnabled(unlocked && enabled);
      } catch {
        // Storage blocked: Advanced stays hidden for this session.
      }
    });
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      setUsername(user?.username || "");
    });
  }, [user?.username, user?.avatar]);

  // Advanced toggle: squash animation + persist on/off.
  const handleAdvancedToggle = () => {
    const next = !advEnabled;
    setAdvEnabled(next);
    setAdvSquash((n) => n + 1);
    try {
      window.localStorage.setItem(ADV_ENABLED_KEY, next ? "1" : "0");
    } catch {
      // Storage blocked: the toggle still works for this session.
    }
    announce(next ? "Advanced settings on" : "Advanced settings off");
  };

  /**
   * Header avatar: normally jumps to Profile. Seven quick taps unlock the
   * hidden Advanced settings permanently and show a confirmation toast.
   */
  const handleAvatarClick = () => {
    if (advUnlocked) {
      scrollToSection("profile");
      return;
    }
    if (avatarSingleTimer.current) {
      window.clearTimeout(avatarSingleTimer.current);
      avatarSingleTimer.current = null;
    }
    advTaps.current += 1;
    if (advTapTimer.current) window.clearTimeout(advTapTimer.current);

    if (advTaps.current >= ADV_TAPS_TO_UNLOCK) {
      advTaps.current = 0;
      try {
        window.localStorage.setItem(ADV_UNLOCKED_KEY, "1");
        window.localStorage.setItem(ADV_ENABLED_KEY, "1");
      } catch {
        // Storage blocked: unlock lasts for this session only.
      }
      setAdvUnlocked(true);
      setAdvEnabled(true);
      setAdvSquash((n) => n + 1);
      playFeedbackTick();
      showSettingSaved("Advanced settings on");
      return;
    }

    advTapTimer.current = window.setTimeout(() => {
      advTaps.current = 0;
    }, 1400);

    // Wait briefly so a burst of taps does not scroll to Profile each time.
    avatarSingleTimer.current = window.setTimeout(() => {
      scrollToSection("profile");
    }, 320);
  };

  // Keep the section chips in sync with the part of the page on screen.
  useEffect(() => {
    const sections = Array.from(document.querySelectorAll<HTMLElement>("section[id]")).filter(
      (section) => section.getClientRects().length > 0,
    );
    if (sections.length === 0) return;

    let scrollEl = sections[0].parentElement;
    while (scrollEl && scrollEl !== document.body) {
      if (/(auto|scroll)/.test(getComputedStyle(scrollEl).overflowY)) break;
      scrollEl = scrollEl.parentElement;
    }
    if (!scrollEl || scrollEl === document.body) return;
    const scroller: HTMLElement = scrollEl;

    const syncActiveSection = () => {
      if (Date.now() < scrollJumpUntil.current) return;
      const marker = scroller.getBoundingClientRect().top + 140;
      let current = sections[0].id;
      for (const section of sections) {
        if (section.getBoundingClientRect().top <= marker) current = section.id;
      }
      setActiveSection(current);
    };

    scroller.addEventListener("scroll", syncActiveSection, { passive: true });
    return () => scroller.removeEventListener("scroll", syncActiveSection);
  }, [advUnlocked]);

  // Keep the highlighted chip visible in the horizontal strip.
  useEffect(() => {
    const nav = mobileNavRef.current;
    if (!nav) return;
    const chip = nav.querySelector<HTMLElement>(`[data-section="${activeSection}"]`);
    if (!chip) return;
    const left = chip.offsetLeft - (nav.clientWidth - chip.offsetWidth) / 2;
    nav.scrollTo({ left: Math.max(0, left), behavior: "smooth" });
  }, [activeSection]);

  /**
   * One place for save feedback: the global toast plus the optional tick. The
   * tick only fires inside this click handler, so autoplay policies allow it.
   */
  const announce = (message: string) => {
    playFeedbackTick();
    showSettingSaved(message);
  };

  const handleThemeChange = (id: ThemeId) => {
    setTheme(id);
    // Remember the last non-OG theme so Home layout can return to it.
    if (id !== "og") {
      try {
        localStorage.setItem(OG_PREV_THEME_KEY, id);
      } catch {
        // Storage can be blocked; the fallback theme is used instead.
      }
    }
    const name = THEMES.find((option) => option.id === id)?.name ?? id;
    announce(`Theme: ${name}`);
  };

  const handleOgAccentChange = (id: OgAccentId) => {
    setOgAccent(id);
    const name = OG_ACCENT_OPTIONS.find((option) => option.id === id)?.name ?? id;
    announce(`OG color: ${name}`);
  };

  const handleImageQualityChange = (id: ImageQuality) => {
    setQuality(id);
    announce(IMAGE_SAVED_MESSAGES[id]);
  };

  const handleAudioQualityChange = (id: AudioQuality) => {
    setAudioQuality(id);
    announce(AUDIO_SAVED_MESSAGES[id]);
  };

  const handleSwipeActionChange = (side: SwipeSideKey, action: SwipeAction) => {
    if (swipeActions[side] === action) return;
    setSwipeAction(side, action);
    const label = side === "leftToRight" ? "Left to right" : "Right to left";
    const actionName = action === "next" ? "Play next" : "Add to playlist";
    announce(`${label}: ${actionName}`);
  };

  /**
   * OG Home layout is the 4th option in the same selector. Picking OG switches
   * the theme to OG; picking Old / New / Apple leaves OG and returns to the
   * last non-OG theme, so exactly one of the four is always active.
   */
  const handleOgHomeLayoutChange = (id: "old" | "new" | "apple" | "og") => {
    if (id === "og") {
      if (theme !== "og") {
        try {
          localStorage.setItem(OG_PREV_THEME_KEY, theme);
        } catch {
          // Storage can be blocked; the fallback theme is used instead.
        }
        setTheme("og");
      }
      announce("Home layout: OG");
      return;
    }
    setHomeMode(id);
    const name = HOME_MODE_OPTIONS.find((option) => option.id === id)?.name ?? id;
    if (theme === "og") {
      // Phones only offer Ocean Glow / Aurora Glow for Old / New / Apple.
      setTheme(getSavedPhoneLayoutTheme());
    }
    announce(`Home layout: ${name}`);
  };

  const handleFeedbackSoundToggle = () => {
    const next = !feedbackSound;
    setFeedbackSound(next);
    // Enabling plays the tick right away as the confirmation; disabling is
    // silent because the preference is already off at that point.
    if (next) playFeedbackTick();
    showSettingSaved(next ? "Sound on" : "Sound off");
  };

  const handlePodcastsToggle = () => {
    const next = !podcastsEnabled;
    setPodcastsEnabled(next);
    announce(next ? "Podcasts on — search aur sidebar mein dikhenge" : "Podcasts off — Library waise hi rahegi");
  };

  const handleRadioToggle = () => {
    const next = !radioEnabled;
    setRadioEnabled(next);
    announce(next ? "Radio on — sidebar aur search mein Radio dikhenge" : "Radio off — sidebar aur search se chhup gaya");
  };

  // Local Music handlers
  const requestAudioPermission = () => {
    if (typeof window !== "undefined" && window.ShubhuNative?.requestAudioPermission) {
      const result = window.ShubhuNative.requestAudioPermission();
      try {
        const parsed = JSON.parse(result);
        setHasAudioPermission(Boolean(parsed?.granted));
        setPermissionStatus(parsed?.status || "requesting");
        setScanStatus(parsed?.granted ? "Permission granted — ready to scan" : "Permission needed");
      } catch {
        setPermissionStatus("Could not read permission result");
      }
    } else {
      setPermissionStatus("Native bridge not available");
    }
  };

  const openAudioPermissionSettings = () => {
    if (typeof window !== "undefined" && window.ShubhuNative?.openAudioPermissionSettings) {
      const result = window.ShubhuNative.openAudioPermissionSettings();
      try {
        const parsed = JSON.parse(result);
        if (parsed?.ok) {
          window.open(
            "https://settings.google.com/settings/security/?action=manage-permissions",
            "_blank",
          );
        }
      } catch {
        // ignored
      }
    }
  };

  const scanLocalMusic = async (force = false) => {
    setScanStatus("Scanning…");
    if (typeof window !== "undefined" && window.ShubhuNative?.scanLocalMusic) {
      try {
        const result = window.ShubhuNative.scanLocalMusic();
        const parsed = JSON.parse(result);
        if (parsed?.ok && parsed?.result) {
          if (typeof window !== "undefined") {
            localStorage.setItem("last_scan_result", parsed.result);
          }
          setScanStatus(
            parsed?.granted === false
              ? "Scan complete — permission needed for full access"
              : `Found ${parsed?.count || 0} songs — permission granted`,
          );
          setHasAudioPermission(Boolean(parsed?.granted));
        } else {
          setScanStatus(parsed?.error || "Scan failed");
        }
      } catch (e) {
        setScanStatus("Scan error: " + (e instanceof Error ? e.message : String(e)));
      }
    } else if (typeof window !== "undefined" && typeof (window as any).__shubhuLocalSongs === "function") {
      try {
        const result = await new Promise<string>((resolve) => {
          ;(window as any).__shubhuLocalSongs((payload: string) => {
            resolve(payload);
          });
        });
        const parsed = JSON.parse(result);
        if (parsed?.ok && parsed?.songs?.length > 0) {
          setScanStatus(
            `Found ${parsed.songs.length} songs — permission granted`,
          );
          setHasAudioPermission(true);
        } else {
          setScanStatus("No songs found or permission denied");
        }
      } catch (e) {
        setScanStatus("Scan error: " + (e instanceof Error ? e.message : String(e)));
      }
    } else {
      setScanStatus("Native bridge not available");
    }
  };

  const handleRadioSearchToggle = () => {
    const next = !radioSearchEnabled;
    setRadioSearchEnabled(next);
    announce(next ? "Radio in search on" : "Radio in search off");
  };

  const handleNowPlayingColorChange = (source: NowPlayingColorSource) => {
    setNowPlayingColorSource(source);
    announce(source === "theme" ? "Now Playing color: Theme" : "Now Playing color: Album cover");
  };

  const handleCancel = () => {
    setUsername(user?.username || "");
    setSaved(false);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim()) return;
    await updateUser(username.trim(), user?.avatar || "");
    setSaved(true);
    announce("Profile saved");
    setTimeout(() => setSaved(false), 1500);
  };

  const handleCopyDeviceId = async () => {
    const value = user?.id;
    if (!value) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        // Fallback for browsers/webviews without the async clipboard API.
        const area = document.createElement("textarea");
        area.value = value;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        document.body.removeChild(area);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be blocked; the ID stays visible and selectable.
    }
  };

  /**
   * Section jumps scroll in place. Plain `#hash` links pushed a history entry,
   * so pressing Back after a jump stayed on Settings instead of leaving.
   */
  const scrollToSection = (id: string) => {
    const candidates = Array.from(document.querySelectorAll<HTMLElement>(`[id="${id}"]`));
    const target =
      candidates.find((element) => element.getClientRects().length > 0) ?? candidates[0];
    if (!target) return;
    scrollJumpUntil.current = Date.now() + 900;
    setActiveSection(id);
    target.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const currentTheme = THEMES.find((option) => option.id === theme) ?? THEMES[1];
  const ogNav: typeof NAV = advUnlocked
    ? [...OG_NAV.slice(0, 3), { id: "advanced", label: "Advanced", icon: Sparkles }, ...OG_NAV.slice(3)]
    : OG_NAV;

  return (
    <>
      {/* Phone settings: one compact skeleton for every theme (OG, Ocean Glow,
          Aurora Glow). Hidden from lg up, where desktop Settings takes over. */}
      <div
        data-theme-region="app"
        className="shubhu-og-settings flex h-dvh min-h-0 w-full flex-col overflow-hidden text-white lg:hidden"
      >
          <header className="shubhu-og-set-header flex shrink-0 items-center gap-3 px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] lg:px-6 lg:pt-5">
            <button
              type="button"
              onClick={goBack}
              aria-label="Back"
              title="Back"
              className="shubhu-og-set-iconbtn grid h-10 w-10 shrink-0 cursor-pointer place-items-center rounded-full"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <h1 className="min-w-0 flex-1 truncate text-[24px] font-bold leading-none tracking-[-0.03em] text-white">
              Settings
            </h1>
            <button
              type="button"
              onClick={handleAvatarClick}
              aria-label="Go to profile"
              title="Profile"
              className="shubhu-og-set-avatar h-10 w-10 shrink-0 cursor-pointer overflow-hidden rounded-full"
            >
              <UserAvatar user={user} alt="" className="h-full w-full object-cover" />
            </button>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto scroll-smooth scrollbar-none">
            <div className="mx-auto w-full max-w-2xl">
              <div className="shubhu-og-set-tabs sticky top-0 z-30 px-4 pb-3 pt-2 lg:px-6">
                <nav
                  ref={mobileNavRef}
                  aria-label="Settings sections"
                  className="flex gap-2 overflow-x-auto pb-0.5 scrollbar-none"
                >
                  {ogNav.map(({ id, label, icon: Icon }) => {
                    const ogActive = ogNav.some((item) => item.id === activeSection)
                      ? activeSection
                      : "appearance";
                    const active = ogActive === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => scrollToSection(id)}
                        data-section={id}
                        aria-current={active ? "true" : undefined}
                        className="shubhu-og-set-tab inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold"
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {label}
                      </button>
                    );
                  })}
                </nav>
              </div>

              <div className="shubhu-og-set-body space-y-3 px-4 pb-[calc(env(safe-area-inset-bottom)_+_8.5rem)] pt-1 lg:px-6">
                {/* Appearance — layout + theme colour + phone toggles */}
                <section id="appearance" className="shubhu-og-set-card scroll-mt-[96px]">
                  <div className="shubhu-og-set-cardhead">
                    <h2>Appearance</h2>
                    <span className="shubhu-og-set-chip">{currentTheme.name}</span>
                  </div>
                  <div className="shubhu-og-set-seg shubhu-og-set-seg-wide">
                    {HOME_MODE_OPTIONS.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => handleOgHomeLayoutChange(option.id)}
                        aria-pressed={theme !== "og" && homeMode === option.id}
                      >
                        {option.name}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => handleOgHomeLayoutChange("og")}
                      aria-pressed={theme === "og"}
                    >
                      OG
                    </button>
                  </div>
                  <div className="shubhu-og-set-rows">
                    <div className="shubhu-og-set-row">
                      <span className="shubhu-og-set-label">Theme color</span>
                      {theme === "og" ? (
                        <ColorPicker
                          ariaLabel="OG theme color"
                          value={ogAccent}
                          options={OG_ACCENT_OPTIONS}
                          onChange={handleOgAccentChange}
                        />
                      ) : (
                        <ColorPicker
                          ariaLabel="Theme color"
                          value={theme === "ocean" ? "ocean" : "aurora"}
                          options={PHONE_LAYOUT_THEME_OPTIONS}
                          onChange={handleThemeChange}
                        />
                      )}
                    </div>
                    <div className="shubhu-og-set-row">
                      <span className="shubhu-og-set-label">Player color</span>
                      <div className="shubhu-og-set-seg">
                        {(["album", "theme"] as NowPlayingColorSource[]).map((source) => (
                          <button
                            key={source}
                            type="button"
                            onClick={() => handleNowPlayingColorChange(source)}
                            aria-pressed={nowPlayingColorSource === source}
                          >
                            {source === "album" ? "Album" : "Theme"}
                          </button>
                        ))}
                      </div>
                    </div>
                    <OgToggleRow
                      label="Feedback sound"
                      enabled={feedbackSound}
                      onToggle={handleFeedbackSoundToggle}
                    />
                    <OgToggleRow
                      label="Podcasts"
                      enabled={podcastsEnabled}
                      onToggle={handlePodcastsToggle}
                    />
                    <OgToggleRow
                      label="Radio in search"
                      enabled={radioSearchEnabled}
                      onToggle={handleRadioSearchToggle}
                      dataSetting="radio-search"
                    />
                  </div>
                </section>

                {/* Playback */}
                <section id="playback" className="shubhu-og-set-card scroll-mt-[96px]">
                  <div className="shubhu-og-set-cardhead">
                    <h2>Playback</h2>
                  </div>
                  <TransitionControls onAnnounce={announce} />
                  <div className="shubhu-og-set-rows shubhu-og-set-rows-flat" style={{ marginTop: 12 }}>
                    <MiniPlayerSwipeSetting og />
                    <div className="shubhu-og-set-row" data-setting="swipe-direction">
                      <span className="shubhu-og-set-label">Left to right</span>
                      <SwipeActionPicker
                        ariaLabel="Left to right swipe action"
                        value={swipeActions.leftToRight}
                        onChange={(action) => handleSwipeActionChange("leftToRight", action)}
                      />
                    </div>
                    <div className="shubhu-og-set-row" data-setting="swipe-direction">
                      <span className="shubhu-og-set-label">Right to left</span>
                      <SwipeActionPicker
                        ariaLabel="Right to left swipe action"
                        value={swipeActions.rightToLeft}
                        onChange={(action) => handleSwipeActionChange("rightToLeft", action)}
                      />
                    </div>
                    <p className="shubhu-og-set-muted" style={{ textAlign: "left", marginTop: 6 }}>
                      Swipe a song row left or right. On your own playlists the playlist swipe removes the song.
                    </p>
                  </div>
                </section>

                {/* Data usage */}
                <section id="data" className="shubhu-og-set-card scroll-mt-[96px]">
                  <div className="shubhu-og-set-cardhead">
                    <h2>Data & quality</h2>
                  </div>
                  <div className="shubhu-og-set-rows shubhu-og-set-rows-flat">
                    <div className="shubhu-og-set-row">
                      <span className="shubhu-og-set-label">Artwork</span>
                      <div className="shubhu-og-set-seg">
                        {IMAGE_QUALITY_OPTIONS.map((option) => (
                          <button
                            key={option.id}
                            type="button"
                            onClick={() => handleImageQualityChange(option.id)}
                            aria-pressed={quality === option.id}
                          >
                            {option.id === "data-saver" ? "Low" : option.id === "balanced" ? "Balanced" : "High"}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="shubhu-og-set-row">
                      <span className="shubhu-og-set-label">Audio</span>
                      <div className="shubhu-og-set-seg">
                        {AUDIO_QUALITY_OPTIONS.map((option) => (
                          <button
                            key={option.id}
                            type="button"
                            onClick={() => handleAudioQualityChange(option.id)}
                            aria-pressed={audioQuality === option.id}
                          >
                            {option.name}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </section>

                {/* Downloads */}
                <section id="downloads" className="shubhu-og-set-card scroll-mt-[96px]">
                  <div className="shubhu-og-set-cardhead">
                    <h2>Downloads</h2>
                  </div>
                  <div className="shubhu-og-set-rows shubhu-og-set-rows-flat">
                    <div className="shubhu-og-set-row">
                      <span className="shubhu-og-set-label">Download location</span>
                      <span className="shubhu-og-set-muted" style={{ textAlign: "right" }}>
                        {downloadLocation}
                      </span>
                    </div>
                    <DownloadSettings />
                  </div>
                </section>

                {/* AI Assistant — Gemini provider and custom API key */}
                <section id="ai-assistant" className="shubhu-og-set-card scroll-mt-[96px]">
                  <div className="shubhu-og-set-cardhead">
                    <h2>AI Assistant</h2>
                  </div>
                  <div className="shubhu-og-set-rows shubhu-og-set-rows-flat">
                    <AiAssistantSettings />
                  </div>
                </section>

                {/* Advanced (hidden until 7 taps on the header avatar) */}
                {advUnlocked && (
                  <section id="advanced" className="shubhu-og-set-card shubhu-og-adv-in scroll-mt-[96px]">
                    <div className="shubhu-og-set-cardhead">
                      <h2>Advanced</h2>
                      <span className="shubhu-og-set-chip">Unlocked</span>
                    </div>
                    <div className="shubhu-og-set-rows shubhu-og-set-rows-flat">
                      <OgToggleRow
                        label="Advanced settings"
                        enabled={advEnabled}
                        onToggle={handleAdvancedToggle}
                        pulseKey={advSquash}
                      />
                    </div>
                    {advEnabled ? (
                      <div className="shubhu-og-adv-body">
                        <p className="shubhu-og-set-muted text-left">
                          Advanced options yahan aayenge.
                        </p>
                      </div>
                    ) : null}
                  </section>
                )}

                {/* Profile */}
                <section id="profile" className="shubhu-og-set-card scroll-mt-[96px]">
                  <div className="shubhu-og-set-cardhead">
                    <h2>Profile</h2>
                    <span className="shubhu-og-set-chip">{user?.email ? "Synced" : "Guest"}</span>
                  </div>
                  <form id="og-settings-form" onSubmit={handleSave} className="space-y-4">
                    <label htmlFor="og-display-name" className="block">
                      <span className="shubhu-og-set-label">Display name</span>
                      <div className="relative mt-1.5">
                        <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-500" />
                        <input
                          id="og-display-name"
                          type="text"
                          value={username}
                          onChange={(event) => setUsername(event.target.value)}
                          placeholder="Your name"
                          required
                          className="shubhu-og-set-input h-11 w-full pl-9 pr-3 text-[14px] text-white placeholder:text-neutral-600"
                        />
                      </div>
                    </label>
                    <div className="flex gap-2.5">
                      <button
                        type="button"
                        onClick={handleCancel}
                        className="shubhu-og-set-btn-ghost h-11 flex-1 cursor-pointer text-[13px] font-semibold"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="shubhu-og-set-btn-primary inline-flex h-11 flex-[1.4] cursor-pointer items-center justify-center gap-1.5 text-[13px] font-bold"
                      >
                        {saved ? (
                          <>
                            <Check className="h-4 w-4" /> Saved
                          </>
                        ) : (
                          "Save changes"
                        )}
                      </button>
                    </div>
                  </form>
                </section>

                {/* Account */}
                <section className="shubhu-og-set-card">
                  <div className="shubhu-og-set-cardhead">
                    <h2>Account</h2>
                  </div>
                  <div className="[&>div:first-child]:border-0 [&>div:first-child]:bg-transparent [&>div:first-child]:p-0 [&_button]:min-h-11">
                    <AccountSection />
                  </div>
                </section>

                <div className="shubhu-og-set-foot">
                  {installed ? (
                    <span>App installed</span>
                  ) : canPrompt ? (
                    <button
                      type="button"
                      onClick={() => void promptInstall()}
                      className="shubhu-og-set-copy cursor-pointer"
                    >
                      <Download className="h-3 w-3" /> Install app
                    </button>
                  ) : (
                    <span>{ios ? "Share → Add to Home Screen" : "Browser menu → Install"}</span>
                  )}
                  {!user?.email && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>Device ID</span>
                      <button
                        type="button"
                        onClick={() => void handleCopyDeviceId()}
                        className="shubhu-og-set-copy cursor-pointer"
                      >
                        {copied ? "Copied" : user?.id ? `${user.id.slice(0, 8)}…` : "—"}
                        <Copy className="h-3 w-3" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      {/* ─── Desktop ─────────────────────────────────────────────────────── */}
      {theme !== "og" && (
        <div className="hidden h-full min-h-0 lg:block">
        <div
          data-theme-region="app"
          className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--background)] text-white shubhu-radial-bg"
        >
      {/* Top Bar */}
      <header className="shubhu-app-header relative z-20 shrink-0 border-b backdrop-blur-xl">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-3 px-4 sm:h-[72px] sm:gap-4 sm:px-6">
          <button
            onClick={goBack}
            aria-label="Back"
            title="Back"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-neutral-800/70 bg-neutral-950/50 text-neutral-400 transition-colors hover:border-neutral-700 hover:text-white cursor-pointer"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg font-semibold tracking-tight text-white sm:text-xl">Settings</h1>
            <p className="hidden truncate text-xs text-neutral-400 sm:block">
              Manage your profile, appearance and app
            </p>
          </div>

          <div className="ml-auto hidden items-center gap-2.5 rounded-full border border-neutral-800/70 bg-neutral-950/50 py-1 pl-1 pr-3 sm:flex">
            <UserAvatar
              user={user}
              alt=""
              className="h-7 w-7 rounded-full bg-neutral-800 object-cover"
            />
            <span className="flex items-center gap-1.5 text-xs font-medium text-neutral-300">
              <span className={`h-1.5 w-1.5 rounded-full ${user?.email ? "bg-emerald-400" : "bg-neutral-500"}`} />
              <span className="max-w-[9rem] truncate">{user?.username || "Guest"}</span>
            </span>
          </div>
        </div>
      </header>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 overflow-y-auto scroll-smooth">
        <div className="mx-auto w-full max-w-6xl px-4 pb-16 pt-5 sm:px-6 sm:pt-8">
          {/* Mobile quick navigation */}
          <nav aria-label="Settings sections" className="mb-4 flex gap-2 overflow-x-auto pb-1 scrollbar-none lg:hidden">
            {NAV.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => scrollToSection(id)}
                className="inline-flex shrink-0 items-center gap-2 rounded-full border border-neutral-800/70 bg-neutral-950/50 px-3.5 py-2 text-xs font-medium text-neutral-300 transition-colors hover:border-neutral-700 hover:text-white cursor-pointer"
              >
                <Icon className="h-3.5 w-3.5 text-emerald-400" />
                {label}
              </button>
            ))}
          </nav>

          <div className="lg:grid lg:grid-cols-[210px_minmax(0,1fr)] lg:items-start lg:gap-8 xl:gap-10">
            {/* Desktop rail */}
            <aside className="hidden lg:block">
              <div className="sticky top-0 space-y-5">
                <nav aria-label="Settings sections">
                  <p className="px-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500">
                    On this page
                  </p>
                  <div className="mt-2 space-y-1">
                    {NAV.map(({ id, label, icon: Icon }) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => scrollToSection(id)}
                        className="group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-neutral-400 transition-colors hover:bg-neutral-900/60 hover:text-white cursor-pointer"
                      >
                        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-neutral-800/70 bg-neutral-950/40 text-neutral-400 transition-colors group-hover:border-emerald-500/30 group-hover:text-emerald-400">
                          <Icon className="h-4 w-4" />
                        </span>
                        <span className="truncate">{label}</span>
                      </button>
                    ))}
                  </div>
                </nav>

                <div className="rounded-2xl border border-neutral-800/70 bg-neutral-950/40 p-4">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500">
                    Current theme
                  </p>
                  <p className="mt-1.5 flex items-center gap-2 text-sm font-semibold text-white">
                    <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
                    {currentTheme.name}
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-neutral-500">Applies instantly across Shubhu.</p>
                </div>
              </div>
            </aside>

            {/* Settings content */}
            <main className="min-w-0 space-y-5 sm:space-y-6">
              {/* Get the app */}
              <SectionCard
                id="install"
                icon={<Smartphone className="h-5 w-5" />}
                title="Get the app"
                description="Install Shubhu on your home screen"
              >
                <InstallAppCard />
              </SectionCard>

              {/* Appearance */}
              <SectionCard
                id="appearance"
                icon={<Palette className="h-5 w-5" />}
                title="Appearance"
                description="Choose a theme for Shubhu"
              >
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {/* OG is a phone-only theme, so laptop settings never list it. */}
                  {THEMES.filter((option) => option.id !== "og").map((option) => {
                    const selected = theme === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => handleThemeChange(option.id)}
                        aria-pressed={selected}
                        className={`shubhu-settings-theme-tile group relative overflow-hidden rounded-2xl border p-2 text-left transition-all cursor-pointer ${
                          selected
                            ? "border-emerald-500/60 bg-emerald-500/[0.07] shadow-lg shadow-emerald-500/10"
                            : "border-neutral-800 bg-neutral-950/40 hover:border-neutral-700 hover:bg-neutral-900/60"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="block h-24 w-full rounded-xl border border-white/10 shadow-inner sm:h-28"
                          style={{ background: option.swatch }}
                        />
                        <span className="mt-3 flex items-start gap-2 px-1 pb-1">
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold text-white">{option.name}</span>
                            <span className="mt-0.5 block truncate text-[11px] text-neutral-400">
                              {option.description}
                            </span>
                          </span>
                          <span
                            aria-hidden="true"
                            className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border transition-colors ${
                              selected
                                ? "shubhu-check-pop border-emerald-400 bg-emerald-500/20 text-emerald-300"
                                : "border-neutral-700 text-transparent"
                            }`}
                          >
                            <Check className="h-3.5 w-3.5" />
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="mt-4">
                  <NowPlayingColorRow
                    source={nowPlayingColorSource}
                    onChange={handleNowPlayingColorChange}
                  />
                </div>
                <div className="mt-4 space-y-2">
                  <FeedbackSoundRow enabled={feedbackSound} onToggle={handleFeedbackSoundToggle} />
                  <PodcastsRow enabled={podcastsEnabled} onToggle={handlePodcastsToggle} />
                  <RadioRow enabled={radioEnabled} onToggle={handleRadioToggle} />
                </div>
              </SectionCard>

              {/* Local Music */}
              <SectionCard
                id="local-music"
                icon={<Smartphone className="h-5 w-5" />}
                title="Local Music"
                description="Scan and manage music stored on this device"
              >
                <div className="space-y-4">
                  <div>
                    <h3 className="text-sm font-medium text-neutral-300">Scan Status</h3>
                    <p className="mt-1 text-xs text-neutral-500" id="scan-status">
                      {scanStatus}
                    </p>
                  </div>

                  <div>
                    <h3 className="text-sm font-medium text-neutral-300">Audio Permission</h3>
                    <p className="mt-1 text-xs text-neutral-500" id="permission-status">
                      {permissionStatus}
                    </p>
                    <button
                      onClick={requestAudioPermission}
                      className="mt-2 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.08] px-4 py-2 text-[11px] font-medium text-white transition-colors hover:bg-white/[0.14]"
                      aria-label="Request audio permission"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      Request Permission
                    </button>
                  </div>

                  <div>
                    <h3 className="text-sm font-medium text-neutral-300">Scan Controls</h3>
                    <div className="grid gap-2 sm:grid-cols-3">
                      <button
                        onClick={() => scanLocalMusic(false)}
                        className="rounded-full border border-white/15 bg-white/[0.08] px-3 py-2 text-[11px] font-medium text-white transition-colors hover:bg-white/[0.14]"
                        aria-label="Scan local music"
                      >
                        <Sun className="h-3.5 w-3.5" aria-hidden="true" /> Quick Scan
                      </button>
                      <button
                        onClick={() => scanLocalMusic(true)}
                        className="rounded-full border border-white/15 bg-white/[0.08] px-3 py-2 text-[11px] font-medium text-white transition-colors hover:bg-white/[0.14]"
                        aria-label="Rescan local music"
                      >
                        <Redo className="h-3.5 w-3.5" aria-hidden="true" /> Full Rescan
                      </button>
                      <button
                        onClick={openAudioPermissionSettings}
                        className="rounded-full border border-white/15 bg-white/[0.08] px-3 py-2 text-[11px] font-medium text-white transition-colors hover:bg-white/[0.14]"
                        aria-label="Open audio permission settings"
                      >
                        <Settings className="h-3.5 w-3.5" aria-hidden="true" /> Open Settings
                      </button>
                    </div>
                  </div>
                </div>
              </SectionCard>

              {/* Playback / crossfade */}
              <SectionCard
                id="playback"
                icon={<AudioLines className="h-5 w-5" />}
                title="Playback"
                description="Crossfade ya DJ Mix — ek time par sirf ek, chaaho toh dono OFF"
              >
                <TransitionControls onAnnounce={announce} />
                <MiniPlayerSwipeSetting />
              </SectionCard>

              {/* Data usage / image quality */}
              <SectionCard
                id="data"
                icon={<Gauge className="h-5 w-5" />}
                title="Data usage"
                description="Choose audio and artwork quality for this device"
              >
                <div className="grid gap-3 sm:grid-cols-3">
                  {IMAGE_QUALITY_OPTIONS.map((option) => {
                    const selected = quality === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => handleImageQualityChange(option.id)}
                        aria-pressed={selected}
                        className={`group relative flex items-start gap-3 overflow-hidden rounded-2xl border p-3.5 text-left transition-all cursor-pointer ${
                          selected
                            ? "border-emerald-500/60 bg-emerald-500/[0.07] shadow-lg shadow-emerald-500/10"
                            : "border-neutral-800 bg-neutral-950/40 hover:border-neutral-700 hover:bg-neutral-900/60"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl border ${
                            selected
                              ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                              : "border-neutral-800 bg-neutral-900/60 text-neutral-500"
                          }`}
                        >
                          <Gauge className="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-white">{option.name}</span>
                          <span className="mt-0.5 block text-[11px] leading-relaxed text-neutral-400">
                            {option.description}
                          </span>
                          <span className="mt-1 flex flex-wrap items-center gap-1.5">
                            {selected ? (
                              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                                {option.badge}
                              </span>
                            ) : null}
                            <span className="rounded-full border border-neutral-800 px-2 py-0.5 text-[10px] font-medium text-neutral-400">
                              {option.impact}
                            </span>
                          </span>
                        </span>
                        <span
                          aria-hidden="true"
                          className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border transition-colors ${
                            selected
                              ? "shubhu-check-pop border-emerald-400 bg-emerald-500/20 text-emerald-300"
                              : "border-neutral-700 text-transparent"
                          }`}
                        >
                          <Check className="h-3.5 w-3.5" />
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="my-5 h-px bg-neutral-800/60" />

                <div className="mb-3 flex items-center gap-2">
                  <Headphones className="h-4 w-4 text-emerald-400" />
                  <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500">
                    Audio quality
                  </p>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  {AUDIO_QUALITY_OPTIONS.map((option) => {
                    const selected = audioQuality === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => handleAudioQualityChange(option.id)}
                        aria-pressed={selected}
                        className={`group relative flex items-start gap-3 overflow-hidden rounded-2xl border p-3.5 text-left transition-all cursor-pointer ${
                          selected
                            ? "border-emerald-500/60 bg-emerald-500/[0.07] shadow-lg shadow-emerald-500/10"
                            : "border-neutral-800 bg-neutral-950/40 hover:border-neutral-700 hover:bg-neutral-900/60"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl border ${
                            selected
                              ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                              : "border-neutral-800 bg-neutral-900/60 text-neutral-500"
                          }`}
                        >
                          <Headphones className="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-white">{option.name}</span>
                          <span className="mt-0.5 block text-[11px] font-medium leading-relaxed text-neutral-300">
                            {option.description}
                          </span>
                          <span className="mt-0.5 block text-[11px] leading-relaxed text-neutral-500">
                            {option.detail}
                          </span>
                        </span>
                        <span
                          aria-hidden="true"
                          className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border transition-colors ${
                            selected
                              ? "shubhu-check-pop border-emerald-400 bg-emerald-500/20 text-emerald-300"
                              : "border-neutral-700 text-transparent"
                          }`}
                        >
                          <Check className="h-3.5 w-3.5" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </SectionCard>

              {/* Downloads */}
              <SectionCard
                id="downloads"
                icon={<Download className="h-5 w-5" />}
                title="Downloads"
              >
                <div>
                  <h3 className="text-sm font-medium text-neutral-300">Download location</h3>
                  <p className="mt-1 break-words text-xs text-neutral-500">{downloadLocation}</p>
                </div>
                <DownloadSettings />
              </SectionCard>

              {/* AI Assistant */}
              <SectionCard
                id="ai-assistant"
                icon={<Sparkles className="h-5 w-5" />}
                title="AI Assistant"
                description="Gemini provider, custom API key and quotas"
              >
                <AiAssistantSettings />
              </SectionCard>

              {/* Your Profile */}
              <SectionCard
                id="profile"
                icon={<Sparkles className="h-5 w-5" />}
                title="Your Profile"
                description={user?.email ? "Synced account" : "Guest on this device"}
              >
                <div className="flex items-center gap-4">
                  <UserAvatar
                    user={user}
                    alt="Selected avatar"
                    className="h-16 w-16 shrink-0 rounded-2xl border border-neutral-800 bg-neutral-800 object-cover p-0.5 shadow-inner sm:h-[72px] sm:w-[72px]"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-base font-semibold text-white">{username.trim() || "Your profile"}</p>
                    <p className="mt-0.5 truncate text-xs text-neutral-400">
                      {user?.email ?? "Guest on this device"}
                    </p>
                    <p className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-neutral-500">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${user?.email ? "bg-emerald-400" : "bg-neutral-500"}`}
                      />
                      {user?.email ? "Synced across your devices" : "Library tied to this device"}
                    </p>
                  </div>
                </div>

                <div className="mt-6">
                  <p className="mb-2.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500">
                    Account
                  </p>
                  <AccountSection />
                </div>

                <div className="my-6 h-px bg-neutral-800/60" />

                <form onSubmit={handleSave} className="space-y-6">
                  {/* Avatar Selector */}
                  <div>
                    <AvatarStudio />
                  </div>

                  {/* Username Input */}
                  <div>
                    <label
                      htmlFor="display-name"
                      className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500"
                    >
                      Display name / username
                    </label>
                    <div className="relative">
                      <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-500" />
                      <input
                        id="display-name"
                        type="text"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="e.g. Dilip or BeatMaker"
                        required
                        className="w-full rounded-xl border border-neutral-800 bg-neutral-950/70 py-3 pl-10 pr-4 text-sm text-white placeholder:text-neutral-600 transition-colors focus:border-emerald-500/70 focus:ring-2 focus:ring-emerald-500/15"
                      />
                    </div>
                    <p className="mt-2 text-[11px] text-neutral-500">This is how your name appears across Shubhu.</p>
                  </div>

                  {!user?.email && (
                    <div className="flex items-start gap-3 rounded-2xl border border-neutral-800 bg-neutral-950/40 p-4">
                      <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-neutral-900 text-neutral-400">
                        <Fingerprint className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-neutral-500">
                          Device ID
                        </p>
                        <p className="mt-1 break-all font-mono text-xs font-semibold text-neutral-300">
                          {user?.id || "Not available"}
                        </p>
                        <p className="mt-1 text-[11px] leading-relaxed text-neutral-500">
                          As a guest, your library is tied to this device only.
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-col-reverse gap-3 pt-1 sm:flex-row sm:items-center sm:justify-end">
                    <button
                      type="button"
                      onClick={handleCancel}
                      className="shubhu-settings-cancel w-full rounded-full border border-neutral-800 px-5 py-2.5 text-sm font-medium text-neutral-400 transition-colors hover:border-neutral-700 hover:text-white cursor-pointer sm:w-auto"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="shubhu-settings-save inline-flex w-full items-center justify-center gap-2 rounded-full bg-emerald-500 px-6 py-2.5 text-sm font-semibold text-[var(--theme-accent-contrast)] shadow-lg shadow-emerald-500/20 transition-all hover:bg-[var(--theme-accent-strong)] cursor-pointer sm:w-auto"
                    >
                      {saved ? (
                        <>
                          <Check className="h-4 w-4" /> Saved!
                        </>
                      ) : (
                        "Save Changes"
                      )}
                    </button>
                  </div>
                </form>
              </SectionCard>
            </main>
          </div>
        </div>
      </div>
    </div>
      </div>
      )}
    </>
  );
}
