import { ReplayView } from "./ReplayView";

export const instant = false;

export default async function ReplayPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // The card id carries a colon (`week:2026-12-07`), and a param can arrive
  // still percent-encoded depending on how it was linked. Decode when needed.
  let decoded = id;
  try {
    decoded = decodeURIComponent(id);
  } catch {
    decoded = id;
  }
  return <ReplayView id={decoded} />;
}
