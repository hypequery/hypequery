export interface RequestLogCursor {
  readonly startedAt: Date;
  readonly requestId: string;
}

export function encodeRequestLogCursor(cursor: RequestLogCursor): string {
  return Buffer.from(JSON.stringify([cursor.startedAt.toISOString(), cursor.requestId])).toString(
    "base64url",
  );
}

export function decodeRequestLogCursor(value: string | undefined): RequestLogCursor | null {
  if (!value) return null;
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(decoded) || decoded.length !== 2) return null;
    const [timestamp, requestId] = decoded;
    if (typeof timestamp !== "string" || typeof requestId !== "string" || !requestId) return null;
    const startedAt = new Date(timestamp);
    if (Number.isNaN(startedAt.getTime())) return null;
    return { startedAt, requestId };
  } catch {
    return null;
  }
}
