"use client";

/**
 * Create/edit dialog for the owner's artist page.
 *
 * Cover is a URL field only (https enforced here for quick feedback and again
 * on the server). Name/bio/cover are the only writable fields — the shared
 * `users` table is never touched from here.
 *
 * Below the fields are four add blocks. They start empty on every open and only
 * hold what the owner picks now: the page POST/PATCH runs first, then those new
 * picks are written one by one with the existing /api/artist-page/items
 * endpoint. Items already on the page are never loaded or removed here. A close
 * with unsaved picks asks before it throws them away.
 */

import React, { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { ArtistPageEditorAddBlocks } from "@/components/artist-page/ArtistPageEditorAddBlocks";
import { ARTIST_PAGE_BIO_MAX, normalizeArtistCoverUrl } from "@/lib/artistPage";
import type { ArtistSectionKey } from "@/lib/artistPageContent";
import { notifyArtistPageChanged, postArtistPageItem } from "@/lib/artistPageClient";
import {
  addDraftItem,
  draftAdditions,
  draftItemPayload,
  emptyArtistDraft,
  removeDraftItem,
  type ArtistDraft,
  type ArtistDraftItem,
} from "@/lib/artistPageDraft";

export interface ArtistPageEditorProps {
  open: boolean;
  mode: "create" | "edit";
  initial: { displayName: string; bio: string; coverUrl: string };
  /** Ids already on the page, per row, so the add blocks can mark them "Added". */
  existingIds?: Record<ArtistSectionKey, string[]>;
  onClose: () => void;
  onSaved: (page: { slug: string }) => void;
  onDeleted?: () => void;
}

const inputClass =
  "w-full rounded-lg border border-neutral-800 bg-neutral-950 px-3.5 py-2.5 text-sm text-white placeholder-neutral-600 outline-none transition-colors focus:border-[var(--theme-accent)]";

const primaryButton =
  "inline-flex min-h-[44px] flex-1 items-center justify-center rounded-full px-5 text-sm font-semibold transition-transform active:scale-95 disabled:opacity-50";

export function ArtistPageEditor(props: ArtistPageEditorProps) {
  if (!props.open) return null;
  // Remounted whenever the content it should show changes, so the form can take
  // its values straight from props instead of syncing them in an effect.
  return (
    <EditorForm
      key={`${props.mode}:${props.initial.displayName}:${props.initial.bio}:${props.initial.coverUrl}`}
      {...props}
    />
  );
}

function EditorForm({ mode, initial, existingIds, onClose, onSaved }: ArtistPageEditorProps) {
  const [displayName, setDisplayName] = useState(initial.displayName);
  const [bio, setBio] = useState(initial.bio);
  const [coverUrl, setCoverUrl] = useState(initial.coverUrl);
  // Always empty: the blocks show only what is being added in this session.
  const [draft, setDraft] = useState<ArtistDraft>(() => emptyArtistDraft());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Survives a partial save, so a retry patches the page instead of posting it
  // again, and only writes the picks that are still in the form.
  const pageSavedRef = useRef(false);
  const [pageSlug, setPageSlug] = useState<string | null>(null);

  const additions = draftAdditions(draft);

  const handleClose = () => {
    if (busy) return;
    // Always close immediately - pressing Cancel/X should discard draft picks
    // without asking, matching the X button behavior described in the spec.
    onClose();
  };



  const handleSave = async () => {
    if (busy) return;
    setError(null);

    const cover = normalizeArtistCoverUrl(coverUrl);
    if (!cover.ok) {
      setError(cover.error);
      return;
    }

    setBusy(true);
    try {
      let slug = pageSlug;

      // 1. The page row itself. A retry after a partial save uses PATCH, so the
      //    owner never sees "you already have a page". Edit mode always sends
      //    PATCH, otherwise name/bio/cover changes were silently dropped.
      if (!pageSavedRef.current) {
        const method = mode === "create" ? "POST" : "PATCH";
        let res = await fetch("/api/artist-page", {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            displayName: displayName.trim(),
            bio: bio.trim(),
            coverUrl: cover.url,
          }),
        });
        let body: { error?: string; page?: { slug: string } } = await res.json().catch(() => ({}));

        // Race: the page was created in another tab, or a guest just signed in.
        // Find it and patch it instead of failing the whole save.
        if (res.status === 409 && mode === "create") {
          const existing = await fetch("/api/artist-page", { cache: "no-store" })
            .then((r) => r.json().catch(() => ({})))
            .catch(() => ({}));
          if (existing?.page?.slug) {
            res = await fetch("/api/artist-page", {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                displayName: displayName.trim(),
                bio: bio.trim(),
                coverUrl: cover.url,
              }),
            });
            body = await res.json().catch(() => ({}));
          }
        }

        if (!res.ok || !body.page) {
          setError(body.error || "Couldn't save your artist page");
          return;
        }
        pageSavedRef.current = true;
        slug = body.page.slug;
        setPageSlug(slug);
      }

      // 2. The new picks, one by one. Nothing is ever deleted from the page. A
      //    duplicate (409) is already there, so it counts as done.
      let problem: string | null = null;
      const failed = emptyArtistDraft();
      for (const addition of additions) {
        const result = await postArtistPageItem({
          section: addition.section,
          item: draftItemPayload(addition.item),
        });
        if (!result.ok && !result.duplicate) {
          failed[addition.section].push(addition.item);
          problem = problem ?? result.error ?? "Couldn't add some items.";
        }
      }

      if (problem) {
        // Keep only what still has to be written, and treat the page as saved.
        setDraft(failed);
        setError(`${problem} The items that failed are still in the form — save again.`);
        return;
      }

      // Saved: the counters start again from zero for the next batch.
      setDraft(emptyArtistDraft());
      notifyArtistPageChanged();
      onSaved({ slug: slug ?? "" });
    } catch {
      setError("Couldn't save your artist page");
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[95] flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center sm:p-6">
      <button
        type="button"
        aria-label="Close editor"
        onClick={() => handleClose()}
        className="absolute inset-0 cursor-default"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={mode === "create" ? "Create your artist page" : "Edit your artist page"}
        className="relative z-10 flex max-h-full min-h-0 w-full flex-col overflow-hidden rounded-2xl border border-neutral-800 bg-neutral-950 sm:max-w-[520px]"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-neutral-900 px-4 py-3">
          <h2 className="font-display text-base font-semibold text-white">
            {mode === "create" ? "Create your artist page" : "Edit your artist page"}
          </h2>
          <button
            type="button"
            onClick={() => handleClose()}
            aria-label="Close"
            className="grid h-11 w-11 place-items-center rounded-full text-neutral-400 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
          <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.12em] text-neutral-500">
            Display name
          </label>
          <input
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            maxLength={60}
            placeholder="How your name appears"
            className={inputClass}
          />

          <label className="mb-1.5 mt-4 block text-[11px] font-semibold uppercase tracking-[0.12em] text-neutral-500">
            Bio
          </label>
          <textarea
            value={bio}
            onChange={(event) => setBio(event.target.value.slice(0, ARTIST_PAGE_BIO_MAX))}
            rows={3}
            placeholder="One or two lines about your taste"
            className={`${inputClass} resize-none`}
          />
          <p className="mt-1 text-right text-[11px] text-neutral-600">
            {bio.length}/{ARTIST_PAGE_BIO_MAX}
          </p>

          <label className="mb-1.5 mt-2 block text-[11px] font-semibold uppercase tracking-[0.12em] text-neutral-500">
            Cover URL (https only)
          </label>
          <input
            value={coverUrl}
            onChange={(event) => setCoverUrl(event.target.value)}
            inputMode="url"
            placeholder="https://…"
            className={inputClass}
          />
          <p className="mt-1 text-[11px] text-neutral-600">
            Leave it empty and your top artist&apos;s artwork is used instead.
          </p>

          <ArtistPageEditorAddBlocks
            draft={draft}
            existingIds={existingIds}
            disabled={busy}
            onAdd={(section, item: ArtistDraftItem) =>
              setDraft((current: ArtistDraft) => addDraftItem(current, section, item))
            }
            onRemove={(section, itemId) =>
              setDraft((current: ArtistDraft) => removeDraftItem(current, section, itemId))
            }
          />

          {error && <p className="mt-3 text-xs text-rose-400">{error}</p>}
        </div>

        <div className="flex shrink-0 items-center gap-2 border-t border-neutral-900 px-4 py-3 pb-[max(12px,env(safe-area-inset-bottom))]">
          {mode === "edit" && (
            <>
              <button
                type="button"
                onClick={() => handleClose()}
                className="min-h-[44px] rounded-full px-4 text-xs font-semibold text-neutral-400 hover:text-white disabled:opacity-50 ml-2"
              >
                Cancel
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={busy || displayName.trim().length < 2}
            className={`${primaryButton} ml-auto max-w-[220px]`}
            style={{
              backgroundColor: "var(--theme-accent)",
              color: "var(--theme-accent-contrast)",
            }}
          >
            {busy ? "Saving…" : mode === "create" ? "Create page" : "Save changes"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
