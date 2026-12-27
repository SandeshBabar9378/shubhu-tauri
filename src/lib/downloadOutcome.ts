export interface PublicPublishResult {
  ok?: boolean;
  verified?: boolean;
  uri?: string;
  publicPath?: string;
  bytes?: number;
  sourceBytes?: number;
  mimeType?: string;
}

/** Native output can differ in size after a lossless remux. Validate source size separately. */
export function publicPublishOutcome(result: PublicPublishResult | undefined, sourceBytes: number): { status: "published" | "failed"; path?: string; uri?: string; bytes?: number; sourceBytes?: number; mimeType?: string } {
  const validUri = result?.uri?.startsWith("content://media/") || result?.uri?.startsWith("file://");
  if (sourceBytes > 0 && result?.ok && result.verified && validUri && result.publicPath &&
      (result.sourceBytes ?? result.bytes) === sourceBytes && Number.isFinite(result.bytes) && Number(result.bytes) > 0) {
    return { status: "published", path: result.publicPath, uri: result.uri, bytes: result.bytes, sourceBytes, mimeType: result.mimeType };
  }
  return { status: "failed" };
}
export function downloadByteProgress(loaded: number, total: number): number | undefined {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(loaded)) return undefined;
  return Math.max(0, Math.min(0.99, loaded / total));
}
