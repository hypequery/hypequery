import { parseProtocolIdentifier, validateProtocolSchema } from "@hypequery/protocol";
import { format } from "prettier";
import { describe, expect, it } from "vitest";

import {
  backendQuerySnippet,
  browserQuerySnippet,
  expressTokenRouteSnippet,
  nextTokenRouteSnippet,
} from "@/lib/customer-access/token-snippets";
import { createReactSample, createTypeScriptSample } from "@/lib/api-explorer/model";
import { reactSetupSteps, type ConnectAccessMode } from "@/lib/connect/react-setup";
import { TYPESCRIPT_CLOUD_PUBLICATION } from "@/lib/deployments/cloud-publication-source";
import type { CloudGatewayRegistryEndpoint } from "@/lib/endpoints/gateway-contract";
import { constString, jsLiteral } from "./js-literal";

/** The repo's Prettier settings (.prettierrc). */
const prettier = (code: string) =>
  format(code, { parser: "typescript", printWidth: 100, trailingComma: "all" });

// Long, realistic values, so lines that only overflow in real projects are covered.
const ORIGIN = "https://acme-logistics-production.hypequery.app";
const PATH = "/api/analytics/datasets/daily_active_users_by_region/query";
const BODY = {
  measures: ["active_users", "sessions", "average_session_length"],
  dimensions: ["region", "signup_month"],
  filters: [{ field: "plan", operator: "in", value: ["pro", "enterprise"] }],
};

const name = parseProtocolIdentifier("dailyActiveUsersByRegion");
const endpoint = {
  key: `dataset:${name}`,
  name,
  path: PATH,
  method: "POST",
  tags: ["other"],
  hasInput: true,
  hasTenant: true,
  inputSchema: validateProtocolSchema({
    kind: "object",
    properties: {
      limit: { kind: "integer", minimum: 1, default: 25 },
      status: { kind: "enum", values: ["paid", "refunded"] },
    },
    required: ["status"],
    unknownProperties: "reject",
  }),
  outputSchema: validateProtocolSchema({
    kind: "array",
    items: {
      kind: "object",
      properties: { region: { kind: "string" }, active_users: { kind: "integer" } },
      required: ["region"],
      unknownProperties: "reject",
    },
  }),
} as unknown as CloudGatewayRegistryEndpoint;

const snippets: [string, string][] = [
  [
    "API explorer TypeScript",
    createTypeScriptSample(endpoint, "/api/gateway/acme/production/execute"),
  ],
  ["API explorer React", createReactSample(endpoint)],
  ["Next.js token route", nextTokenRouteSnippet({ customerOrigin: ORIGIN, permissionSet: "all" })],
  [
    "Express token route",
    expressTokenRouteSnippet({ customerOrigin: ORIGIN, permissionSet: "all" }),
  ],
  ["Server query", backendQuerySnippet({ customerOrigin: ORIGIN, path: PATH, body: BODY })],
  [
    "Browser query",
    browserQuerySnippet({
      customerOrigin: ORIGIN,
      path: PATH,
      body: BODY,
      getToken: "const token = await getToken();",
    }),
  ],
  ["App publication", TYPESCRIPT_CLOUD_PUBLICATION],
  ...([null, "jwt", "minted", "backend", "internal"] as ConnectAccessMode[]).flatMap((mode) =>
    reactSetupSteps(
      {
        mode,
        customerOrigin: ORIGIN,
        dataset: "daily_active_users_by_region",
        measure: "sessions",
      },
      PATH,
    )
      .filter((step) => step.language === "typescript")
      .map((step): [string, string] => [`Connect ${mode ?? "unset"}: ${step.label}`, step.code]),
  ),
];

describe("generated TypeScript snippets", () => {
  it.each(snippets)("%s is formatted as Prettier formats it", async (_, code) => {
    expect(code).toBe((await prettier(code)).trimEnd());
  });
});

describe("jsLiteral", () => {
  it("prints a short value on one line and a long one an entry per line", async () => {
    expect(jsLiteral({ measures: ["revenue"] }, { column: 0, indent: 0 })).toBe(
      '{ measures: ["revenue"] }',
    );
    const long = `const body = ${jsLiteral(BODY, { column: 13, indent: 0, tail: 1 })};`;
    expect(long).toBe((await prettier(long)).trimEnd());
    expect(jsLiteral({ "x-key": 1 }, { column: 0, indent: 0 })).toBe('{ "x-key": 1 }');
  });
  it("breaks a long string constant after the equals sign", async () => {
    const line = constString("url", `${ORIGIN}${PATH}?with=a-very-long-query-string`);
    expect(line).toBe((await prettier(line)).trimEnd());
  });
});
