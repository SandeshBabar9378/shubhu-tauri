"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Dices, Loader2, Plus, Sparkles, Trash2, X } from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { showSettingSaved } from "@/lib/settingsFeedback";
import { MAX_AVATAR_COLLECTION, buildAvatarUrl, createRandomAvatar } from "@/lib/avatars";
import type { UserAvatar } from "@/lib/types";

type StudioVariant = "settings" | "setup";

/**
 * Generate random Lorelei avatars one at a time, step back and forward through
 * the ones already rolled, save up to six, pick the active one and remove saved
 * ones. Desktop removal asks for confirmation on hover; phone removal is a tap
 * on the card, then a tap on the revealed X. During the first-time setup
 * removal is instant everywhere.
 */
export function AvatarStudio({ variant = "settings" }: { variant?: StudioVariant }) {
  const {
    user,
    addAvatarToCollection,
    removeAvatarFromCollection,
    selectAvatar,
  } = usePlayer();

  const collection = useMemo(
    () => (user?.avatarCollection ?? []).slice(0, MAX_AVATAR_COLLECTION),
    [user?.avatarCollection],
  );
  const isFull = collection.length >= MAX_AVATAR_COLLECTION;
  const setupMode = variant === "setup";

  // Every roll is kept, so the arrows can go back to a face the user liked.
  const [history, setHistory] = useState<UserAvatar[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [previewLoaded, setPreviewLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<UserAvatar | null>(null);
  const [removing, setRemoving] = useState(false);
  const [revealedId, setRevealedId] = useState<string | null>(null);
  const [isPhone, setIsPhone] = useState(false);

  const preview = historyIndex >= 0 ? history[historyIndex] ?? null : null;
  const previewSrc = preview ? buildAvatarUrl(preview) : "";
  const previewDuplicated = Boolean(
    preview && collection.some((item) => item.seed === preview.seed),
  );
  const canGoBack = historyIndex > 0;
  const canGoForward = historyIndex >= 0 && historyIndex < history.length - 1;

  useEffect(() => {
    const media = window.matchMedia("(max-width: 639px)");
    const sync = () => setIsPhone(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  // Tapping outside a revealed phone card dismisses its X.
  useEffect(() => {
    if (!revealedId) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest("[data-avatar-card]")) setRevealedId(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [revealedId]);

  const generate = useCallback(() => {
    setError(null);
    setPreviewLoaded(false);
    const next = createRandomAvatar();
    setHistory((prev) => [...prev.slice(0, historyIndex + 1), next]);
    setHistoryIndex((index) => index + 1);
  }, [historyIndex]);

  const step = (direction: -1 | 1) => {
    setPreviewLoaded(false);
    setHistoryIndex((index) => {
      const next = index + direction;
      if (next < 0 || next >= history.length) return index;
      return next;
    });
  };

  const handleAdd = async () => {
    if (!preview || saving) return;
    if (isFull) {
      setError("Your collection is full. Remove an avatar first.");
      return;
    }
    setSaving(true);
    setError(null);
    const result = await addAvatarToCollection(preview);
    setSaving(false);
    if (!result.ok) {
      setError(result.error ?? "Could not save this avatar.");
      return;
    }
    showSettingSaved("Avatar added", 2500);
  };

  const currentAvatarUrl = user?.avatar;
  const activeId = collection.find((item) => {
    if (user?.avatarSeed) return item.seed === user.avatarSeed;
    return Boolean(currentAvatarUrl) && buildAvatarUrl(item) === currentAvatarUrl;
  })?.id;

  const handleSelect = async (avatar: UserAvatar) => {
    // On a phone the first tap also reveals this card's X; the X itself is the
    // only thing that removes, so a tap on the card never deletes anything.
    if (isPhone) setRevealedId(avatar.id);
    if (busyId) return;
    if (avatar.id === activeId) return;
    setBusyId(avatar.id);
    setError(null);
    const result = await selectAvatar(avatar.id);
    setBusyId(null);
    if (!result.ok) {
      setError(result.error ?? "Could not select this avatar.");
      return;
    }
    showSettingSaved("Avatar updated", 2000);
  };

  const removeNow = async (avatar: UserAvatar) => {
    setBusyId(avatar.id);
    setError(null);
    const result = await removeAvatarFromCollection(avatar.id);
    setBusyId(null);
    if (!result.ok) {
      setError(result.error ?? "Could not remove this avatar.");
      return;
    }
    setRevealedId(null);
    showSettingSaved("Avatar removed", 2000);
  };

  const requestRemove = (avatar: UserAvatar) => {
    // Setup and touch removal are instant; desktop settings asks first.
    if (setupMode || isPhone) void removeNow(avatar);
    else setRemoveTarget(avatar);
  };

  const confirmRemove = async () => {
    if (!removeTarget) return;
    setRemoving(true);
    await removeNow(removeTarget);
    setRemoving(false);
    setRemoveTarget(null);
  };

  return (
    <div className="shubhu-avatar-studio space-y-4">
      {/* ── Generate ─────────────────────────────────────────────────────── */}
      <div className="rounded-2xl border border-neutral-800/70 bg-neutral-950/40 p-3 sm:p-4">
        <div className="flex items-center gap-3 sm:gap-4">
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => step(-1)}
              disabled={!canGoBack}
              aria-label="Previous generated avatar"
              title="Previous avatar"
              className="grid h-7 w-7 cursor-pointer place-items-center rounded-full border border-neutral-800 bg-neutral-900 text-neutral-300 transition-colors hover:border-neutral-600 hover:text-white disabled:cursor-default disabled:opacity-30"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>

            <div className="relative h-20 w-20 overflow-hidden rounded-2xl border border-neutral-800 bg-neutral-900 sm:h-28 sm:w-28">
              {preview ? (
                <>
                  {!previewLoaded && (
                    <span className="absolute inset-0 animate-pulse bg-neutral-800/70 motion-reduce:animate-none" />
                  )}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    key={previewSrc}
                    src={previewSrc}
                    alt="New avatar preview"
                    className={`h-full w-full object-cover transition-opacity duration-150 motion-reduce:transition-none ${
                      previewLoaded ? "opacity-100" : "opacity-0"
                    }`}
                    onLoad={() => setPreviewLoaded(true)}
                    onError={() => setPreviewLoaded(true)}
                  />
                </>
              ) : (
                <span className="flex h-full w-full flex-col items-center justify-center gap-1 text-neutral-500">
                  <Sparkles className="h-5 w-5" />
                  <span className="text-[9px] font-medium uppercase tracking-wider">Preview</span>
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => step(1)}
              disabled={!canGoForward}
              aria-label="Next generated avatar"
              title="Next avatar"
              className="grid h-7 w-7 cursor-pointer place-items-center rounded-full border border-neutral-800 bg-neutral-900 text-neutral-300 transition-colors hover:border-neutral-600 hover:text-white disabled:cursor-default disabled:opacity-30"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-white">
              {preview ? "Like this face?" : isPhone ? "Avatar" : "Generate a Lorelei avatar"}
            </p>
            <p className="mt-0.5 hidden text-xs text-neutral-400 sm:block">
              {isFull
                ? "Your collection is full. Remove an avatar to save a new one."
                : "Every roll gives one new random face. Nothing is saved until you add it."}
            </p>

            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={generate}
                className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border border-neutral-700 bg-neutral-900 px-3 text-xs font-semibold text-neutral-200 transition-colors hover:border-neutral-600 hover:bg-neutral-800 hover:text-white"
              >
                <Dices className="h-3.5 w-3.5" />
                {preview ? (isPhone ? "Generate" : "Generate another") : "Generate"}
              </button>
              {preview && (
                <button
                  type="button"
                  onClick={handleAdd}
                  disabled={saving || isFull || previewDuplicated}
                  className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full bg-emerald-500 px-3 text-xs font-bold text-[var(--theme-accent-contrast)] transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                  {isPhone ? "Add" : "Add to collection"}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ── Collection ───────────────────────────────────────────────────── */}
      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500">
            Your avatars
          </p>
          <span
            className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
              isFull
                ? "border-amber-400/30 bg-amber-400/10 text-amber-300"
                : "border-neutral-800 bg-neutral-900/60 text-neutral-400"
            }`}
          >
            {collection.length} / {MAX_AVATAR_COLLECTION}
          </span>
        </div>

        {collection.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-neutral-800 px-4 py-6 text-center">
            <p className="text-sm font-medium text-neutral-300">No saved avatars yet</p>
            <p className="mt-1 text-xs text-neutral-500">
              Generate one above and press Add. You can keep as few as you like.
            </p>
          </div>
        ) : (
          <ul className="grid grid-cols-3 gap-2 min-[420px]:grid-cols-6 sm:gap-3">
            {collection.map((avatar) => {
              const active = avatar.id === activeId;
              const revealed = revealedId === avatar.id;
              const busy = busyId === avatar.id;
              return (
                <li key={avatar.id} data-avatar-card className="group relative">
                  <button
                    type="button"
                    onClick={() => void handleSelect(avatar)}
                    aria-label={active ? "Current avatar" : "Use this avatar"}
                    aria-pressed={active}
                    className={`relative block aspect-square w-full cursor-pointer overflow-hidden rounded-xl border-2 bg-neutral-800 transition-all motion-reduce:transition-none ${
                      active
                        ? "border-emerald-500 shadow-lg shadow-emerald-500/15"
                        : "border-neutral-800 hover:border-neutral-600"
                    }`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={buildAvatarUrl(avatar)}
                      alt=""
                      className="h-full w-full object-cover"
                      loading="lazy"
                    />
                    {active && (
                      <span className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1 bg-emerald-500 py-0.5 text-[10px] font-bold text-[var(--theme-accent-contrast)]">
                        <Check className="h-3 w-3" strokeWidth={3} /> Active
                      </span>
                    )}
                    {busy && (
                      <span className="absolute inset-0 grid place-items-center bg-black/50">
                        <Loader2 className="h-4 w-4 animate-spin text-white" />
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => requestRemove(avatar)}
                    aria-label="Remove avatar"
                    title="Remove avatar"
                    className={`absolute right-1 top-1 z-10 grid h-7 w-7 cursor-pointer place-items-center rounded-full border border-white/20 bg-black/75 text-white shadow transition-opacity duration-150 motion-reduce:transition-none hover:bg-rose-500 focus-visible:opacity-100 ${
                      revealed ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                    }`}
                  >
                    <X className="h-3.5 w-3.5" strokeWidth={3} />
                  </button>
                </li>
              );
            })}

            {Array.from({ length: MAX_AVATAR_COLLECTION - collection.length }).map((_, index) => (
              <li
                key={`empty-${index}`}
                aria-hidden="true"
                className="grid aspect-square place-items-center rounded-xl border border-dashed border-neutral-800/80 text-neutral-700"
              >
                <Plus className="h-4 w-4" />
              </li>
            ))}
          </ul>
        )}

        {isFull && (
          <p className="mt-2.5 flex items-start gap-1.5 text-xs text-amber-300/90">
            <Trash2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Collection full — remove an avatar first to make room for another one.
          </p>
        )}

        {error && (
          <p
            role="alert"
            className="mt-2.5 rounded-lg border border-rose-400/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            {error}
          </p>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(removeTarget)}
        title="Remove this avatar?"
        message="It will be deleted from your collection. Your other avatars stay as they are."
        confirmLabel="Remove"
        busy={removing}
        onConfirm={() => void confirmRemove()}
        onClose={() => {
          if (!removing) setRemoveTarget(null);
        }}
      />
    </div>
  );
}
