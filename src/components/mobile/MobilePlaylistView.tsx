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
  offline?: boolean;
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
  offline = false,
  notice,
  onBack,
  onToggleSave,
  onShare,
  onAddToArtistPage,
}: MobilePlaylistViewProps) {
  const artwork = playlist
    ? getArtworkUrlForRole(playlist.thumbnail, "large") || getDefaultArtworkFallbackUrl()
    : null;

  const menuItems: MobileCollectionMenuItem[] = [
    { label: isSaved ? "Remove from library" : "Save playlist", onClick: onToggleSave },
  ];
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
      offline={offline}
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
      menuItems={offline ? [] : menuItems}
      secondaryAction={offline ? undefined : {
        active: isSaved,
        activeIcon: <Check aria-hidden="true" />,
        inactiveIcon: <Plus aria-hidden="true" />,
        activeLabel: "Remove from library",
        inactiveLabel: "Save to library",
        onClick: onToggleSave,
      }}
      downloadGroup={!offline && playlist ? { kind: "playlist", id: `playlist:${playlist.id}`, title: playlist.title, artworkUrl: playlist.thumbnail, author: playlist.author } : undefined}
      resetKey={playlist?.id}
    />
  );
}

export default MobilePlaylistView;
