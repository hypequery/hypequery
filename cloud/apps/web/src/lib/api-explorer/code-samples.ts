import type { CloudGatewayRegistryEndpoint } from "@/lib/endpoints/gateway-contract";
import { isReservedCustomerPath } from "@/lib/endpoints/customer-paths";
import { executionPath } from "./request-input";
import { createEndpointInputExample } from "./schema-example";
import { schemaToTypeScript } from "./schema-types";
import { jsLiteral } from "@/lib/code/js-literal";

function typeName(value: string) {
  const result = value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
    .join("");
  return /^[A-Za-z_$]/.test(result) ? result : `Endpoint${result}`;
}

function exampleJson(endpoint: CloudGatewayRegistryEndpoint) {
  const example = createEndpointInputExample(endpoint);
  return example === undefined ? undefined : JSON.stringify(example, null, 2);
}

/**
 * Where a sample sends its request: the project's own address
 * (`https://{slug}.hypequery.app`) plus the dataset's path, as the CLI prints
 * after deploy (hosted-endpoints.ts). Without that address, or for a path the
 * customer origin reserves (e.g. `/mcp`), the gateway path under the app URL.
 */
function sampleTarget(basePath: string, endpointPath: string, customerOrigin?: string) {
  return customerOrigin && !isReservedCustomerPath(endpointPath)
    ? { url: `${customerOrigin.replace(/\/$/, "")}${endpointPath}` }
    : { path: executionPath(basePath, endpointPath) };
}

/** The sample's URL line, as Prettier prints it: one line, or one argument per line. */
function urlLine(target: ReturnType<typeof sampleTarget>) {
  if ("url" in target) return `const url = ${JSON.stringify(target.url)};`;
  const line = `const url = new URL(${JSON.stringify(target.path)}, process.env.HYPEQUERY_CLOUD_URL);`;
  return line.length <= 100
    ? line
    : `const url = new URL(\n  ${JSON.stringify(target.path)},\n  process.env.HYPEQUERY_CLOUD_URL,\n);`;
}

export function createTypeScriptSample(
  endpoint: CloudGatewayRegistryEndpoint,
  basePath: string,
  customerOrigin?: string,
) {
  const name = typeName(endpoint.name);
  const target = sampleTarget(basePath, endpoint.path, customerOrigin);
  const hasTypedResponse = endpoint.outputSchema.kind !== "any";
  const outputType = hasTypedResponse
    ? `type ${name}Response = ${schemaToTypeScript(endpoint.outputSchema)};`
    : "";
  const headers = [
    "    Authorization: `Bearer ${process.env.HYPEQUERY_API_KEY}`,",
    ...(endpoint.hasTenant ? ['    "x-hypequery-tenant-id": "tenant_123",'] : []),
    ...(endpoint.hasInput ? ['    "Content-Type": "application/json",'] : []),
  ];
  const example = createEndpointInputExample(endpoint);
  const body =
    example !== undefined
      ? [`  body: JSON.stringify(${jsLiteral(example, { column: 23, indent: 2, tail: 2 })}),`]
      : [];
  return [
    outputType,
    "",
    urlLine(target),
    "",
    "const response = await fetch(url, {",
    `  method: ${JSON.stringify(endpoint.method)},`,
    "  headers: {",
    ...headers,
    "  },",
    ...body,
    "});",
    "",
    "if (!response.ok) {",
    "  throw new Error(`hypequery request failed: ${response.status}`);",
    "}",
    hasTypedResponse
      ? `const data = (await response.json()) as ${name}Response;`
      : "const data = await response.json();",
  ]
    .filter((line, index, lines) => line !== "" || lines[index - 1] !== "")
    .join("\n");
}

const shellQuote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;
export function createCurlSample(
  endpoint: CloudGatewayRegistryEndpoint,
  basePath: string,
  customerOrigin?: string,
) {
  const target = sampleTarget(basePath, endpoint.path, customerOrigin);
  const url = "url" in target ? target.url : `\${HYPEQUERY_CLOUD_URL}${target.path}`;
  const lines = [
    `curl --request ${endpoint.method} \\\n  "${url}" \\\n  --header "Authorization: Bearer \${HYPEQUERY_API_KEY}"`,
  ];
  if (endpoint.hasTenant) lines.push('--header "x-hypequery-tenant-id: tenant_123"');
  const json = exampleJson(endpoint);
  if (json !== undefined) {
    lines.push('--header "Content-Type: application/json"');
    lines.push(`--data ${shellQuote(json)}`);
  }
  return lines.join(" \\\n  ");
}

/** The hook's first line, with its parameter on its own line when it doesn't fit. */
function hookSignature(name: string, key: string) {
  const line = `export function use${name}(input: QueryInput<ClientApi, ${key}>) {`;
  return line.length <= 100
    ? line
    : `export function use${name}(\n  input: QueryInput<ClientApi, ${key}>,\n) {`;
}

/**
 * React on the generated client: types and routes come from
 * `generate:client --cloud`, and each signed-in user gets a client with their
 * own token. No proxy route and no hand-written types or method/path config.
 */
export function createReactSample(endpoint: CloudGatewayRegistryEndpoint) {
  const name = typeName(endpoint.name);
  const key = JSON.stringify(endpoint.key);
  return [
    "// First: npx hypequery generate:client --cloud --output src/hypequery-client.ts",
    '"use client";',
    "",
    'import { useMemo, type ReactNode } from "react";',
    "import {",
    "  createHooks,",
    "  createHypequeryClient,",
    "  HypequeryProvider,",
    "  type QueryInput,",
    '} from "@hypequery/react";',
    'import { clientBaseUrl, clientManifest, type ClientApi } from "./hypequery-client";',
    "",
    "const { useQuery } = createHooks<ClientApi>();",
    "",
    "/** One client per signed-in user, so switching users never reuses cached rows. */",
    "export function AnalyticsProvider({ userId, children }: { userId: string; children: ReactNode }) {",
    "  const client = useMemo(",
    "    () =>",
    "      createHypequeryClient<ClientApi>({",
    "        baseUrl: clientBaseUrl,",
    "        manifest: clientManifest,",
    "        // The signed-in user's token: your identity provider's JWT, or one your server mints.",
    "        token: () => getUserToken(),",
    "      }),",
    "    [userId],",
    "  );",
    "  return (",
    "    <HypequeryProvider key={userId} client={client}>",
    "      {children}",
    "    </HypequeryProvider>",
    "  );",
    "}",
    "",
    endpoint.hasInput ? hookSignature(name, key) : `export function use${name}() {`,
    `  return useQuery(${key}${endpoint.hasInput ? ", input" : ""});`,
    "}",
  ].join("\n");
}
