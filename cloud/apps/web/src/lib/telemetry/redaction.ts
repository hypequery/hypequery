import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace";

/** Peer attributes that would name internal hosts, such as the executor pool. */
const PEER_KEYS = ["net.peer.name", "net.peer.port", "server.address", "server.port"];

/** Attributes holding a URL or request target: only the path is kept. */
const URL_KEYS = ["http.url", "url.full", "http.target"];

/**
 * Path of a URL or request target, without origin, query or fragment. Query
 * strings carry single-use secrets (magic-link `token`, OAuth `code`).
 */
export function redactUrl(value: string): string {
  const match = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)/i.exec(value);
  return match ? match[1] || "/" : value.split(/[?#]/, 1)[0]!;
}

/** A span name with every URL in it reduced to its path. */
export function redactSpanName(name: string): string {
  return name
    .split(" ")
    .map((part) =>
      /^[a-z][a-z0-9+.-]*:\/\//i.test(part) || part.includes("?") ? redactUrl(part) : part,
    )
    .join(" ");
}

/**
 * Strips hosts and query strings from the spans Next.js emits on its own
 * (`BaseServer.handleRequest` records `http.target`, `AppRender.fetch` the full
 * fetch URL and peer host), so the collector sees neither the internal
 * executor host nor secrets in query strings. Runs before the batch exporter
 * reads the span; the SDK's spans are plain objects until they are exported.
 */
export class RedactingSpanProcessor implements SpanProcessor {
  onStart() {}

  onEnd(span: ReadableSpan) {
    const attributes = span.attributes as Record<string, unknown>;
    for (const key of PEER_KEYS) delete attributes[key];
    for (const key of URL_KEYS) {
      const value = attributes[key];
      if (typeof value === "string") attributes[key] = redactUrl(value);
    }
    delete attributes["url.query"];
    const name = redactSpanName(span.name);
    if (name !== span.name) (span as { name: string }).name = name;
  }

  async forceFlush() {}

  async shutdown() {}
}
