import { notFound } from "next/navigation";
import { PodcastCategoryView } from "@/components/podcast/PodcastBrowseViews";
import { getPodcastCategory } from "@/lib/podcasts";

export const instant = false;

export default async function PodcastCategoryPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const category = getPodcastCategory(decodeURIComponent(slug));
  if (!category) notFound();
  return <PodcastCategoryView category={category} />;
}
