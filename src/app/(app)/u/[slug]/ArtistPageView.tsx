"use client";

/**
 * A public /u/<slug> page: bold name + cover, then four rows the owner filled
 * deliberately (picks, playlists, albums, one artist pick). Read-only for
 * visitors and guests; the owner gets Edit and a top-right "⋯" menu.
 *
 * The API decides ownership from the session, so this view only shows the
 * controls — it never authorises anything, and nothing is auto-filled from the
 * library.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "@/lib/appRouter";
import {
  ArrowLeft,
  ArrowUpDown,
  Check,
  Copy,
  MoreVertical,
  PenLine,
  Sparkles,
  Trash2,
} from "lucide-react";
import { AuthModal } from "@/components/AuthModal";
import { ArtistCover, ArtistHero } from "@/components/artist-page/ArtistHero";
import { ArtistPageEditor } from "@/components/artist-page/ArtistPageEditor";
import { ArtistSections } from "@/components/artist-page/ArtistSections";
import { usePlayer } from "@/context/PlayerContext";
import { useDetailBack } from "@/hooks/useDetailBack";
import { initialsOf, type ArtistPagePayload } from "@/lib/artistPage";
import {
  ARTIST_SECTION_KEYS,
  type ArtistPageItem,
  type ArtistPageSection,
  type ArtistSectionKey,
} from "@/lib/artistPageContent";
import { notifyArtistPageChanged, ARTIST_PAGE_CHANGED_EVENT } from "@/lib/artistPageClient";
import { showSettingSaved, showToastError } from "@/lib/settingsFeedback";

const ROW_NOUN: Record<ArtistSectionKey, [string, string]> = {
  picks: ["pick", "picks"],
  playlists: ["playlist", "playlists"],
  albums: ["album", "albums"],
  artist: ["artist pick", "artist picks"],
};

function statsLineOf(sections: ArtistPageSection[]): string | null {
  const parts = sections
    .map((section) => {
      const count = section.items.length;
      if (count === 0) return "";
      const [one, many] = ROW_NOUN[section.key];
      return `${count} ${count === 1 ? one : many}`;
    })
    .filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function ArtistPageView({ slug }: { slug: string }) {
  const router = useRouter();
  const { goBack, label: backLabel } = useDetailBack();
  const { user } = usePlayer();
  const signedIn = Boolean(user?.email);

  const [payload, setPayload] = useState<ArtistPagePayload | null>(null);
  const [sections, setSections] = useState<ArtistPageSection[]>([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reorderMode, setReorderMode] = useState(false);
  const [itemReorderSection, setItemReorderSection] = useState<ArtistSectionKey | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [shareFallback, setShareFallback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // Read inside the unmount cleanup to know whether a card row was mid-reorder.
  const itemReorderRef = useRef<ArtistSectionKey | null>(null);
  const rowReorderRef = useRef(false);
  useEffect(() => {
    itemReorderRef.current = itemReorderSection;
  }, [itemReorderSection]);
  useEffect(() => {
    rowReorderRef.current = reorderMode;
  }, [reorderMode]);

  const load = useCallback(async () => {
    setLoading(true);
    setMissing(false);
    try {
      const res = await fetch(`/api/artist-page?slug=${encodeURIComponent(slug)}`, { cache: "no-store" });
      if (res.status === 404 || res.status === 403) {
        setPayload(null);
        setSections([]);
        setMissing(true);
        return;
      }
      if (!res.ok) throw new Error("Failed to load artist page");
      const data = (await res.json()) as ArtistPagePayload;
      setPayload(data);
      const loadedSections = Array.isArray(data.sections) ? data.sections : [];
      setSections(loadedSections);

      // Older playlist snapshots stored no track count, so their cards read
      // "0 songs". Ask the counts route only for the ones still missing. The
      // catalogue browseId is the better lookup key; a card keeps its own
      // itemId, so map each request id back to the cards that need it.
      const missingByLookup = new Map<string, string[]>();
      for (const section of loadedSections) {
        for (const item of section.items) {
          if (item.type !== "playlist" || item.trackCount !== 0) continue;
          const lookup = item.browseId || item.itemId;
          const ids = missingByLookup.get(lookup) ?? [];
          ids.push(item.itemId);
          missingByLookup.set(lookup, ids);
        }
      }
      const missingIds = Array.from(missingByLookup.keys());
      if (missingIds.length > 0) {
        fetch("/api/artist-page/counts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: missingIds }),
        })
          .then((r) => (r.ok ? (r.json() as Promise<{ counts?: Record<string, number> }>) : null))
          .then((body) => {
            const counts = body?.counts;
            if (!counts) return;
            const byItemId = new Map<string, number>();
            for (const [lookup, itemIds] of missingByLookup) {
              const count = counts[lookup];
              if (!count) continue;
              for (const itemId of itemIds) byItemId.set(itemId, count);
            }
            if (byItemId.size === 0) return;
            setSections((prev) =>
              prev.map((section) => ({
                ...section,
                items: section.items.map((item) =>
                  item.type === "playlist" && item.trackCount === 0 && byItemId.get(item.itemId)
                    ? { ...item, trackCount: byItemId.get(item.itemId) as number }
                    : item,
                ),
              })),
            );
          })
          .catch(() => {
            // Counts are a nicety; the page works without them.
          });
      }
    } catch {
      setPayload(null);
      setSections([]);
      setMissing(true);
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load, user?.id]);

  // "Add to artist page" anywhere in the app refreshed this page's data.
  useEffect(() => {
    const onChange = () => void load();
    window.addEventListener(ARTIST_PAGE_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(ARTIST_PAGE_CHANGED_EVENT, onChange);
  }, [load]);

  const openEditor = () => {
    if (signedIn) setEditorOpen(true);
    else setAuthOpen(true);
  };

  const closeMenu = () => {
    setMenuOpen(false);
    setConfirmDelete(false);
  };

  const handleShare = async () => {
    if (!payload) return;
    const url = `${window.location.origin}/u/${encodeURIComponent(payload.page.slug)}`;
    setShareFallback(null);
    closeMenu();
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
        throw new Error("clipboard-unavailable");
      }
      await navigator.clipboard.writeText(url);
      showSettingSaved("Link copied");
    } catch {
      setShareFallback(url);
      showToastError("Couldn't copy the link — copy it below");
    }
  };

  const saveOrder = async (next: ArtistPageSection[]) => {
    const visible = next.map((section) => section.key);
    const rest = ARTIST_SECTION_KEYS.filter((key) => !visible.includes(key));
    try {
      const res = await fetch("/api/artist-page/sections", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order: [...visible, ...rest] }),
      });
      if (!res.ok) {
        const body: { error?: string } = await res.json().catch(() => ({}));
        throw new Error(body.error || "Couldn't save the new order");
      }
      showSettingSaved("Row order saved");
    } catch (err) {
      showToastError(err instanceof Error ? err.message : "Couldn't save the new order");
      void load();
    }
  };

  const moveSection = (key: ArtistSectionKey, direction: -1 | 1) => {
    const index = sections.findIndex((section) => section.key === key);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= sections.length) return;
    const next = [...sections];
    [next[index], next[target]] = [next[target], next[index]];
    setSections(next);
    void saveOrder(next);
  };

  /** Toggling the row-order mode, with the same confirmation on the way out. */
  const toggleRowReorder = () => {
    if (reorderMode) {
      setReorderMode(false);
      showSettingSaved("Reorder done");
    } else {
      // When entering reorder mode from the menu, start with the first reorderable section.
      // This ensures the per-row "Done" button appears so the user can confirm.
      const firstKey = ARTIST_SECTION_KEYS[0];
      setItemReorderSection(firstKey);
      setReorderMode(true);
    }
    closeMenu();
  };

  /** Starting the sideways card reorder for one row. */
  const startItemReorder = (key: ArtistSectionKey) => {
    setReorderMode(false);
    setItemReorderSection(key);
  };

  const finishItemReorder = () => {
    setItemReorderSection(null);
    showSettingSaved("Reorder done");
  };

  /**
   * Cards drop into their new order immediately, so the layout survives a
   * reload even if the tab is closed. The optimistic update keeps the rail in
   * sync while the PATCH lands.
   */
  const saveItemOrder = useCallback(
    async (key: ArtistSectionKey, items: ArtistPageItem[]) => {
      setSections((prev) =>
        prev.map((section) => (section.key === key ? { ...section, items } : section)),
      );
      try {
        const res = await fetch("/api/artist-page/items", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ section: key, order: items.map((item) => item.itemId) }),
        });
        if (!res.ok) {
          const body: { error?: string } = await res.json().catch(() => ({}));
          throw new Error(body.error || "Couldn't save the new order");
        }
      } catch (err) {
        showToastError(err instanceof Error ? err.message : "Couldn't save the new order");
        void load();
      }
    },
    [load],
  );

  // Leaving the page (back, home, any link) while reorder mode is open: if
  // item-level reorder was active, finish it silently (order was already saved
  // on drop). If row-level reorder was active, just reset it without a message.
  useEffect(() => {
    return () => {
      if (itemReorderRef.current) {
        // Item-level reorder: finish silently since order persisted on drop
        finishItemReorder();
      } else if (rowReorderRef.current) {
        // Row-level reorder: reset without showing a message
        setReorderMode(false);
        setItemReorderSection(null);
      }
    };
  }, []);

  const deletePage = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/artist-page", { method: "DELETE" });
      if (!res.ok) {
        const body: { error?: string } = await res.json().catch(() => ({}));
        throw new Error(body.error || "Couldn't delete your artist page");
      }
      closeMenu();
      notifyArtistPageChanged();
      router.replace("/");
    } catch (err) {
      showToastError(err instanceof Error ? err.message : "Couldn't delete your artist page");
    } finally {
      setBusy(false);
    }
  };

  const createCta = (
    <button
      type="button"
      onClick={openEditor}
      className="inline-flex min-h-[44px] items-center gap-2 rounded-full px-5 text-sm font-semibold transition-transform active:scale-95"
      style={{ backgroundColor: "var(--theme-accent)", color: "var(--theme-accent-contrast)" }}
    >
      <Sparkles className="h-4 w-4" />
      Create your artist page
    </button>
  );

  const ownerMenu = payload?.isOwner ? (
    <div className="relative" ref={menuRef}>
      <button
        type="button"
        onClick={() => {
          setMenuOpen((open) => !open);
          setConfirmDelete(false);
        }}
        aria-label="Artist page options"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        className="grid h-11 w-11 place-items-center rounded-full border border-white/10 bg-neutral-900/80 text-neutral-300 transition-colors hover:text-white"
      >
        <MoreVertical className="h-5 w-5" />
      </button>
      {menuOpen && (
        <>
          <button
            type="button"
            aria-label="Close menu"
            onClick={closeMenu}
            className="fixed inset-0 z-[75] cursor-default"
          />
          <div
            role="menu"
            aria-label="Artist page options"
            className="fixed inset-x-0 bottom-0 z-[80] rounded-t-2xl border-t border-neutral-800 bg-neutral-950 p-2 pb-[max(12px,env(safe-area-inset-bottom))] shadow-2xl sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-0 sm:top-12 sm:w-56 sm:rounded-xl sm:border sm:pb-2"
          >
            <button
              type="button"
              role="menuitem"
              onClick={toggleRowReorder}
              className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-sm text-neutral-200 hover:bg-neutral-900"
            >
              {reorderMode ? <Check className="h-4 w-4" /> : <ArrowUpDown className="h-4 w-4" />}
              {reorderMode ? "Done reordering" : "Reorder rows"}
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => void handleShare()}
              className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-sm text-neutral-200 hover:bg-neutral-900"
            >
              <Copy className="h-4 w-4" />
              Share (copy link)
            </button>
            <div className="my-1 h-px bg-neutral-800" />
            <button
              type="button"
              role="menuitem"
              onClick={() => void deletePage()}
              disabled={busy}
              className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-sm text-rose-400 hover:bg-rose-500/10 disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" />
              {confirmDelete ? "Tap again to delete" : "Delete page"}
            </button>
            <p className="px-3 pb-1 text-[11px] leading-snug text-neutral-500">
              Deleting removes the public link and everything on this page.
            </p>
          </div>
        </>
      )}
    </div>
  ) : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-gradient-to-b from-neutral-900 via-neutral-950 to-[var(--background)]">
      <main className="app-scroll-pad flex-1 overflow-y-auto px-4 py-4 pb-24 scrollbar-thin scrollbar-thumb-neutral-800 sm:px-8 sm:py-6 sm:pb-16">
        <button
          type="button"
          onClick={goBack}
          className="-mx-1 mb-3 inline-flex min-h-11 items-center gap-2 px-1 text-sm text-neutral-400 transition-colors hover:text-white sm:mb-6"
        >
          <ArrowLeft className="h-4 w-4" />
          {backLabel}
        </button>

        {loading ? (
          <div className="py-20 text-center text-neutral-400">
            <div
              className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-2 border-t-transparent"
              style={{ borderColor: "var(--theme-accent)", borderTopColor: "transparent" }}
            />
            <p className="text-xs font-mono">Loading artist page…</p>
          </div>
        ) : !payload || missing ? (
          <div className="mx-auto max-w-[560px] py-14 text-center sm:py-20">
            <ArtistCover src={null} alt="" initials="?" className="mx-auto h-20 w-20 rounded-full" />
            <h1 className="mt-5 font-display text-3xl font-bold tracking-tight text-white">
              No artist page here
            </h1>
            <p className="mx-auto mt-2 max-w-[42ch] text-sm text-neutral-400">
              This link doesn&apos;t have a page yet. Artists on Shubhu get one page for the picks
              they choose.
            </p>
            <div className="mt-6 flex flex-col items-center gap-2">{createCta}</div>
            {!signedIn && <p className="mt-3 text-[11px] text-neutral-500">You&apos;ll sign in first.</p>}
          </div>
        ) : (
          <div className="animate-in fade-in duration-200">
            <ArtistHero
              displayName={payload.page.displayName}
              bio={payload.page.bio}
              coverUrl={payload.page.coverUrl}
              coverFallbackUrl={payload.coverFallbackUrl}
              initials={initialsOf(payload.page.displayName)}
              statsLine={statsLineOf(sections)}
              menu={ownerMenu}
              actions={
                payload.isOwner ? (
                  <button
                    type="button"
                    onClick={() => setEditorOpen(true)}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-full border px-4 text-sm font-semibold text-white transition-transform active:scale-95"
                    style={{ borderColor: "rgba(var(--theme-accent-rgb), 0.45)" }}
                  >
                    <PenLine className="h-4 w-4" />
                    Edit page
                  </button>
                ) : null
              }
            />

            {shareFallback && (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-white/10 bg-neutral-900/70 p-2">
                <input
                  readOnly
                  value={shareFallback}
                  onFocus={(event) => event.currentTarget.select()}
                  aria-label="Your artist page link"
                  className="min-w-0 flex-1 bg-transparent px-2 text-xs text-neutral-200 outline-none"
                />
                <span className="shrink-0 text-[11px] text-neutral-500">Select to copy</span>
              </div>
            )}

            {reorderMode && sections.length > 0 && (
              <p className="mt-4 rounded-xl border border-white/10 bg-neutral-900/60 px-3 py-2 text-xs text-neutral-300">
                Use the arrows next to a row to move it. The order is saved to your page.
              </p>
            )}

            {itemReorderSection && (
              <div className="sticky top-2 z-20 mt-4 flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-neutral-900/95 px-3 py-2 shadow-lg backdrop-blur">
                <p className="min-w-0 truncate text-xs text-neutral-300">
                  Drag the cards sideways to reorder them.
                </p>
                <button
                  type="button"
                  onClick={finishItemReorder}
                  className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full px-4 text-xs font-bold transition-transform active:scale-95"
                  style={{
                    backgroundColor: "var(--theme-accent)",
                    color: "var(--theme-accent-contrast)",
                  }}
                >
                  <Check className="h-4 w-4" />
                  Done
                </button>
              </div>
            )}

            {sections.length > 0 ? (
              <ArtistSections
                sections={sections}
                displayName={payload.page.displayName}
                reorderMode={reorderMode}
                onMove={moveSection}
                canEdit={payload.isOwner}
                onChanged={() => void load()}
                itemReorderSection={itemReorderSection}
                onStartItemReorder={startItemReorder}
                onFinishItemReorder={finishItemReorder}
                onSaveItemOrder={saveItemOrder}
              />
            ) : payload.isOwner ? (
              <section className="mt-8 rounded-2xl border border-dashed border-white/10 px-4 py-6 sm:mt-10 sm:px-6">
                <h2 className="font-display text-lg font-semibold text-white">Your page is empty</h2>
                <p className="mt-1.5 max-w-[52ch] text-sm leading-relaxed text-neutral-400">
                  Add your first pick: open any song&apos;s ⋯ menu and choose{" "}
                  <span className="text-neutral-200">Add to artist page</span>. Playlist and album
                  headers have the same option, so you can fill all four rows yourself.
                </p>
              </section>
            ) : (
              <p className="mt-8 rounded-2xl border border-dashed border-white/10 px-4 py-8 text-center text-sm text-neutral-400 sm:mt-10">
                Nothing here yet — the owner hasn&apos;t added any picks.
              </p>
            )}

            {!payload.isOwner && (
              <section className="mt-10 flex flex-col items-start gap-3 border-t border-neutral-900 pt-6 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-neutral-400">
                  Want a page like this? Pick your own rows and share one link.
                </p>
                {createCta}
              </section>
            )}
          </div>
        )}
      </main>
      <AuthModal
        isOpen={authOpen}
        mode="signin"
        onModeChange={(mode) => {
          if (mode === "signup") setAuthOpen(true);
        }}
        onClose={() => setAuthOpen(false)}
      />

      {editorOpen &&
        (payload?.isOwner ? (
          <ArtistPageEditor
            open
            mode="edit"
            initial={{
              displayName: payload.page.displayName,
              bio: payload.page.bio ?? "",
              coverUrl: payload.page.coverUrl ?? "",
            }}
            onClose={() => setEditorOpen(false)}
            existingIds={{
              picks: sections.find((s) => s.key === "picks")?.items.map((item) => item.itemId) ?? [],
              playlists: sections.find((s) => s.key === "playlists")?.items.map((item) => item.itemId) ?? [],
              albums: sections.find((s) => s.key === "albums")?.items.map((item) => item.itemId) ?? [],
              artist: sections.find((s) => s.key === "artist")?.items.map((item) => item.itemId) ?? [],
            }}
            onSaved={(page) => {
              setEditorOpen(false);
              if (page.slug !== payload.page.slug) {
                router.replace(`/u/${encodeURIComponent(page.slug)}`);
              }
              void load();
            }}
            onDeleted={() => {
              setEditorOpen(false);
              router.replace("/");
            }}
          />
        ) : (
          <ArtistPageEditor
            open
            mode="create"
            initial={{ displayName: user?.username ?? "", bio: "", coverUrl: "" }}
            onClose={() => setEditorOpen(false)}
            onSaved={(page) => {
              setEditorOpen(false);
              router.replace(`/u/${encodeURIComponent(page.slug)}`);
            }}
          />
        ))}
    </div>
  );
}
