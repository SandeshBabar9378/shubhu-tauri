"use client";

import { useEffect, useMemo, useState } from "react";
import { usePlayer } from "@/context/PlayerContext";
import { getDefaultArtworkFallbackUrl } from "@/lib/artwork";
import { downloadCollections, selectCollectionTracks, type DownloadCollectionRecord } from "@/lib/downloadCollections";
import type { DownloadGroupInfo } from "@/lib/downloadManager";
import type { Track } from "@/lib/types";
import { MobileCollectionView } from "./mobile/MobileCollectionView";
import { PlaylistCard } from "./PlaylistCard";

export function useCollectionManifest(group: DownloadGroupInfo, tracks: Track[], enabled: boolean) {
  // Callers may create arrays/objects during render. Only persist a changed manifest.
  const manifest = enabled ? JSON.stringify({ group, tracks }) : null;
  useEffect(() => {
    if (!manifest) return;
    const { group: source, tracks: members } = JSON.parse(manifest) as { group: DownloadGroupInfo; tracks: Track[] };
    void downloadCollections.registerGroup(source, members);
  }, [manifest]);
}

function useOfflineArtwork(blob?: Blob) {
  const [artwork, setArtwork] = useState<{ blob: Blob; url: string }>();
  useEffect(() => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    queueMicrotask(() => setArtwork({ blob, url }));
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return artwork && artwork.blob === blob ? artwork.url : getDefaultArtworkFallbackUrl();
}

export function OfflineCollectionCard({ collection, count, onClick }: {
  collection: DownloadCollectionRecord;
  count: number;
  onClick: () => void;
}) {
  const coverUrl = useOfflineArtwork(collection.artworkBlob);
  return <PlaylistCard compact downloaded playlist={{
    id: collection.id,
    name: collection.name,
    coverUrl,
    trackCount: count,
  }} onClick={onClick} />;
}

export function useOfflineCollection(id: string) {
  const { downloadCollections: collections, offlineIds, downloadRecords } = usePlayer();
  const collection = collections.find(item => item.id === id);
  const artwork = useOfflineArtwork(collection?.artworkBlob);
  const availableTracks = useMemo(() => {
    const records = new Map(downloadRecords.map(record => [record.id, record]));
    return selectCollectionTracks(collection, offlineIds).map(track => {
      const record = records.get(track.id);
      return { ...track, coverUrl: record?.coverUrl || track.coverUrl, localArtwork: record?.localArtwork, duration: record?.duration ?? track.duration };
    });
  }, [collection, downloadRecords, offlineIds]);
  return { collection, artwork, availableTracks };
}

export function OfflineCollection({ id, onBack, online = false }: { id: string; onBack: () => void; online?: boolean }) {
  const { collection, artwork, availableTracks } = useOfflineCollection(id);
  const tracks = online ? selectCollectionTracks(collection) : availableTracks;
  return <MobileCollectionView
    title={collection?.name ?? "Collection"}
    author={collection?.author}
    artwork={online ? collection?.artworkUrl || artwork : artwork}
    tracks={tracks}
    onBack={onBack}
    emptyTitle="No downloaded songs"
    resetKey={id}
    offline={!online}
  />;
}
