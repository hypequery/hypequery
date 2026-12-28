import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DataHandlingNote, DataHandlingPoints } from "./data-handling-note";
import { UploadedFileList } from "./uploaded-file-list";
import type { UploadedFile } from "./upload-state";
import type { UploadsController } from "./use-uploads";

const base: UploadedFile = {
  id: "1",
  mode: "new",
  targetUploadId: null,
  status: "loaded",
  filename: "orders.csv",
  sizeBytes: 100,
  asText: false,
  table: "orders",
  columns: [
    { name: "id", source: "id", type: "UInt64", asText: false },
    { name: "zip", source: "zip", type: "String", asText: true, textReason: "leading-zero" },
  ],
  rowCount: 1200,
  error: null,
  canRetryAsText: false,
  createdAt: "2026-11-20T00:00:00.000Z",
  loadedAt: "2026-11-20T00:01:00.000Z",
};

function controller(uploads: UploadedFile[]) {
  return { list: { uploads, connected: true } } as unknown as UploadsController;
}

describe("UploadedFileList", () => {
  it("shows a loaded file's table, rows and text columns", () => {
    const html = renderToStaticMarkup(<UploadedFileList uploads={controller([base])} />);
    expect(html).toContain("orders.csv");
    expect(html).toContain("Loaded");
    expect(html).toContain("1,200 rows");
    expect(html).toContain("2 columns, 1 kept as text");
  });
  it("says where an appended file's rows went", () => {
    const html = renderToStaticMarkup(
      <UploadedFileList
        uploads={controller([
          { ...base, id: "2", mode: "append", targetUploadId: "1", columns: null, rowCount: 30 },
        ])}
      />,
    );
    expect(html).toContain("Added to orders");
    expect(html).toContain("30 rows");
  });
  it("offers Load as text only when the failed file can retry", () => {
    const failed = {
      ...base,
      status: "failed" as const,
      table: null,
      columns: null,
      rowCount: null,
      error: { code: "parse", message: "Row 12 has too many values." },
    };
    const retryable = renderToStaticMarkup(
      <UploadedFileList uploads={controller([{ ...failed, canRetryAsText: true }])} />,
    );
    expect(retryable).toContain("Row 12 has too many values.");
    expect(retryable).toContain("Load as text");
    const final = renderToStaticMarkup(<UploadedFileList uploads={controller([failed])} />);
    expect(final).not.toContain("Load as text");
  });
  it("hides files not yet uploaded or already dropped", () => {
    const html = renderToStaticMarkup(
      <UploadedFileList uploads={controller([{ ...base, status: "awaiting_upload" }])} />,
    );
    expect(html).toBe("");
  });
});

describe("DataHandlingNote", () => {
  it("is a small trigger, not an inline block", () => {
    const html = renderToStaticMarkup(<DataHandlingNote region="Frankfurt" />);
    expect(html).toContain("How your data is handled");
    expect(html).not.toContain("until you delete it");
  });

  it("names the store, retention and what the assistant sees", () => {
    const html = renderToStaticMarkup(<DataHandlingPoints region={null} />);
    expect(html).toContain(
      "Stored in hypequery&#x27;s hosted ClickHouse, in a database only this project can read.",
    );
    expect(html).toContain("Kept until you delete it; uploaded files are removed once loaded.");
    expect(html).toContain("small sample of values, which are sent to the AI model provider");
  });

  it("adds the region only when a label is configured", () => {
    expect(renderToStaticMarkup(<DataHandlingPoints region="Frankfurt" />)).toContain(
      "hosted ClickHouse, in Frankfurt, in a database",
    );
  });
});
