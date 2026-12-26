"use client";

/**
 * One global handler for "Add to artist page".
 *
 * Menus only broadcast `shubhu:artist-page-add`; this component owns the rest:
 * sign-in for guests, creating a page when the account has none, and the single
 * POST. Mounted once in AppShell, so the same behaviour exists on every page.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AuthModal } from "@/components/AuthModal";
import { ArtistPageEditor } from "@/components/artist-page/ArtistPageEditor";
import { usePlayer } from "@/context/PlayerContext";
import {
  ARTIST_PAGE_ADD_EVENT,
  notifyArtistPageChanged,
  postArtistPageItem,
  type ArtistPageAddRequest,
} from "@/lib/artistPageClient";
import { showSettingSaved, showToastError } from "@/lib/settingsFeedback";

export function ArtistPageQuickAdd() {
  const { user } = usePlayer();
  const signedIn = Boolean(user?.email);
  const [pending, setPending] = useState<ArtistPageAddRequest | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  // True only for an add that started while signed out: the effect below is
  // the single retry after sign-in, so a signed-in add is never posted twice.
  const awaitingSignInRef = useRef(false);

  const add = useCallback(async (request: ArtistPageAddRequest) => {
    const result = await postArtistPageItem(request);
    if (result.ok) {
      showSettingSaved("Added to your artist page");
      notifyArtistPageChanged();
      setPending(null);
      return;
    }
    if (result.status === 404) {
      // No page yet (or it was deleted elsewhere): ask for one, then retry.
      setEditorOpen(true);
      return;
    }
    if (result.duplicate) {
      showSettingSaved("Already on your artist page");
      setPending(null);
      return;
    }
    showToastError(result.error || "Couldn't add that to your artist page");
    setPending(null);
  }, []);

  useEffect(() => {
    const onAdd = (event: Event) => {
      const detail = (event as CustomEvent<ArtistPageAddRequest>).detail;
      if (!detail || !detail.item) return;
      setPending(detail);
      awaitingSignInRef.current = !signedIn;
      if (!signedIn) {
        setAuthOpen(true);
        return;
      }
      void add(detail);
    };
    window.addEventListener(ARTIST_PAGE_ADD_EVENT, onAdd);
    return () => window.removeEventListener(ARTIST_PAGE_ADD_EVENT, onAdd);
  }, [add, signedIn]);

  // After a guest signs in, the item they picked is added exactly once.
  useEffect(() => {
    if (!signedIn || !pending || !awaitingSignInRef.current) return;
    awaitingSignInRef.current = false;
    setAuthOpen(false);
    void add(pending);
  }, [add, pending, signedIn]);

  return (
    <>
      <AuthModal
        isOpen={authOpen}
        mode="signin"
        onModeChange={(mode) => {
          if (mode === "signup") setAuthOpen(true);
        }}
        onClose={() => {
          setAuthOpen(false);
          if (!signedIn) {
            // Signed-out guests are not left with a hidden pending add.
            setPending(null);
          }
        }}
      />

      {editorOpen && (
        <ArtistPageEditor
          open
          mode="create"
          initial={{ displayName: user?.username ?? "", bio: "", coverUrl: "" }}
          onClose={() => {
            setEditorOpen(false);
            setPending(null);
          }}
          onSaved={() => {
            setEditorOpen(false);
            showSettingSaved("Artist page created");
            notifyArtistPageChanged();
            const request = pending;
            if (request) void add(request);
          }}
        />
      )}
    </>
  );
}
