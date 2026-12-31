// @vitest-environment jsdom
import { Children, isValidElement, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  search: "status=error&cursor=abc",
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/logs",
  useRouter: () => ({ replace: mocks.replace, push: mocks.push }),
  useSearchParams: () => new URLSearchParams(mocks.search),
}));
// Radix Select can't be driven in jsdom: render each one as a native select
// named by its trigger's aria-label, so the test still finds it by that label.
vi.mock("@/components/ui/select", () => {
  // Rendered by Select from its props; the trigger itself draws nothing.
  const SelectTrigger: (props: { "aria-label"?: string; className?: string }) => null = () => null;
  return {
    Select: ({
      children,
      value,
      onValueChange,
    }: {
      children?: ReactNode;
      value?: string;
      onValueChange: (value: string) => void;
    }) => {
      const trigger = Children.toArray(children).find(
        (child) => isValidElement(child) && child.type === SelectTrigger,
      ) as { props: { "aria-label"?: string } } | undefined;
      return (
        <select
          aria-label={trigger?.props["aria-label"]}
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
        >
          {children}
        </select>
      );
    },
    SelectTrigger,
    SelectValue: () => null,
    SelectContent: ({ children }: { children?: ReactNode }) => <>{children}</>,
    SelectItem: ({ children, value }: { children?: ReactNode; value: string }) => (
      <option value={value}>{children}</option>
    ),
  };
});
// The side panel renders inline; a plain button stands in for closing it.
vi.mock("@/components/ui/sheet", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Sheet: ({
      children,
      onOpenChange,
    }: {
      children?: ReactNode;
      onOpenChange: (open: boolean) => void;
    }) => (
      <div>
        {children}
        <button type="button" onClick={() => onOpenChange(false)}>
          Close panel
        </button>
      </div>
    ),
    SheetClose: () => null,
    SheetContent: Pass,
    SheetDescription: Pass,
    SheetHeader: Pass,
    SheetTitle: Pass,
  };
});
import type { RequestLogEntry } from "@/lib/request-logs/model";
import { RequestLogWorkspace } from "./request-log-workspace";

const REQUEST_ID = "39e3daa3-e9a7-4b6f-8dba-cfefd302b86d";
const entry = {
  requestId: REQUEST_ID,
  traceId: "c".repeat(32),
  draftId: null,
  transport: "rest",
  operation: "dataset-query",
  datasetName: "events",
  activationRevision: null,
  releaseIdentity: null,
  releaseVersion: null,
  method: "POST",
  path: "/api/analytics/datasets/events/query",
  requestBody: null,
  status: 503,
  durationMs: 25_990,
  responseBytes: 199,
  cacheStatus: "not-applicable",
  actorKind: "session",
  actorLabel: "App session",
  endUser: null,
  tenantId: null,
  outcomeCategory: "executor-unavailable",
  failureCode: "HQ_EXEC_CONNECTION_UNAVAILABLE",
  responseRows: null,
  startedAt: "2026-11-30T12:57:16.000Z",
  completedAt: "2026-11-30T12:57:42.000Z",
} satisfies RequestLogEntry;

afterEach(() => {
  cleanup();
  mocks.replace.mockReset();
  mocks.push.mockReset();
  mocks.search = "status=error&cursor=abc";
});

type LinkedRequest = { entry: RequestLogEntry | null; notFoundMessage: string } | null;

const EMPTY_OVERVIEW = {
  entries: [],
  summary: {
    requestCount: 0,
    errorRate: 0,
    p50DurationMs: null,
    p95DurationMs: null,
    cacheHitRate: null,
  },
  nextCursor: null,
};

function mount(linkedRequest: LinkedRequest = null, assistant = false) {
  return render(
    <RequestLogWorkspace
      retentionDays={7}
      overview={EMPTY_OVERVIEW}
      assistantOverview={assistant ? EMPTY_OVERVIEW : null}
      initialFilters={{
        query: "",
        timeRange: "24h",
        status: "all",
        cache: "all",
        source: "all",
      }}
      targetFilter={{
        selected: { kind: "all" },
        draftFound: true,
        drafts: [{ id: "6f1c2a8e-4b1d-4c3e-9a7f-2d5e8b9c0a1f", name: "drop-revenue" }],
      }}
      breakingWarning={null}
      connectionConfigured
      hasActiveDeployment
      canConfigure
      canDeploy
      canViewRequestBodies={false}
      linkedRequest={linkedRequest}
      target={{ project: "acme" }}
    />,
  );
}

function options(label: string) {
  const select = screen.getByLabelText(label) as HTMLSelectElement;
  return [...select.options].map((option) => [option.value, option.textContent]);
}

