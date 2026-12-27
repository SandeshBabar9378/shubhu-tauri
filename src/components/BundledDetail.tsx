"use client";

import { lazy, Suspense } from "react";
import { useRouter } from "@/lib/appRouter";
import { ARTIST_PAGE_SLUG_RE } from "@/lib/artistPage";
import { getPodcastCategory } from "@/lib/podcasts";

const Settings = lazy(() => import("@/app/settings/page"));
const Album = lazy(() => import("@/app/(app)/album/[id]/AlbumView").then(m => ({ default: m.AlbumView })));
const Artist = lazy(() => import("@/app/(app)/artist/[id]/ArtistView").then(m => ({ default: m.ArtistView })));
const ArtistPage = lazy(() => import("@/app/(app)/u/[slug]/ArtistPageView").then(m => ({ default: m.ArtistPageView })));
const Mix = lazy(() => import("@/app/(app)/mix/[id]/MixView").then(m => ({ default: m.MixView })));
const Playlist = lazy(() => import("@/app/(app)/playlist/[id]/PlaylistView").then(m => ({ default: m.PlaylistView })));
const Podcast = lazy(() => import("@/app/(app)/podcast/[id]/PodcastView").then(m => ({ default: m.PodcastView })));
const PodcastCategory = lazy(() => import("@/components/podcast/PodcastBrowseViews").then(m => ({ default: m.PodcastCategoryView })));
const Podcaster = lazy(() => import("@/components/podcast/PodcastBrowseViews").then(m => ({ default: m.PodcasterView })));
const TrendingEpisodes = lazy(() => import("@/components/podcast/PodcastBrowseViews").then(m => ({ default: m.TrendingEpisodesView })));
const Replay = lazy(() => import("@/app/(app)/replay/[id]/ReplayView").then(m => ({ default: m.ReplayView })));
const SharedPlaylist = lazy(() => import("@/app/p/[token]/ShareLinkView").then(m => ({ default: m.ShareLinkView })));

function decodeSegment(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function BundledDetail({ pathname }: { pathname: string }) {
  const router = useRouter();
  const [, section, rawId = "", extra = ""] = pathname.split("/");
  const id = decodeSegment(rawId);
  let content: React.ReactNode;
  switch (section) {
    case "settings": content = <Settings />; break;
    case "album": content = <Album id={id} />; break;
    case "artist": content = ARTIST_PAGE_SLUG_RE.test(id) ? <ArtistPage slug={id} /> : <Artist id={id} />; break;
    case "u": content = <ArtistPage slug={id} />; break;
    case "playlist": content = <Playlist id={id} />; break;
    case "mix": content = <Mix id={id} />; break;
    case "replay": content = <Replay id={id} />; break;
    case "p": content = <SharedPlaylist token={id} />; break;
    case "podcast": {
      if (id === "category") {
        const category = getPodcastCategory(decodeSegment(extra));
        if (category) content = <PodcastCategory category={category} />;
      } else if (id === "podcaster" && extra) {
        content = <Podcaster name={decodeSegment(extra)} />;
      } else if (id === "trending-episodes") {
        content = <TrendingEpisodes />;
      } else {
        content = <Podcast id={id} />;
      }
      break;
    }
  }
  return (
    <Suspense fallback={<p className="p-6 text-sm text-neutral-400" role="status">Loading…</p>}>
      {content ?? (
        <div className="space-y-3 p-6">
          <p>This page is unavailable.</p>
          <button type="button" onClick={() => router.back()}>Back</button>
        </div>
      )}
    </Suspense>
  );
}
