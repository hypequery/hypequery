import { describe, expect, it } from "vitest";
import {
  checkFiles,
  friendlyColumnType,
  formatBytes,
  matchingTables,
  readUploadColumns,
  shouldPoll,
  textReasonCopy,
  transferPercent,
  transfersReducer,
  uploadModeLabel,
  uploadStatusLabel,
  type Transfer,
  type UploadedFile,
} from "./upload-state";

const limits = { maxFileBytes: 1000, maxFilesPerUpload: 2 };

describe("upload status", () => {
  it("labels every status in plain words", () => {
    expect(uploadStatusLabel("queued")).toBe("Waiting to load");
    expect(uploadStatusLabel("loaded")).toBe("Loaded");
    expect(uploadStatusLabel("failed")).toBe("Didn't load");
  });
  it("polls only while the server is working on a file", () => {
    expect(shouldPoll([{ status: "loaded" }, { status: "failed" }])).toBe(false);
    expect(shouldPoll([{ status: "loaded" }, { status: "loading" }])).toBe(true);
    expect(shouldPoll([{ status: "queued" }])).toBe(true);
    expect(shouldPoll([{ status: "dropping" }])).toBe(true);
    expect(shouldPoll([{ status: "awaiting_upload" }])).toBe(false);
  });
});

describe("text reasons", () => {
  it("explains each reason a column was kept as text", () => {
    for (const reason of [
      "unsupported-type",
      "leading-zero",
      "leading-plus",
      "big-integer",
      "ambiguous-date",
      "retry",
    ]) {
      expect(textReasonCopy(reason)).not.toBe("Kept as written.");
    }
    expect(textReasonCopy("leading-zero")).toContain("zero");
    expect(textReasonCopy(undefined)).toBe("Kept as written.");
  });
});

describe("checkFiles", () => {
  it("accepts CSV and TSV files within the limits", () => {
    const result = checkFiles(
      [
        { name: "orders.CSV", size: 10 },
        { name: "events.tsv", size: 1000 },
      ],
      limits,
    );
    expect(result.accepted.map((file) => file.name)).toEqual(["orders.CSV", "events.tsv"]);
    expect(result.rejected).toEqual([]);
  });
  it("refuses other types, empty and oversized files, and files past the per-upload count", () => {
    const result = checkFiles(
      [
        { name: "notes.xlsx", size: 10 },
        { name: "empty.csv", size: 0 },
        { name: "big.csv", size: 1001 },
        { name: "a.csv", size: 1 },
        { name: "b.csv", size: 1 },
        { name: "c.csv", size: 1 },
      ],
      limits,
    );
    expect(result.accepted.map((file) => file.name)).toEqual(["a.csv", "b.csv"]);
    expect(result.rejected.map((file) => file.name)).toEqual([
      "notes.xlsx",
      "empty.csv",
      "big.csv",
      "c.csv",
    ]);
    expect(result.rejected[2]!.reason).toContain("1000 B");
  });
});

describe("formatBytes", () => {
  it("rounds to a readable unit", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(100 * 1024 * 1024)).toBe("100 MB");
    expect(formatBytes(1024 * 1024 * 1024)).toBe("1.0 GB");
  });
});

