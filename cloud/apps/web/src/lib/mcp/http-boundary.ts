import {
  JSONRPCMessageSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
  type JSONRPCMessage,
} from "@modelcontextprotocol/sdk/types.js";

export class McpHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export function rpcError(status: number, code: number, message: string, headers = {}) {
  return Response.json(
    { jsonrpc: "2.0", id: null, error: { code, message } },
    {
      status,
      headers: { "Cache-Control": "no-store", ...headers },
    },
  );
}

/**
 * A bearer token the app couldn't check just now (introspection or its database
 * failed). 503 with Retry-After and no `invalid_token` challenge: the token
 * may be fine, so the client should retry with it, not discard it and sign in.
 */
export function tokenVerificationUnavailable(retryAfterSeconds = 5) {
  return rpcError(503, -32603, "Sign-in can't be checked right now. Retry shortly.", {
    "Retry-After": String(retryAfterSeconds),
  });
}

export function validateMcpHeaders(request: Request): void {
  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new McpHttpError(415, -32600, "Content-Type must be application/json.");
  }
  const accepted = new Set(
    (request.headers.get("accept") ?? "").split(",").flatMap((part) => {
      const [type, ...parameters] = part.trim().toLowerCase().split(";");
      const quality = parameters
        .map((value) => value.trim())
        .find((value) => value.startsWith("q="));
      const weight = quality === undefined ? 1 : Number(quality.slice(2));
      return Number.isFinite(weight) && weight > 0 && weight <= 1 ? [type] : [];
    }),
  );
  // Both types must be listed explicitly, wildcards included: the SDK transport
  // applies the same spec rule downstream, so relaxing it here would only swap
  // this refusal for the SDK's own 406 in a different shape.
  if (!accepted.has("application/json") || !accepted.has("text/event-stream")) {
    throw new McpHttpError(
      406,
      -32600,
      "Accept must include both application/json and text/event-stream.",
    );
  }
  const version = request.headers.get("mcp-protocol-version");
  if (version !== null && !SUPPORTED_PROTOCOL_VERSIONS.includes(version)) {
    throw new McpHttpError(400, -32600, "Unsupported MCP-Protocol-Version.");
  }
}

/** Bounds bytes while reading, including bodies without Content-Length. */
export async function readBoundedBody(
  body: ReadableStream<Uint8Array> | null,
  maximum: number,
  signal: AbortSignal,
  status = 413,
): Promise<Uint8Array<ArrayBuffer>> {
  signal.throwIfAborted();
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maximum) {
        cancel();
        throw new McpHttpError(status, -32603, "The MCP message exceeds its byte limit.");
      }
      chunks.push(chunk.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

export function parseMcpMessage(bytes: Uint8Array) {
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new McpHttpError(400, -32700, "The request body is not valid JSON.");
  }
  const parsed = JSONRPCMessageSchema.safeParse(payload);
  if (!parsed.success) {
    throw new McpHttpError(
      400,
      -32600,
      "Expected one JSON-RPC message; batches are not supported.",
    );
  }
  return parsed.data;
}

/**
 * Whether this message is a cancellation this server cannot act on.
 *
 * A fresh stateless server holds no other request's state, so there is nothing
 * here to cancel — the work a client is cancelling is already aborted by its
 * disconnect. It is acknowledged and dropped rather than refused: a
 * notification carries no id, so an error answers nothing, and a client that
 * cancels normally should not be told the endpoint is broken.
 */
export function isUndeliverableCancellation(message: JSONRPCMessage): boolean {
  return "method" in message && message.method === "notifications/cancelled";
}
