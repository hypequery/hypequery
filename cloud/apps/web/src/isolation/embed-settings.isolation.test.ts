import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Per-project allowed origins, against a real Postgres. */

import {
  readAllowedOriginsForEndpointSlug,
  readEmbedSettings,
  saveAllowedOrigins,
} from "@/lib/embed-settings/store";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let acme: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("embed settings (real Postgres)", () => {
  it("creates once, then saves only at the revision read", async () => {
    const project = acme.production.id;
    expect(await readEmbedSettings(project)).toMatchObject({ allowedOrigins: [], revision: 0 });

    const first = await saveAllowedOrigins(project, ["https://app.acme.com"], 0);
    expect(first).toMatchObject({ revision: 1 });
    // A second "first save" lost the race.
    expect(await saveAllowedOrigins(project, ["https://other.example"], 0)).toBe("stale");
    expect(await saveAllowedOrigins(project, ["https://other.example"], 3)).toBe("stale");

    const second = await saveAllowedOrigins(
      project,
      ["https://app.acme.com", "https://*.acme.io"],
      1,
    );
    expect(second).toMatchObject({ revision: 2 });
    expect(await readEmbedSettings(project)).toMatchObject({
      allowedOrigins: ["https://app.acme.com", "https://*.acme.io"],
      revision: 2,
    });
  });

  it("reads origins by endpoint, per project", async () => {
    await saveAllowedOrigins(acme.staging.id, ["http://localhost:3000"], 0);
    expect(await readAllowedOriginsForEndpointSlug(acme.staging.endpointSlug)).toEqual([
      "http://localhost:3000",
    ]);
    expect(await readAllowedOriginsForEndpointSlug(acme.other.endpointSlug)).toEqual([]);
    expect(await readAllowedOriginsForEndpointSlug("no-such-endpoint")).toBeNull();
  });
});
