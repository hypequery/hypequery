import { describe, expect, it } from "vitest";
import { HYPEQUERY_CLI_UNATTENDED_COMMAND } from "@/lib/code/cli";
import { reactSetupSteps, type ConnectAccessMode } from "./react-setup";

const input = (mode: ConnectAccessMode) => ({
  mode,
  customerOrigin: "https://acme.hypequery.app",
  cloudOrigin: "http://localhost:3000",
  dataset: "orders",
  measure: "revenue",
});
const PATH = "/api/analytics/datasets/orders/query";

describe("React setup snippets", () => {
  it.each(["jwt", "minted", null] as const)(
    "generate the client and never use a proxy, config or server key in browser code (%s)",
    (mode) => {
      const steps = reactSetupSteps(input(mode), PATH);
      const all = steps.map((step) => step.code).join("\n");
      expect(all).toContain(`${HYPEQUERY_CLI_UNATTENDED_COMMAND} generate:client --cloud`);
      expect(all).toContain(
        `${HYPEQUERY_CLI_UNATTENDED_COMMAND} login --cloud-url http://localhost:3000`,
      );
      // The bare `hypequery` npm package is a stub with no binary.
      expect(all).not.toMatch(/npx hypequery /);
      expect(all).toContain('useDataset("orders", { measures: ["revenue"] })');
      expect(all).toContain("<HypequeryProvider key={userId}");
      expect(all).not.toMatch(/config:|ApiDefinition|\/api\/hypequery"|hqgw_/);
      const browser = steps.filter((step) => !step.label.includes("server"));
      expect(browser.map((step) => step.code).join("\n")).not.toContain("HYPEQUERY_API_KEY");
    },
  );

  it("adds a server token route for minted tokens, calling the customer origin", () => {
    const steps = reactSetupSteps(input("minted"), PATH);
    const route = steps.find((step) => step.label.includes("token route"));
    expect(route?.code).toContain("https://acme.hypequery.app/embed/tokens");
    expect(route?.code).toContain("process.env.HYPEQUERY_API_KEY");
  });

  it("gives backend-only apps a server call that names the customer", () => {
    const [step] = reactSetupSteps(input("backend"), PATH);
    expect(step?.code).toContain(`https://acme.hypequery.app${PATH}`);
    expect(step?.code).toContain("x-hypequery-tenant-id");
    expect(reactSetupSteps(input("internal"), PATH)[0]?.code).not.toContain(
      "x-hypequery-tenant-id",
    );
  });
});
