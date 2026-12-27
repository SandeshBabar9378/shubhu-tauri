import { MixView } from "./MixView";

export const instant = false;

export default async function MixPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <MixView id={decodeURIComponent(id)} />;
}
