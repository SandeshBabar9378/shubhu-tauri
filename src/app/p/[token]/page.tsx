import { ShareLinkView } from "./ShareLinkView";

export const instant = false;

export default async function SharedPlaylistPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <ShareLinkView token={token} />;
}
