"use client";

/** The "add content" part of the artist page editor. Four stacked blocks, each with its own search box. A block shows only its own type (song / playlist / album / artist page), and anything picked lands in a small chip list under that search box, so the owner can keep searching without closing the form. Nothing is written here: the editor saves the draft. */

import React, { useEffect, useRef, useState } from "react";
import { Check, Loader2, Search, X } from "lucide-react";
import {
  ARTIST_EDITOR_BLOCKS,
  ARTIST_EDITOR_LIMITS,
  draftItemsFromSearch,
  type ArtistDraft,
  type ArtistDraftItem,
  type ArtistEditorBlock,
} from "@/lib/artistPageDraft";
import type { ArtistSectionKey } from "@/lib/artistPageContent";

const SEARCH_DEBOUNCE_MS = 350;
const RESULT_LIMIT = 8;

function searchUrl(section: ArtistSectionKey, query: string): string {
  return `/api/search?q=${encodeURIComponent(query)}&limit=12`;
}

export interface ArtistPageEditorAddBlocksProps {
  draft: ArtistDraft;
  /** Item ids already on the page, so a duplicate shows as "Added". */
  existingIds?: Record<ArtistSectionKey, string[]>;
  onAdd: (section: ArtistSectionKey, item: ArtistDraftItem) => void;
  onRemove: (section: ArtistSectionKey, itemId: string) => void;
  disabled?: boolean;
}

export function ArtistPageEditorAddBlocks({
  draft,
  existingIds,
  onAdd,
  onRemove,
  disabled = false,
}: ArtistPageEditorAddBlocksProps) {
  return (
    <div>
      <p className="mt-5 text-[11px] font-semibold uppercase tracking-[0.12em] text-neutral-500">
        Add to your page
      </p>
      <p className="mt-1 text-[11px] text-neutral-600">
        Search, tap a result to pick it, then save at the bottom.
      </p>
      {ARTIST_EDITOR_BLOCKS.map((block) => (
        <AddBlock
          key={block.section}
          block={block}
          items={draft[block.section]}
          existingIds={existingIds?.[block.section] ?? []}
          onAdd={onAdd}
          onRemove={onRemove}
          disabled={disabled}
        />
      ))}
    </div>
  );
}

function AddBlock({
  block,
  items,
  existingIds,
  onAdd,
  onRemove,
  disabled,
}: {
  block: ArtistEditorBlock;
  items: ArtistDraftItem[];
  existingIds: string[];
  onAdd: (section: ArtistSectionKey, item: ArtistDraftItem) => void;
  onRemove: (section: ArtistSectionKey, itemId: string) => void;
  disabled: boolean;
}) {
  const { section, label, title, placeholder } = block;
  const limit = ARTIST_EDITOR_LIMITS[section];
  const full = items.length >= limit;

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ArtistDraftItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const alreadyOnPage = new Set(existingIds);
  const picked = new Set(items.map((item) => item.itemId));

  // One debounced request per block; a new query aborts the old one.
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2 || full) {
      // Deferred so clearing the box is not a synchronous setState in the
      // effect body (which would render twice on every keystroke).
      const reset = window.setTimeout(() => {
        setResults([]);
        setSearching(false);
      }, 0);
      return () => window.clearTimeout(reset);
    }

    const controller = new AbortController();

    const timer = setTimeout(() => {
      setSearching(true);
      setSearchError(false);
      void (async () => {
        try {
          const res = await fetch(searchUrl(section, trimmed), {
            signal: controller.signal,
            cache: "no-store",
          });
          if (!res.ok) throw new Error("search failed");
          const body: unknown = await res.json();
          if (controller.signal.aborted) return;
          setResults(draftItemsFromSearch(section, body).slice(0, RESULT_LIMIT));
        } catch {
          if (controller.signal.aborted) return;
          setResults([]);
          setSearchError(true);
        } finally {
          if (!controller.signal.aborted) setSearching(false);
        }
      })();
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [query, section, full]);

  const pick = (item: ArtistDraftItem) => {
    if (disabled || full || picked.has(item.itemId)) return;
    onAdd(section, item);
    setQuery("");
    setResults([]);
    inputRef.current?.focus();
  };

  return (
    <section
      aria-label={title}
      className="mt-3 box-border overflow-hidden rounded-xl border border-neutral-900 bg-neutral-900/40 p-3.5"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="min-w-0 truncate text-sm font-semibold text-white">{title}</h3>
        <span className="shrink-0 font-mono text-[11px] text-neutral-500">
          {label} {items.length}/{limit}
        </span>
      </div>

      <div className="relative">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-500"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={full ? "Limit reached" : placeholder}
          disabled={disabled || full}
          aria-label={placeholder}
          className="artist-editor-input min-h-[44px] w-full rounded-lg border border-neutral-800 bg-neutral-950 py-2.5 pl-9 pr-9 text-sm text-white placeholder-neutral-600 outline-none transition-colors focus:border-[var(--theme-accent)] disabled:opacity-50"
        />
        {searching && (
          <Loader2
            className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-neutral-500"
            aria-hidden="true"
          />
        )}
      </div>

      {full && (
        <p className="mt-1.5 text-[11px] text-neutral-500">Save, then add more.</p>
      )}
      {!full && searchError && (
        <p className="mt-1.5 text-[11px] text-rose-400">Couldn&apos;t search right now. Try again.</p>
      )}

      {/* What this save will add. Without this the picked item vanished as soon
          as the search box cleared, which made a second pick look broken. */}
      {items.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {items.map((item) => (
            <li key={item.itemId}>
              <span className="flex max-w-full items-center gap-1.5 rounded-full border border-white/10 bg-neutral-950 py-1 pl-2.5 pr-1 text-[11px] text-neutral-200">
                <span className="max-w-[180px] truncate">{item.title}</span>
                <button
                  type="button"
                  onClick={() => onRemove(section, item.itemId)}
                  disabled={disabled}
                  aria-label={`Remove ${item.title}`}
                  className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-neutral-400 hover:bg-white/10 hover:text-white disabled:opacity-50"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}

      {!full && results.length > 0 && (
        <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto overscroll-contain">
          {results.map((item) => {
            const already = alreadyOnPage.has(item.itemId);
            const selected = picked.has(item.itemId);
            return (
              <li key={item.itemId}>
                <button
                  type="button"
                  onClick={() => pick(item)}
                  disabled={disabled || selected}
                  aria-label={
                    selected
                      ? `${item.title} selected`
                      : already
                        ? `Add ${item.title} (already on page)`
                        : `Add ${item.title}`
                  }
                  className="flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-neutral-900 disabled:opacity-60"
                >
                  <span className="h-9 w-9 shrink-0 overflow-hidden rounded-md bg-neutral-800">
                    {item.coverUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={item.coverUrl}
                        alt=""
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    ) : null}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-white">{item.title}</span>
                    {item.subtitle && (
                      <span className="block truncate text-[11px] text-neutral-500">{item.subtitle}</span>
                    )}
                  </span>
                  {(already || selected) && (
                    <span className="flex shrink-0 items-center gap-1 text-[11px] font-semibold text-[var(--theme-accent-strong)]">
                      <Check className="h-4 w-4" aria-hidden="true" />{" "}
                      {already ? "Added" : "Selected"}
                    </span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  );
}