describe("RequestLogWorkspace", () => {
  it("renders every filter with its options and reads the current ones from the URL", () => {
    mount();
    expect((screen.getByLabelText("Filter by status") as HTMLSelectElement).value).toBe("error");
    expect(options("Filter by status")).toEqual([
      ["all", "All statuses"],
      ["success", "Successful"],
      ["error", "Errors"],
    ]);
    expect(options("Filter by cache outcome")).toEqual([
      ["all", "All cache results"],
      ["hit", "Cache hit"],
      ["miss", "Cache miss"],
      ["bypass", "Cache bypass"],
      ["not-applicable", "Cache N/A"],
    ]);
    expect(options("Filter by source")).toEqual([
      ["all", "All sources"],
      ["api", "REST API"],
      ["mcp", "MCP"],
      ["app", "hypequery app"],
      ["cloud-chat", "App chat"],
      ["embedded-chat", "Embedded chat"],
    ]);
    expect(options("Filter by Published or draft")).toEqual([
      ["all", "Published and drafts"],
      ["published", "Published"],
      ["draft:6f1c2a8e-4b1d-4c3e-9a7f-2d5e8b9c0a1f", "drop-revenue"],
    ]);
    const reasons = options("Filter by refusal reason");
    expect(reasons[0]).toEqual(["all", "All reasons"]);
    expect(reasons[1]).toEqual(["refused", "Any refusal"]);
    expect(screen.getByRole("tablist", { name: "Time range" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "24h" }).getAttribute("aria-selected")).toBe("true");
  });

  it("replaces the URL when a filter changes, dropping the cursor", () => {
    mount();
    act(() => {
      fireEvent.change(screen.getByLabelText("Filter by cache outcome"), {
        target: { value: "hit" },
      });
    });
    expect(mocks.replace).toHaveBeenCalledWith("/logs?status=error&cache=hit");
    act(() => {
      fireEvent.change(screen.getByLabelText("Filter by status"), { target: { value: "all" } });
    });
    expect(mocks.replace).toHaveBeenLastCalledWith("/logs?");
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("filters to a draft through the shell's ?draft= parameter", () => {
    mocks.search = "target=published&cursor=abc";
    mount();
    act(() => {
      fireEvent.change(screen.getByLabelText("Filter by Published or draft"), {
        target: { value: "draft:6f1c2a8e-4b1d-4c3e-9a7f-2d5e8b9c0a1f" },
      });
    });
    expect(mocks.replace).toHaveBeenCalledWith("/logs?draft=6f1c2a8e-4b1d-4c3e-9a7f-2d5e8b9c0a1f");
  });

  it("opens the request ?request= names in the side panel, and closing drops it from the URL", () => {
    mocks.search = `status=error&request=${REQUEST_ID}`;
    const replaceState = vi.spyOn(window.history, "replaceState");
    mount({ entry, notFoundMessage: "not found" });

    expect(screen.getAllByText(REQUEST_ID).length).toBeGreaterThan(0);
    expect(
      screen.getAllByText("HQ_EXEC_CONNECTION_UNAVAILABLE", { exact: false }).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("not found")).toBeNull();
    expect(screen.queryByText("Open this request on its own page")).toBeNull();

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Close panel" }));
    });
    expect(screen.queryByText(REQUEST_ID)).toBeNull();
    // No navigation: the list stays as it is, only the address changes.
    expect(replaceState).toHaveBeenCalledWith(null, "", "/logs?status=error");
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
    replaceState.mockRestore();
  });

  it("says when the linked request isn't in this project's history", () => {
    mocks.search = `request=${REQUEST_ID}`;
    mount({ entry: null, notFoundMessage: "No request with this ID in Analytics' last 7 days." });
    expect(screen.getByText("No request with this ID in Analytics' last 7 days.")).toBeTruthy();
  });

  it("opens a pasted request ID through ?request=, keeping the filters", () => {
    mount();
    const search = screen.getByLabelText("Search request logs");
    act(() => {
      fireEvent.change(search, { target: { value: ` ${REQUEST_ID.toUpperCase()} ` } });
      fireEvent.submit(search.closest("form")!);
    });
    expect(mocks.push).toHaveBeenCalledWith(`/logs?status=error&request=${REQUEST_ID}`);
  });

  it("closes the linked request when a filter changes", () => {
    mocks.search = `status=error&request=${REQUEST_ID}`;
    mount({ entry, notFoundMessage: "not found" });
    act(() => {
      fireEvent.change(screen.getByLabelText("Filter by cache outcome"), {
        target: { value: "hit" },
      });
    });
    expect(mocks.replace).toHaveBeenCalledWith("/logs?status=error&cache=hit");
  });

  it("says a filtered list is empty because of its filters, and an unfiltered one for its range", () => {
    mount();
    expect(screen.getByText("No requests match these filters.")).toBeTruthy();
    cleanup();
    mocks.search = "range=1h";
    mount();
    expect(screen.getByText(/^No requests in the last 1h\./)).toBeTruthy();
  });

  it("leaves out the filters assistant turns don't have, and doesn't count them", () => {
    mocks.search = "source=cloud-chat&cache=hit&reason=refused";
    mount(null, true);
    expect(screen.queryByLabelText("Filter by cache outcome")).toBeNull();
    expect(screen.queryByLabelText("Filter by refusal reason")).toBeNull();
    expect(screen.getByLabelText("Filter by status")).toBeTruthy();
    expect(screen.getByText(/^No assistant turns in the last 24h\./)).toBeTruthy();
  });

  it("drops the request-only filters when a chat is picked, and keeps them for other sources", () => {
    mocks.search = "status=error&cache=hit&reason=refused";
    mount();
    const pick = (value: string) =>
      act(() => {
        fireEvent.change(screen.getByLabelText("Filter by source"), { target: { value } });
      });
    pick("embedded-chat");
    expect(mocks.replace).toHaveBeenLastCalledWith("/logs?status=error&source=embedded-chat");
    pick("mcp");
    expect(mocks.replace).toHaveBeenLastCalledWith(
      "/logs?status=error&cache=hit&reason=refused&source=mcp",
    );
  });
});
