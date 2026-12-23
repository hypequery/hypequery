// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadFile, filenameOf } from "./download-file";

afterEach(() => vi.unstubAllGlobals());

describe("server downloads", () => {
  it("reads the filename a response names, the UTF-8 form first", () => {
    expect(filenameOf(`attachment; filename="cafe.csv"; filename*=UTF-8''caf%C3%A9.csv`)).toBe(
      "café.csv",
    );
    expect(filenameOf(`attachment; filename="revenue.xlsx"`)).toBe("revenue.xlsx");
    expect(filenameOf(null)).toBeNull();
  });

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
});
