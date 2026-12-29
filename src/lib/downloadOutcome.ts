export interface PublicPublishResult {
  ok?: boolean;
  verified?: boolean;
  uri?: string;
  publicPath?: string;
  bytes?: number;
  sourceBytes?: number;
  mimeType?: string;
  error?: string;
}

/** Native output can differ in size after a lossless remux. Validate source size separately. */
export function publicPublishOutcome(result: PublicPublishResult | undefined, sourceBytes: number): { status: "published" | "failed"; path?: string; uri?: string; bytes?: number; sourceBytes?: number; mimeType?: string; error?: string } {
  const validUri = result?.uri?.startsWith("content://media/") || result?.uri?.startsWith("file://");
  if (sourceBytes > 0 && result?.ok && result.verified && validUri && result.publicPath &&
      (result.sourceBytes ?? result.bytes) === sourceBytes && Number.isFinite(result.bytes) && Number(result.bytes) > 0) {
    return { status: "published", path: result.publicPath, uri: result.uri, bytes: result.bytes, sourceBytes, mimeType: result.mimeType };
  }
  return result?.error ? { status: "failed", error: result.error } : { status: "failed" };
}
export function downloadByteProgress(loaded: number, total: number): number | undefined {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(loaded)) return undefined;
  return Math.max(0, Math.min(0.99, loaded / total));
}

export function resumableResponse(headers: Headers) {
  const etag = headers.get("etag");
  const encoding = headers.get("content-encoding");
  return etag && /^"[^"]*"$/.test(etag) && (!encoding || encoding === "identity") ? etag : null;
}

export function matchesResumeResponse(response: Response, expected: {
  size: number; total: number; etag: string; mimeType: string;
}) {
  return response.status === 206 &&
    response.headers.get("content-range") === `bytes ${expected.size}-${expected.total - 1}/${expected.total}` &&
    resumableResponse(response.headers) === expected.etag &&
    response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === expected.mimeType;
}
