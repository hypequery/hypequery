import { createServer, type Server } from "node:http";
import { writeOperationalLog } from "./operational-logs.js";

export interface HttpService {
  handle(request: Request): Promise<Response>;
}

export interface ExecutorHttpServer {
  readonly server: Server;
  /** One controller per request being handled; shutdown aborts them past the grace period. */
  readonly activeRequests: Set<AbortController>;
}

/**
 * Adapts Node's HTTP server to the executor service's fetch-style handler.
 *
 * A client disconnect aborts the request's signal, which releases its
 * admission slot and cancels its ClickHouse query. Shutdown aborts every
 * request still in `activeRequests` once the drain deadline passes.
 */
export function createExecutorHttpServer(service: HttpService): ExecutorHttpServer {
  const activeRequests = new Set<AbortController>();

  const server = createServer((incoming, outgoing) => {
    const controller = new AbortController();
    activeRequests.add(controller);
    const abort = () =>
      controller.abort(new DOMException("Executor client disconnected.", "AbortError"));
    incoming.once("aborted", abort);
    incoming.once("error", abort);
    outgoing.once("close", abort);
    outgoing.once("error", abort);

    const handle = async () => {
      try {
        const origin = `http://${incoming.headers.host ?? "localhost"}`;
        const body = incoming.method === "GET" || incoming.method === "HEAD" ? undefined : incoming;
        const request = new Request(new URL(incoming.url ?? "/", origin), {
          method: incoming.method,
          headers: incoming.headers as HeadersInit,
          body: body as BodyInit | undefined,
          duplex: body ? "half" : undefined,
          signal: controller.signal,
        } as RequestInit);
        const response = await service.handle(request);
        if (!outgoing.destroyed) {
          outgoing.writeHead(response.status, Object.fromEntries(response.headers));
          outgoing.end(new Uint8Array(await response.arrayBuffer()));
        }
      } catch (error) {
        // A disconnected client has no response to receive. Do not infer that
        // from an error code: an upstream service can also reset its socket.
        if (controller.signal.aborted || outgoing.destroyed) return;
        // One allow-listed JSON line (operational-logs.ts): the error's name, never
        // its message or stack, which can carry query text or credentials.
        writeOperationalLog("error", "Executor HTTP request failed.", {
          event: "executor_http_request_failed",
          ...(error instanceof Error ? { name: error.name } : {}),
        });
        if (!outgoing.headersSent) {
          outgoing.writeHead(500, { "content-type": "application/json" });
          outgoing.end('{"error":"Internal server error."}');
        } else outgoing.destroy();
      } finally {
        incoming.off("aborted", abort);
        incoming.off("error", abort);
        outgoing.off("close", abort);
        outgoing.off("error", abort);
        activeRequests.delete(controller);
      }
    };
    void handle();
  });

  return { server, activeRequests };
}
