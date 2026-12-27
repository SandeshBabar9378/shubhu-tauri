import { PodcasterView } from "@/components/podcast/PodcastBrowseViews";

export const instant = false;

export default async function PodcasterPage({
  params,
}: {
  params: Promise<{ name: string }>;
}) {
  const { name } = await params;
  let decoded = name;
  try {
    decoded = decodeURIComponent(name);
  } catch {
    decoded = name;
  }
  return <PodcasterView name={decoded} />;
}
