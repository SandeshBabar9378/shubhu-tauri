"use client";

import React from "react";
import { Check, Plus } from "lucide-react";
import { Track } from "@/lib/types";
import { getArtworkUrlForRole, getDefaultArtworkFallbackUrl } from "@/lib/artwork";
import { MobileCollectionView, type MobileCollectionMenuItem } from "./MobileCollectionView";

export interface MobilePlaylistData {
  id: string;
  title: string;
  author: string;
  thumbnail: string;
  trackCount: number;
  tracks: unknown[];
  isOwner?: boolean;
  shareMode?: string | null;
  shareToken?: string | null;
}

interface MobilePlaylistViewProps {
  playlist: MobilePlaylistData | null;
  tracks: Track[];
  loading: boolean;
  error: string | null;
  isSaved: boolean;
  isTestPlaylist: boolean;
  notice?: string | null;
  onBack: () => void;
  onToggleSave: () => void;
  onShare: () => void;
  onAddToArtistPage: () => void;
}

export function MobilePlaylistView({
  playlist,
  tracks,
  loading,
  error,
  isSaved,
  isTestPlaylist,
  notice,
  onBack,
  onToggleSave,
  onShare,
  onAddToArtistPage,
}: MobilePlaylistViewProps) {
  const artwork = playlist
    ? getArtworkUrlForRole(playlist.thumbnail, "large") || getDefaultArtworkFallbackUrl()
    : null;

  // Download is a placeholder for now: save the playlist, then show the note.
  const handleDownloadFeature = async (): Promise<string> => {
    if (!isSaved) onToggleSave();
    return isSaved
      ? "Download feature coming soon"
      : "Saved to library · Download feature coming soon";
  };
  const menuItems: MobileCollectionMenuItem[] = [
    { label: isSaved ? "Remove from library" : "Save playlist", onClick: onToggleSave },
  ];
  if (tracks.length > 0) {
    menuItems.push({ label: "Download", onClick: handleDownloadFeature });
  }
  if (playlist?.isOwner && !isTestPlaylist) {
    menuItems.push({ label: "Share playlist", onClick: onShare });
  }
  if (!isTestPlaylist) {
    menuItems.push({ label: "Add to artist page", onClick: onAddToArtistPage });
  }

  return (
    <MobileCollectionView
      title={playlist?.title ?? "Playlist"}
      artwork={artwork}
      tracks={tracks}
      loading={loading}
      loadingText="Loading playlist…"
      error={error}
      errorTitle="Could not load playlist"
      errorFallback="Playlist not found"
      hasContent={Boolean(playlist)}
      notice={notice}
      emptyTitle="This playlist has no tracks"
      onBack={onBack}
      playlistId={playlist?.isOwner && !isTestPlaylist ? playlist.id : undefined}
      menuItems={menuItems}
      secondaryAction={{
        active: isSaved,
        activeIcon: <Check aria-hidden="true" />,
        inactiveIcon: <Plus aria-hidden="true" />,
        activeLabel: "Remove from library",
        inactiveLabel: "Save to library",
        onClick: onToggleSave,
      }}
      resetKey={playlist?.id}
    />
  );
}

export default MobilePlaylistView;
