import { PodcastView } from "./PodcastView";

export const instant = false;

export default async function PodcastPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <PodcastView id={id} />;
}
