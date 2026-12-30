import type { CustomerAccessMode } from "@/lib/customer-access/access-mode";
import { constString, jsLiteral } from "@/lib/code/js-literal";
import { HYPEQUERY_CLI_UNATTENDED_COMMAND } from "@/lib/code/cli";
import { PLACEHOLDER_APP_ORIGIN } from "@/lib/endpoints/placeholder-origin";

/** How the member's app identifies signed-in users, from Customer access; null until chosen. */
export type ConnectAccessMode = CustomerAccessMode | null;

export type ReactSetupStep = {
  readonly label: string;
  readonly code: string;
  readonly language: "shell" | "typescript";
};

export interface ReactSetupInput {
  readonly mode: ConnectAccessMode;
  /** `https://<endpoint-slug>.hypequery.app`, where datasets are served. */
  readonly customerOrigin: string;
  /** A published dataset to show, from the live registry. */
  readonly dataset: string;
  readonly measure: string | null;
  /** The app origin the CLI signs in to; the app's own when omitted. */
  readonly cloudOrigin?: string;
}

/** Where the generated client is written; the prompt and CI check name the same file. */
export const GENERATED_CLIENT_PATH = "src/hypequery-client.ts";

/**
 * Step 1 with the pinned CLI: `npx hypequery` alone has no command to run.
 * Copied as one block, so npm mustn't stop to ask.
 */
export function generateClientCommands(cloudOrigin: string = PLACEHOLDER_APP_ORIGIN) {
  return `npm install @hypequery/react @tanstack/react-query
${HYPEQUERY_CLI_UNATTENDED_COMMAND} login --cloud-url ${cloudOrigin}
${HYPEQUERY_CLI_UNATTENDED_COMMAND} generate:client --cloud --output ${GENERATED_CLIENT_PATH}`;
}

/** The per-user provider: hooks read the client it supplies, so switching users never reuses cached rows. */
function provider(tokenLine: string, extra = "") {
  return `// src/analytics.tsx
"use client";
import { useMemo, type ReactNode } from "react";
import { createAnalyticsHooks, createHypequeryClient, HypequeryProvider } from "@hypequery/react";
import { clientBaseUrl, clientManifest, type ClientApi } from "./hypequery-client";
${extra}
export const { useDataset } = createAnalyticsHooks<ClientApi>();

export function AnalyticsProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const client = useMemo(
    () =>
      createHypequeryClient<ClientApi>({
        baseUrl: clientBaseUrl,
        manifest: clientManifest,
        ${tokenLine}
      }),
    [userId],
  );
  return (
    <HypequeryProvider key={userId} client={client}>
      {children}
    </HypequeryProvider>
  );
}`;
}

function query(input: ReactSetupInput) {
  const call = `  const { data, error, isLoading } = useDataset(${JSON.stringify(input.dataset)}, `;
  const selection = jsLiteral(input.measure ? { measures: [input.measure] } : {}, {
    column: call.length,
    indent: 2,
    tail: 2,
  });
  return `import { useDataset } from "./analytics";

export function Report() {
${call}${selection});
  if (isLoading) return <p>Loading…</p>;
  if (error) return <p>{error.message}</p>;
  return <pre>{JSON.stringify(data?.data, null, 2)}</pre>;
}`;
}

function tokenRoute(customerOrigin: string) {
  return `// app/api/hypequery-token/route.ts (Next.js). Runs on your server only.
export async function POST() {
  const user = await getSignedInUser(); // your auth
  if (!user) return new Response(null, { status: 401 });
  const response = await fetch("${customerOrigin}/embed/tokens", {
    method: "POST",
    headers: {
      authorization: \`Bearer \${process.env.HYPEQUERY_API_KEY}\`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      subject: user.id,
      tenantId: user.customerId,
      permissionSet: "all-datasets",
    }),
  });
  return Response.json(await response.json(), { status: response.status });
}`;
}

function backendCall(input: ReactSetupInput, path: string, perCustomer: boolean) {
  const selection = input.measure ? `{ measures: ["${input.measure}"] }` : "{}";
  return `// On your server: the key never reaches the browser.
${constString("url", `${input.customerOrigin}${path}`)}
const response = await fetch(url, {
  method: "POST",
  headers: {
    authorization: \`Bearer \${process.env.HYPEQUERY_API_KEY}\`,${
      perCustomer
        ? `
    "x-hypequery-tenant-id": customerId, // the signed-in user's customer`
        : ""
    }
    "content-type": "application/json",
  },
  body: JSON.stringify(${selection}),
});`;
}

/**
 * React setup in three steps: generate the typed client from the live
 * release, give each signed-in user a client with their own token, query.
 * Shaped by the Customer access mode; there is no proxy and no hand-written
 * route config. Backend-only apps get a server call instead of hooks.
 */
export function reactSetupSteps(input: ReactSetupInput, datasetPath: string): ReactSetupStep[] {
  const generate: ReactSetupStep = {
    label: "1. Generate the typed client from the live release",
    code: generateClientCommands(input.cloudOrigin),
    language: "shell",
  };
  const ts = (label: string, code: string): ReactSetupStep => ({
    label,
    code,
    language: "typescript",
  });
  switch (input.mode) {
    case "jwt":
      return [
        generate,
        ts(
          "2. Give each signed-in user a client with their token",
          provider(
            "// Your identity provider's token for the signed-in user; hypequery verifies it.\n        token: () => getUserToken(),",
          ),
        ),
        ts("3. Query", query(input)),
      ];
    case "minted":
      return [
        generate,
        ts("2a. Add a token route on your server", tokenRoute(input.customerOrigin)),
        ts(
          "2b. Give each signed-in user a client with a minted token",
          provider(
            "token: () => fetchToken(),",
            `
async function fetchToken() {
  const response = await fetch("/api/hypequery-token", { method: "POST" });
  return ((await response.json()) as { token: string }).token;
}
`,
          ),
        ),
        ts("3. Query", query(input)),
      ];
    case "backend":
    case "internal":
      return [
        ts(
          "Call datasets from your server",
          backendCall(input, datasetPath, input.mode === "backend"),
        ),
      ];
    default:
      return [
        generate,
        ts(
          "2. Give each signed-in user a client with their token",
          provider(
            "// A token for the signed-in user: your own JWT, or one your backend mints.\n        token: () => getUserToken(),",
          ),
        ),
        ts("3. Query", query(input)),
      ];
  }
}
