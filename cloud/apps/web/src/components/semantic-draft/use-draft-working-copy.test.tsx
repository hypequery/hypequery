// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { newerDraft, useDraftWorkingCopy } from "./use-draft-working-copy";
import type { DraftState } from "@/lib/semantic-draft/draft-state";

afterEach(() => vi.unstubAllGlobals());

describe("draft working copy checks", () => {
  it("treats a conflict during background checks as the draft moving on, not an error", async () => {
    let loads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/semantic-draft/publish")
          return Response.json(
            { error: "This draft changed. Reload it before editing again." },
            {
              status: 409,
            },
          );
        loads++;
        return Response.json({
          deploymentDraftId: "draft",
          revision: loads,
          draft: { datasets: [] },
        });
      }),
    );
    const callbacks = { draftId: "draft", onDraftLoaded: () => {}, onDraftCreated: () => {} };
    const { result } = renderHook(() => useDraftWorkingCopy(callbacks));
    await waitFor(() => expect(result.current.state?.revision).toBe(1));
    await act(async () => {
      expect(await result.current.runChecks()).toBeNull();
    });
    expect(result.current.publishError).toBeNull();
    await waitFor(() => expect(result.current.state?.revision).toBe(2));
  });
});

const callbacks = { draftId: "draft", onDraftLoaded: () => {}, onDraftCreated: () => {} };
const draft = (revision: number, id = "draft") =>
  ({
    deploymentDraftId: id,
    revision,
    draftIdentity: `id-${revision}`,
    draft: { datasets: [] },
  }) as unknown as DraftState;

describe("which draft response is shown", () => {
  it("keeps the higher revision of one draft whatever order the answers land in", () => {
    expect(newerDraft(draft(5), draft(4), true)).toBe(false);
    expect(newerDraft(draft(4), draft(5), false)).toBe(true);
    // Same revision, or another draft: the latest request issued wins.
    expect(newerDraft(draft(4), draft(4), false)).toBe(false);
    expect(newerDraft(draft(4, "old"), draft(1, "new"), true)).toBe(true);
    expect(newerDraft(draft(4, "old"), draft(9, "new"), false)).toBe(false);
  });

  it("doesn't let a save that answers after a newer reload put an older draft back", async () => {
    let answerSave!: (response: Response) => void;
    let loads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === "PATCH") return new Promise<Response>((done) => (answerSave = done));
        loads++;
        return Promise.resolve(Response.json(draft(loads === 1 ? 1 : 3)));
      }),
    );
    const { result } = renderHook(() => useDraftWorkingCopy(callbacks));
    await waitFor(() => expect(result.current.state?.revision).toBe(1));
    let saving!: Promise<string | null>;
    act(() => {
      saving = result.current.save("orders", { kind: "measure", name: "revenue" } as never, {});
    });
    await act(() => result.current.reload());
    expect(result.current.state?.revision).toBe(3);
    await act(async () => {
      answerSave(Response.json(draft(2)));
      await saving;
    });
    expect(result.current.state?.revision).toBe(3);
  });
});

describe("a draft the page loaded", () => {
  it("shows at once without loading it again; later loads still fetch", async () => {
    const fetchMock = vi.fn(async () => Response.json(draft(2)));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() =>
      useDraftWorkingCopy({ ...callbacks, initialState: draft(1) }),
    );
    expect(result.current.state?.revision).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    await act(() => result.current.reload());
    expect(result.current.state?.revision).toBe(2);
  });

  it("counts only for the draft it is", async () => {
    const fetchMock = vi.fn(async () => Response.json(draft(4)));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() =>
      useDraftWorkingCopy({ ...callbacks, initialState: draft(1, "other") }),
    );
    expect(result.current.state).toBeNull();
    await waitFor(() => expect(result.current.state?.revision).toBe(4));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("the editor lock", () => {
  it("stays locked until every holder has ended", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(draft(1))),
    );
    const { result } = renderHook(() => useDraftWorkingCopy(callbacks));
    await waitFor(() => expect(result.current.state).not.toBeNull());
    let endJoin!: () => void;
    act(() => {
      endJoin = result.current.beginBusy();
      result.current.setBusy(true);
    });
    expect(result.current.busy).toBe(true);
    act(() => result.current.setBusy(false));
    expect(result.current.busy).toBe(true);
    act(() => {
      endJoin();
      endJoin();
    });
    expect(result.current.busy).toBe(false);
  });
});

describe("background staging saves", () => {
  it("leave the foreground error alone", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "/api/semantic-draft/save"
          ? Response.json({ error: "Staging is down." }, { status: 500 })
          : Response.json(draft(1)),
      ),
    );
    const { result } = renderHook(() => useDraftWorkingCopy(callbacks));
    await waitFor(() => expect(result.current.state).not.toBeNull());
    act(() => result.current.setPublishError("Fix the revenue check."));
    await act(async () => {
      expect(await result.current.doSave("id-1", { quiet: true })).toBeNull();
    });
    expect(result.current.publishError).toBe("Fix the revenue check.");
    await act(async () => {
      await result.current.doSave("id-1");
    });
    expect(result.current.publishError).toContain("Staging is down.");
  });
});

describe("check runs", () => {
  it("say when a newer run stopped them, rather than failing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) =>
        url.startsWith("/api/semantic-draft/publish")
          ? new Promise<Response>((_, fail) =>
              init?.signal?.addEventListener("abort", () =>
                fail(new DOMException("Aborted", "AbortError")),
              ),
            )
          : Promise.resolve(Response.json(draft(1))),
      ),
    );
    const { result } = renderHook(() => useDraftWorkingCopy(callbacks));
    await waitFor(() => expect(result.current.state).not.toBeNull());
    let first!: Promise<unknown>;
    act(() => {
      first = result.current.runChecks();
    });
    act(() => void result.current.runChecks());
    await expect(first).resolves.toEqual({ aborted: true });
    expect(result.current.publishError).toBeNull();
  });
});

it("says why a save or a rescan failed when the server can't be reached", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method) throw new TypeError("Failed to fetch");
      return Response.json(draft(1));
    }),
  );
  const { result } = renderHook(() => useDraftWorkingCopy(callbacks));
  await waitFor(() => expect(result.current.state?.revision).toBe(1));
  const item = { kind: "measure", name: "revenue" } as unknown as Parameters<
    typeof result.current.save
  >[1];
  await act(async () => {
    expect(await result.current.save("orders", item, {})).toContain("Could not connect.");
  });
  act(() => result.current.rescan());
  await waitFor(() => expect(result.current.reviewError).toContain("Could not connect."));
  // The editor is usable again.
  expect(result.current.busy).toBe(false);
});
