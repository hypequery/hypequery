import { beforeEach, describe, expect, it, vi } from "vitest";

// Handlers never run here; only their definitions are read.
vi.mock("@/lib/control-plane/active-contract", () => ({}));
vi.mock("@/lib/projects/project-target", () => ({}));
const mocks = vi.hoisted(() => ({ handleOperationRequest: vi.fn() }));
vi.mock("@/lib/operations/http", () => ({ handleOperationRequest: mocks.handleOperationRequest }));

import { OPERATIONS } from "@/lib/operations/registry";
import * as feedback from "./feedback/route";
import * as org from "./org/[[...path]]/route";
import * as projects from "./projects/[[...path]]/route";

type Handler = (
  request: Request,
  context: { params: Promise<{ path?: string[] }> },
) => Promise<Response>;

const MOUNTED: Record<string, Record<string, unknown>> = { feedback, org, projects };

describe("the /v1 routes", () => {
  beforeEach(() => mocks.handleOperationRequest.mockReset());

  // The registry is what the spec, the client and the CLI are generated from,
  // so an operation with no route here is a 404 for all of them.
  it.each(OPERATIONS.map(({ name, http }) => [name, http.method, http.path] as const))(
    "serves %s at %s %s",
    async (_name, method, path) => {
      const segments = path.split("/").filter(Boolean);
      const [root = "", ...rest] = segments;
      const handler = MOUNTED[root]?.[method] as Handler | undefined;
      expect(handler).toBeTypeOf("function");

      const request = new Request(`https://app.example.com/v1${path}`, { method });
      await handler!(request, { params: Promise.resolve({ path: rest }) });
      expect(mocks.handleOperationRequest).toHaveBeenCalledWith(request, segments);
    },
  );
});
