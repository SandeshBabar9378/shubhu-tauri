import { ArtistPageView } from "./ArtistPageView";

export const instant = false;

export default async function ArtistPageRoute({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  let decoded = slug;
  try {
    decoded = decodeURIComponent(slug);
  } catch {
    decoded = slug;
  }
  return <ArtistPageView slug={decoded.toLowerCase()} />;
}
