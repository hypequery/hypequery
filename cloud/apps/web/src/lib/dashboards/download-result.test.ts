import { afterEach, expect, it, vi } from "vitest";
import { downloadFile } from "./download-result";

afterEach(() => vi.unstubAllGlobals());

it("posts the view in the body, never the URL, and shows a refusal", async () => {
  const fetchMock = vi.fn(async () => Response.json({ error: "Not yours." }, { status: 403 }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(
    downloadFile(
      "/api/dashboards/d/tiles/t/export",
      { format: "csv", view: { filters: [] } },
      "t.csv",
    ),
  ).rejects.toThrow("Not yours.");
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/dashboards/d/tiles/t/export",
    expect.objectContaining({ method: "POST", body: '{"format":"csv","view":{"filters":[]}}' }),
  );
});
