"use client";

import { SectionHeading } from "@/components/ui/page-section";
import { useState } from "react";
import {
  RiKey2Line as KeyRound,
  RiPlayLine as Play,
  RiServerLine as Server,
} from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { executionPath } from "@/lib/api-explorer/model";
import { RequestError, UNREACHABLE } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import type { CloudGatewayRegistryEndpoint } from "@/lib/endpoints/gateway-contract";
import { MethodBadge } from "./api-explorer-shared";
import { ApiResponse, type ExecutionResponse } from "./api-response";
import { ErrorNotice } from "@/components/ui/error-notice";

/** The typed input without its whitespace. Throws what to show when it isn't JSON. */
function compactJson(input: string) {
  try {
    return JSON.stringify(JSON.parse(input));
  } catch {
    throw new Error("Input must be valid JSON.");
  }
}

function prettifyResponse(value: string, contentType: string | null) {
  if (!value) return "No response body";
  if (!contentType?.includes("json")) return value;
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

/**
 * Why Send request can't run, if it can't. Your app session runs any API you
 * may read; a customer-scoped one needs a customer, which only members who can
 * create API keys may name (they could mint a key for any customer anyway).
 */
function executionDisabledReason(
  endpoint: CloudGatewayRegistryEndpoint,
  canTestAsCustomer: boolean,
) {
  if (!endpoint.executable) {
    return "This project can't run queries yet. It needs a ClickHouse connection and a running executor.";
  }
  if (endpoint.hasTenant && !canTestAsCustomer) {
    return "This API is customer-scoped. An Admin can try it here as a customer, or use an API key bound to one.";
  }
  return null;
}

export function RequestRunner({
  endpoint,
  basePath,
  input,
  onInputChange,
  canTestAsCustomer = false,
}: {
  endpoint: CloudGatewayRegistryEndpoint;
  basePath: string;
  input: string;
  onInputChange: (input: string) => void;
  /** The member may name a customer for a customer-scoped API. */
  canTestAsCustomer?: boolean;
}) {
  const [customer, setCustomer] = useState("");
  const [response, setResponse] = useState<ExecutionResponse | null>(null);
  const sending = useAsyncAction({ fallback: "The request could not be completed." });
  const disabledReason = executionDisabledReason(endpoint, canTestAsCustomer);
  // The Customer ID field says why it's needed, so an empty one only disables Send.
  const needsCustomer = endpoint.hasTenant && !customer.trim();

  const sendRequest = () =>
    sending.run(async () => {
      setResponse(null);
      const headers: Record<string, string> = {};
      const init: RequestInit = { method: endpoint.method, headers };
      if (endpoint.hasInput) {
        headers["Content-Type"] = "application/json";
        init.body = compactJson(input);
      }
      // A customer-scoped API answers for one customer: the one named here.
      if (endpoint.hasTenant && customer.trim()) headers["x-hypequery-tenant-id"] = customer.trim();

      const started = performance.now();
      // Any answer is shown as it came, an error one too; only no answer at all is a failure here.
      const result = await fetch(
        new URL(executionPath(basePath, endpoint.path), window.location.origin),
        init,
      ).catch(() => {
        throw new RequestError(UNREACHABLE, 0);
      });
      const contentType = result.headers.get("content-type");
      const body = await result.text();
      setResponse({
        status: result.status,
        statusText: result.statusText,
        durationMs: Math.round(performance.now() - started),
        body: prettifyResponse(body, contentType),
        contentType,
      });
    });

  return (
    <aside className="bg-bg-card/35 px-3 py-3 sm:px-4 sm:py-4 xl:min-h-0 xl:overflow-y-auto">
      <div className="max-w-2xl xl:max-w-none">
        <div>
          <p className="font-mono text-base uppercase tracking-[0.12em] text-text-dim">
            Playground
          </p>
          <SectionHeading title="Try this API" />
        </div>

        <div className="mt-5 rounded-md border border-border bg-bg px-3 py-2.5">
          <div className="flex items-center gap-2">
            <MethodBadge method={endpoint.method} />
            <code className="min-w-0 flex-1 truncate font-mono text-base text-muted-foreground">
              {endpoint.path}
            </code>
          </div>
        </div>

        {endpoint.hasTenant && canTestAsCustomer ? (
          <div className="mt-5 space-y-1.5">
            <label
              htmlFor={`api-customer-${endpoint.key}`}
              className="text-base font-medium text-foreground"
            >
              Customer ID
            </label>
            <Input
              id={`api-customer-${endpoint.key}`}
              value={customer}
              onChange={(event) => setCustomer(event.target.value)}
              placeholder="customer-42"
              className="h-8 font-mono text-base"
            />
            <p className="text-base text-text-dim">
              Required. Answers as this customer: only their rows. Sent as x-hypequery-tenant-id.
            </p>
          </div>
        ) : null}

        {endpoint.hasInput ? (
          <div className="mt-5">
            <div className="mb-2 flex items-center justify-between gap-3">
              <label
                htmlFor={`api-input-${endpoint.key}`}
                className="text-base font-medium text-foreground"
              >
                Request input
              </label>
              <span className="font-mono text-base text-text-dim">JSON</span>
            </div>
            <Textarea
              id={`api-input-${endpoint.key}`}
              value={input}
              onChange={(event) => onInputChange(event.target.value)}
              spellCheck={false}
              className="min-h-40 resize-y border-border bg-bg-code px-3 py-3 font-code text-base leading-relaxed text-code-text shadow-none focus-visible:border-accent-hi focus-visible:ring-2 focus-visible:ring-accent-soft"
            />
          </div>
        ) : (
          <div className="mt-5 rounded-md border border-dashed border-border px-3 py-4 text-center text-base text-text-dim">
            No request input
          </div>
        )}

        {disabledReason ? (
          <div className="mt-4 flex gap-2.5 rounded-md bg-bg-alt px-3 py-3 text-base leading-relaxed text-muted-foreground">
            {endpoint.hasTenant ? (
              <KeyRound className="mt-0.5 size-3.5 shrink-0" />
            ) : (
              <Server className="mt-0.5 size-3.5 shrink-0" />
            )}
            <p>{disabledReason}</p>
          </div>
        ) : null}

        {sending.error ? <ErrorNotice message={sending.error} className="mt-4" /> : null}

        <Button
          size="sm"
          type="button"
          onClick={() => void sendRequest()}
          disabled={Boolean(disabledReason) || needsCustomer}
          loading={sending.running}
          loadingText="Sending…"
          className="mt-4 w-full"
        >
          <Play />
          Send request
        </Button>

        <ApiResponse response={response} />
      </div>
    </aside>
  );
}
