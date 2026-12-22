import { dataset, dimension, measure, publishToCloud } from "@hypequery/datasets";
import { describe, expect, it } from "vitest";
import { cloudClientContract } from "./live-client-contract";
import { liveSchemaHashFor, liveSchemaHashes } from "./live-schema-hashes";

const release = (measures: Record<string, ReturnType<typeof measure.sum>>) =>
  publishToCloud({
    access: { roles: [], scopes: [] },
    datasets: {
      orders: dataset("orders", {
        source: "orders",
        dimensions: { amount: dimension.number() },
        measures,
      }),
    },
  });

describe("live schema hashes", () => {
  it("are the served contract's hashes, recomputed for a new release", () => {
    const first = release({ revenue: measure.sum("amount") });
    const second = release({ revenue: measure.sum("amount"), total: measure.sum("amount") });
    const expected = cloudClientContract(first).contract.endpoints[0]!.schemaHash;
    expect(liveSchemaHashes("release-1", first)?.get("orders")).toBe(expected);
    const changed = liveSchemaHashes("release-2", second)?.get("orders");
    expect(changed).toBeDefined();
    expect(changed).not.toBe(expected);
    // Cached per release identity.
    expect(liveSchemaHashes("release-1", second)?.get("orders")).toBe(expected);
  });

  it("is null for a release the client format can't express", () => {
    const clash = publishToCloud({
      access: { roles: [], scopes: [] },
      datasets: {
        events: dataset("events", {
          source: "events",
          timeKey: "created_at",
          dimensions: {
            createdAt: dimension.timestamp({ column: "created_at" }),
            period: dimension.string(),
          },
        }),
      },
    });
    expect(liveSchemaHashes("release-clash", clash)).toBeNull();
    // A release the app can't export isn't a changed client: nothing to check against.
    expect(liveSchemaHashFor("release-clash", clash, "events")).toBeUndefined();
  });

  it("checks a client against its dataset's hash, or none when the endpoint is gone", () => {
    const first = release({ revenue: measure.sum("amount") });
    expect(liveSchemaHashFor("release-for", first, "orders")).toBe(
      cloudClientContract(first).contract.endpoints[0]!.schemaHash,
    );
    expect(liveSchemaHashFor("release-for", first, "removed")).toBeNull();
  });
});
