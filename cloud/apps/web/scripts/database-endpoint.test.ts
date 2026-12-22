import { describe, expect, it } from "vitest";
import { isPooledDatabaseUrl, requireDirectDatabaseUrl } from "./database-endpoint.mjs";

const DIRECT =
  "postgresql://migrator:pw@ep-cool-darkness-123456.eu-central-1.aws.neon.tech/neondb?sslmode=require";
const POOLED =
  "postgresql://migrator:pw@ep-cool-darkness-123456-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require";

describe("database endpoint", () => {
  it("recognises Neon's pooled endpoint by its first host label", () => {
    expect(isPooledDatabaseUrl(POOLED)).toBe(true);
    expect(
      isPooledDatabaseUrl(POOLED.replace("ep-cool", "EP-COOL").replace("-pooler", "-POOLER")),
    ).toBe(true);
    expect(isPooledDatabaseUrl(DIRECT)).toBe(false);
    expect(isPooledDatabaseUrl("postgresql://ci:ci@localhost:5432/hypequery")).toBe(false);
    // Only the endpoint label counts, not a domain or database that mentions it.
    expect(isPooledDatabaseUrl("postgresql://u@db.example-pooler.com/pooler")).toBe(false);
    expect(isPooledDatabaseUrl("not a url")).toBe(false);
  });

  it("refuses a pooled endpoint for migrations, naming the variable", () => {
    expect(() => requireDirectDatabaseUrl(POOLED, "DATABASE_URL")).toThrow(
      /DATABASE_URL names Neon's pooled endpoint/,
    );
    expect(requireDirectDatabaseUrl(DIRECT, "DATABASE_URL")).toBe(DIRECT);
  });

  it("never echoes the connection string, which carries the password", () => {
    expect(() => requireDirectDatabaseUrl(POOLED, "DATABASE_URL")).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("pw@") }),
    );
  });
});
