import { vi } from "vitest";

/**
 * Unit tests have no database, so by default no dataset is limited to anyone.
 * A test about dataset limits mocks this itself; the isolation suite runs the
 * real query against Postgres.
 */
vi.mock("@/lib/dataset-access/limits-against", () => ({ limitsAgainst: vi.fn(async () => []) }));