describe("transfersReducer", () => {
  it("follows a file from start to done", () => {
    let state: readonly Transfer[] = [];
    state = transfersReducer(state, {
      type: "start",
      files: [{ key: "k", name: "a.csv", size: 200 }],
    });
    expect(state[0]).toMatchObject({ phase: "starting", sent: 0 });
    state = transfersReducer(state, { type: "uploading", key: "k", uploadId: "u1" });
    state = transfersReducer(state, { type: "progress", key: "k", sent: 50 });
    expect(transferPercent(state[0]!)).toBe(25);
    // Progress never goes backwards or past the file's size.
    state = transfersReducer(state, { type: "progress", key: "k", sent: 10 });
    expect(state[0]!.sent).toBe(50);
    state = transfersReducer(state, { type: "progress", key: "k", sent: 900 });
    expect(state[0]!.sent).toBe(200);
    state = transfersReducer(state, { type: "finishing", key: "k" });
    state = transfersReducer(state, { type: "done", key: "k" });
    expect(state[0]).toMatchObject({ phase: "done", uploadId: "u1", sent: 200 });
  });
  it("records a failure and dismisses it, leaving other files alone", () => {
    let state = transfersReducer([], {
      type: "start",
      files: [
        { key: "a", name: "a.csv", size: 1 },
        { key: "b", name: "b.csv", size: 1 },
      ],
    });
    state = transfersReducer(state, { type: "failed", key: "a", error: "Interrupted" });
    expect(state[0]).toMatchObject({ phase: "failed", error: "Interrupted" });
    expect(state[1]!.phase).toBe("starting");
    state = transfersReducer(state, { type: "dismiss", key: "a" });
    expect(state.map((transfer) => transfer.key)).toEqual(["b"]);
  });
  it("reports 0% for an empty size", () => {
    expect(transferPercent({ sent: 0, size: 0 })).toBe(0);
  });
});

describe("friendlyColumnType", () => {
  it("names types as a reader would, without Nullable", () => {
    expect(friendlyColumnType("Nullable(Int64)")).toBe("Number");
    expect(friendlyColumnType("Nullable(Float64)")).toBe("Decimal");
    expect(friendlyColumnType("Decimal(18, 4)")).toBe("Decimal");
    expect(friendlyColumnType("Nullable(Date)")).toBe("Date");
    expect(friendlyColumnType("Nullable(DateTime)")).toBe("Date & time");
    expect(friendlyColumnType("Nullable(DateTime64(3))")).toBe("Date & time");
    expect(friendlyColumnType("LowCardinality(Nullable(String))")).toBe("Text");
    expect(friendlyColumnType("Bool")).toBe("True/false");
  });
});

describe("matching uploaded tables", () => {
  const table = (overrides: Partial<UploadedFile> = {}): UploadedFile => ({
    id: "t1",
    mode: "new",
    targetUploadId: null,
    status: "loaded",
    filename: "orders.csv",
    sizeBytes: 10,
    asText: false,
    table: "orders",
    columns: [
      { name: "order_id", source: "Order ID", type: "Nullable(Int64)", asText: false },
      { name: "customer", source: "Customer", type: "Nullable(String)", asText: false },
    ],
    rowCount: 5,
    error: null,
    canRetryAsText: false,
    createdAt: "2026-11-24T00:00:00Z",
    loadedAt: "2026-11-24T00:00:00Z",
    ...overrides,
  });
  const file = (name: string, text: string) => new File([text], name);

  it("names a file's columns from its header as the worker would", async () => {
    expect(await readUploadColumns(file("march.csv", '"Customer","Order ID"\na,1\n'))).toEqual([
      "customer",
      "order_id",
    ]);
    expect(await readUploadColumns(file("march.tsv", "Order ID\tCustomer\n1\ta\n"))).toEqual([
      "order_id",
      "customer",
    ]);
    expect(await readUploadColumns(file("notes.txt", "a,b\n"))).toBeNull();
    expect(await readUploadColumns(file("no-newline.csv", "a,b"))).toBeNull();
  });

  it("matches loaded new tables with the same columns, in any order", () => {
    const uploads = [
      table(),
      table({ id: "t2", status: "loading" }),
      table({ id: "t3", mode: "append", targetUploadId: "t1" }),
      table({
        id: "t4",
        table: "people",
        columns: [{ name: "customer", source: "", type: "", asText: true }],
      }),
    ];
    expect(matchingTables(["customer", "order_id"], uploads).map((u) => u.id)).toEqual(["t1"]);
    expect(matchingTables(["customer", "order_id", "total"], uploads)).toEqual([]);
    expect(matchingTables(null, uploads)).toEqual([]);
  });

  it("labels where an append's or replace's rows went", () => {
    expect(uploadModeLabel({ mode: "append", table: "orders" })).toBe("Added to orders");
    expect(uploadModeLabel({ mode: "replace", table: "orders" })).toBe("Replaced orders");
    expect(uploadModeLabel({ mode: "new", table: "orders" })).toBeNull();
  });
});
