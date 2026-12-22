import { isIP } from "node:net";

/**
 * What to try after a failed connection test. The app's own advice: it reads this
 * deployment's egress addresses, so it stays out of the published onboarding engine.
 */
export type ConnectionFix = { title: string; detail: string; copy?: string };

/** Only deployment-configured addresses are offered; never infer an outbound IP from a request. */
export function configuredEgressAddresses(value = process.env.CLICKHOUSE_EGRESS_IPS ?? "") {
  return [
    ...new Set(
      value
        .split(",")
        .map((part) => part.trim())
        .filter((part) => isIP(part)),
    ),
  ];
}

export function connectionFixes(host: string): ConnectionFix[] {
  const fixes: ConnectionFix[] = [];
  try {
    const url = new URL(host);
    if (url.hostname.endsWith(".clickhouse.cloud") && url.port !== "8443") {
      url.protocol = "https:";
      url.port = "8443";
      url.username = "";
      url.password = "";
      url.search = "";
      url.hash = "";
      fixes.push({
        title: "Use the HTTPS endpoint",
        detail:
          "ClickHouse Cloud's HTTPS interface uses port :8443. Confirm the endpoint in your service's Connect panel.",
        copy: url.toString(),
      });
    }
  } catch {
    /* The form reports invalid URLs separately. */
  }
  const addresses = configuredEgressAddresses();
  fixes.push({
    title: "Check the network allowlist",
    detail: addresses.length
      ? "Allow these configured hypequery egress addresses in your ClickHouse network rules."
      : "hypequery egress addresses are not configured for this deployment. Ask the deployment administrator for the actual outbound addresses before editing the allowlist.",
    ...(addresses.length ? { copy: addresses.join("\n") } : {}),
  });
  fixes.push({
    title: "Check credentials",
    detail:
      "Use the service's database username and password. Ask a ClickHouse administrator to apply missing grants, then test again.",
  });
  return fixes;
}
