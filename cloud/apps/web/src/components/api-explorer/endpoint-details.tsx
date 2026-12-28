"use client";

import { CodeView } from "@/components/ui/copyable-code-block";
import type { CodeLanguage } from "@/components/ui/code-tokens";
import { useMemo, useState } from "react";
import {
  RiCodeSSlashLine as Code2,
  RiBracesLine as FileJson2,
  RiTerminalBoxLine as Terminal,
} from "@remixicon/react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyButton } from "@/components/ui/copy-button";
import {
  createCurlSample,
  createReactSample,
  createTypeScriptSample,
} from "@/lib/api-explorer/model";
import type { CloudGatewayRegistryEndpoint } from "@/lib/endpoints/gateway-contract";
import { ApiSectionHeading, endpointDescription, MethodBadge } from "./api-explorer-shared";
import { DatasetQueryOptions, SchemaPanel } from "./endpoint-schema";
import { HYPEQUERY_CLI_COMMAND } from "@/lib/code/cli";

type CodeTab = "typescript" | "react" | "curl";

function endpointTitle(name: string) {
  const title = name.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return title ? title[0]!.toUpperCase() + title.slice(1) : name;
}

const CODE_TABS: readonly {
  id: CodeTab;
  label: string;
  icon: typeof Code2;
  language: CodeLanguage;
}[] = [
  { id: "typescript", label: "TypeScript", icon: Code2, language: "typescript" },
  { id: "react", label: "React SDK", icon: FileJson2, language: "typescript" },
  { id: "curl", label: "cURL", icon: Terminal, language: "shell" },
];

function CodeSamples({
  endpoint,
  basePath,
  customerOrigin,
}: {
  endpoint: CloudGatewayRegistryEndpoint;
  basePath: string;
  customerOrigin?: string;
}) {
  const [tab, setTab] = useState<CodeTab>("typescript");
  const samples = useMemo(
    () => ({
      typescript: createTypeScriptSample(endpoint, basePath, customerOrigin),
      react: createReactSample(endpoint),
      curl: createCurlSample(endpoint, basePath, customerOrigin),
    }),
    [basePath, customerOrigin, endpoint],
  );

  return (
    <section className="border-t border-border pt-5" aria-labelledby="code-samples-heading">
      <ApiSectionHeading
        id="code-samples-heading"
        title="Use this API"
        trailing={<CopyButton value={samples[tab]} label="Copy" />}
      />

      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value as CodeTab)}
        className="mt-3 overflow-hidden rounded-md border border-border bg-bg-code"
      >
        <TabsList className="border-b border-code-text/8 px-1.5 pt-1.5">
          {CODE_TABS.map(({ id, label, icon: Icon }) => (
            <TabsTrigger
              key={id}
              value={id}
              className="m-0 flex h-8 items-center gap-1.5 rounded-t border-0 px-2.5 py-0 font-mono text-base text-code-text/45 hover:text-code-text/75 data-[state=active]:bg-code-text/8 data-[state=active]:text-code-text"
            >
              <Icon className="size-3" />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        {CODE_TABS.map(({ id, language }) => (
          <TabsContent key={id} value={id} className="m-0 ring-0">
            <CodeView code={samples[id]} language={language} className="max-h-[28rem] py-4" />
          </TabsContent>
        ))}
      </Tabs>
      {tab === "react" ? (
        <p className="mt-2 text-base leading-relaxed text-text-dim">
          Install <code>@hypequery/react</code> and <code>@tanstack/react-query</code>, then run{" "}
          <code>{HYPEQUERY_CLI_COMMAND} generate:client --cloud</code>. The browser calls hypequery
          directly with each signed-in user&apos;s token; API keys stay on your server.
        </p>
      ) : null}
    </section>
  );
}

export function EndpointDetails({
  endpoint,
  basePath,
  customerOrigin,
  responseType,
  selectedDimensions,
  selectedMeasures,
  onToggleOption,
}: {
  endpoint: CloudGatewayRegistryEndpoint;
  basePath: string;
  /** The project's own address (`https://{slug}.hypequery.app`), which the samples call. */
  customerOrigin?: string;
  responseType: string;
  selectedDimensions: readonly string[];
  selectedMeasures: readonly string[];
  onToggleOption: (kind: "dimensions" | "measures", name: string) => void;
}) {
  const requiredRoles = endpoint.requiredRoles ?? [];
  const requiredScopes = endpoint.requiredScopes ?? [];

  return (
    <article className="min-w-0 border-b border-border px-3 py-3 sm:px-4 sm:py-4 xl:min-h-0 xl:overflow-y-auto xl:border-b-0 xl:border-r">
      <div className="max-w-3xl">
        <div className="flex flex-wrap items-center gap-2">
          <MethodBadge method={endpoint.method} />
          <code className="min-w-0 break-all font-mono text-base text-muted-foreground">
            {endpoint.path}
          </code>
          <CopyButton value={endpoint.path} />
        </div>

        <h2 className="mt-5 text-2xl font-semibold tracking-[-0.025em] text-foreground">
          {endpointTitle(endpoint.name)}
        </h2>
        <p className="mt-3 max-w-2xl text-base leading-[1.75] text-muted-foreground">
          {endpointDescription(endpoint)}
        </p>

        {endpoint.requiresAuth && (requiredRoles.length > 0 || requiredScopes.length > 0) ? (
          <dl className="mt-5 grid gap-3 rounded-md border border-border bg-bg-alt/45 px-3.5 py-3 sm:grid-cols-2">
            {requiredRoles.length > 0 ? (
              <div>
                <dt className="font-mono text-base uppercase tracking-[0.1em] text-text-dim">
                  Roles
                </dt>
                <dd className="mt-1 font-mono text-base text-foreground">
                  {requiredRoles.join(", ")}
                </dd>
              </div>
            ) : null}
            {requiredScopes.length > 0 ? (
              <div>
                <dt className="font-mono text-base uppercase tracking-[0.1em] text-text-dim">
                  Scopes
                </dt>
                <dd className="mt-1 font-mono text-base text-foreground">
                  {requiredScopes.join(", ")}
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}

        <div className="mt-8 space-y-7">
          <DatasetQueryOptions
            endpoint={endpoint}
            selectedDimensions={selectedDimensions}
            selectedMeasures={selectedMeasures}
            onToggleOption={onToggleOption}
          />
          <SchemaPanel title="Inputs" schema={endpoint.inputSchema} />
          <SchemaPanel
            title="Response"
            schema={endpoint.outputSchema}
            typeOverride={responseType}
          />
          <CodeSamples endpoint={endpoint} basePath={basePath} customerOrigin={customerOrigin} />
        </div>
      </div>
    </article>
  );
}
