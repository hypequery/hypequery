import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET } from "@/app/api/customer-gateway/[[...path]]/route";
import { createSigningKey, revokeSigningKey } from "@/lib/signing-keys/store";
import {
  purgeIsolationRows,
  seedOrganisation,
  type SeededOrganisation,
  type SeededProject,
} from "./fixtures";

/**
 * A project's public JWKS (decision 0019 §15) on its customer origin,
 * against a real Postgres. It lists that project's active signing keys and
 * nothing else: not its revoked keys, not a sibling project's, not another
 * organisation's.
 */

type Created = Exclude<Awaited<ReturnType<typeof createSigningKey>>, "limit">;

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let active: Created;
let rotated: Created;
let revoked: Created;
let sibling: Created;
let foreign: Created;

async function key(project: SeededProject, owner: string, label: string) {
  const created = await createSigningKey({
    projectId: project.id,
    label,
    roles: [],
    scopes: [],
    actorUserId: owner,
  });
  if (created === "limit") throw new Error("Unexpected key limit.");
  return created;
}

async function jwks(project: SeededProject) {
  const response = await GET(
    new Request("https://app.hypequery.com/api/customer-gateway/.well-known/jwks.json", {
      headers: { host: `${project.endpointSlug}.hypequery.app` },
    }),
    { params: Promise.resolve({ path: [".well-known", "jwks.json"] }) },
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { keys: { kid: string; x: string }[] }).keys;
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("jwks");
  globex = await seedOrganisation("jwks-globex");
  active = await key(acme.production, acme.ownerId, "active");
  rotated = await key(acme.production, acme.ownerId, "rotated in");
  revoked = await key(acme.production, acme.ownerId, "revoked");
  expect(await revokeSigningKey(acme.production.id, revoked.key.id, acme.ownerId)).toBe(true);
  sibling = await key(acme.other, acme.ownerId, "sibling");
  foreign = await key(globex.production, globex.ownerId, "foreign");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("signing-key JWKS on the customer origin (real Postgres)", () => {
  it("lists only this project's active keys, with their public halves", async () => {
    const keys = await jwks(acme.production);
    expect(keys.map((listed) => listed.kid)).toEqual([active.key.kid, rotated.key.kid]);
    expect(keys[0]).toMatchObject({ x: active.key.publicKey, kty: "OKP", crv: "Ed25519" });
    const document = JSON.stringify(keys);
    for (const other of [revoked, sibling, foreign]) expect(document).not.toContain(other.key.kid);
    expect(document).not.toContain(active.privateJwk.d);
  });

  it("gives each project its own document", async () => {
    expect((await jwks(acme.other)).map((listed) => listed.kid)).toEqual([sibling.key.kid]);
    expect((await jwks(globex.production)).map((listed) => listed.kid)).toEqual([foreign.key.kid]);
    expect(await jwks(acme.staging)).toEqual([]);
  });

  it("drops a key as soon as it is revoked", async () => {
    expect(await revokeSigningKey(acme.production.id, rotated.key.id, acme.ownerId)).toBe(true);
    expect((await jwks(acme.production)).map((listed) => listed.kid)).toEqual([active.key.kid]);
  });

  it("answers nothing for a hostname no project serves", async () => {
    const response = await GET(
      new Request("https://app.hypequery.com/api/customer-gateway/.well-known/jwks.json", {
        headers: { host: "iso-jwks-unallocated.hypequery.app" },
      }),
      { params: Promise.resolve({ path: [".well-known", "jwks.json"] }) },
    );
    expect(response.status).toBe(404);
  });
});
