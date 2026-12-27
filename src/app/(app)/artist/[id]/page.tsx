import { ArtistView } from "./ArtistView";
import { ArtistPageView } from "../../u/[slug]/ArtistPageView";
import { ARTIST_PAGE_SLUG_RE } from "@/lib/artistPage";

export const instant = false;

export default async function ArtistPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  let decoded = id;
  try {
    decoded = decodeURIComponent(id);
  } catch {
    decoded = id;
  }

  // A lower-case slug (e.g. "sandesh") is a user's public artist page; render
  // the same page the /u/<slug> route uses so /artist/<slug> works as a
  // shareable alias. Catalogue channel ids (UC…, FEmusic…) contain capitals and
  // must never be lower-cased into a slug, or every artist would miss this
  // route and land on an empty "No artist page here" screen.
  if (ARTIST_PAGE_SLUG_RE.test(decoded)) {
    return <ArtistPageView slug={decoded} />;
  }

  // Otherwise, treat as artist browse id and show the catalogue detail page.
  return <ArtistView id={id} />;
}
