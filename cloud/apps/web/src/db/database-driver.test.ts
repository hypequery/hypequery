import { describe, expect, it } from "vitest";

import { databaseDriverFor } from "./database-driver";

describe("databaseDriverFor", () => {
  it.each([
    "postgresql://postgres:postgres@localhost:5432/hypequery",
    "postgres://postgres@127.0.0.1/hypequery",
    "postgresql://postgres@[::1]:5432/hypequery",
    // A self-hosted instance's database: a compose service, or a managed one.
    "postgresql://hypequery:secret@postgres:5432/hypequery",
    "postgresql://hypequery:secret@db.internal.example.com/hypequery?sslmode=require",
  ])("uses node-postgres for %s", (databaseURL) => {
    expect(databaseDriverFor(databaseURL)).toBe("node-postgres");
  });

  it.each([
    "postgresql://user:secret@ep-example.eu-west-2.aws.neon.tech/hypequery",
    "postgresql://user:secret@ep-example-pooler.eu-central-1.aws.neon.tech/hypequery",
  ])("keeps Neon on its HTTP driver: %s", (databaseURL) => {
    expect(databaseDriverFor(databaseURL)).toBe("neon-http");
  });

  it("does not mistake a host that only mentions Neon", () => {
    expect(databaseDriverFor("postgresql://u:p@neon.tech.example.com/hypequery")).toBe(
      "node-postgres",
    );
  });

  it("does not select the HTTP driver for an invalid URL", () => {
    expect(databaseDriverFor("not-a-database-url")).toBe("node-postgres");
  });
});
