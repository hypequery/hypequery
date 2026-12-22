import {
  TracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import { RedactingSpanProcessor, redactSpanName, redactUrl } from "./redaction";

describe("redactUrl", () => {
  it("keeps only the path of a full URL", () => {
    expect(redactUrl("https://executor.internal:8443/v1/semantic-invocations?x=1")).toBe(
      "/v1/semantic-invocations",
    );
    expect(redactUrl("https://executor.internal")).toBe("/");
  });

  it("drops the query of a request target", () => {
    expect(redactUrl("/api/auth/magic-link/verify?token=secret")).toBe(
      "/api/auth/magic-link/verify",
    );
    expect(redactUrl("/datasets")).toBe("/datasets");
  });
});

describe("redactSpanName", () => {
  it("reduces URLs in a span name to their path", () => {
    expect(redactSpanName("fetch POST https://executor.internal/v1/run?a=b")).toBe(
      "fetch POST /v1/run",
    );
    expect(redactSpanName("GET /api/gateway/x")).toBe("GET /api/gateway/x");
  });
});

describe("RedactingSpanProcessor", () => {
  it("strips hosts and query strings before a span is exported", () => {
    const exporter = new InMemorySpanExporter();
    const provider = new TracerProvider({
      spanProcessors: [new RedactingSpanProcessor(), new SimpleSpanProcessor({ exporter })],
    });
    const tracer = provider.getTracer("test");
    tracer
      .startSpan("fetch POST https://executor.internal/v1/semantic-invocations", {
        attributes: {
          "http.url": "https://executor.internal/v1/semantic-invocations",
          "http.method": "POST",
          "net.peer.name": "executor.internal",
          "net.peer.port": "8443",
        },
      })
      .end();
    tracer
      .startSpan("GET", {
        attributes: { "http.target": "/api/auth/callback/google?code=abc&state=def" },
      })
      .end();

    const [fetchSpan, requestSpan] = exporter.getFinishedSpans();
    expect(fetchSpan!.name).toBe("fetch POST /v1/semantic-invocations");
    expect(fetchSpan!.attributes).toEqual({
      "http.url": "/v1/semantic-invocations",
      "http.method": "POST",
    });
    expect(requestSpan!.attributes).toEqual({ "http.target": "/api/auth/callback/google" });
  });
});
