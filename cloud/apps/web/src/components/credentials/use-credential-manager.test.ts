// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useCredentialManager } from "./use-credential-manager";

afterEach(() => vi.unstubAllGlobals());

type Metadata = { id: string; revokedAt: string | null };

describe("useCredentialManager", () => {
  it("revokes rows independently: one finishing leaves the other running", async () => {
    const deletes = new Map<string, () => void>();
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === "DELETE")
          return new Promise<Response>((done) =>
            deletes.set(url, () => done(Response.json({ revoked: true }))),
          );
        return Promise.resolve(
          Response.json({
            credentials: [
              { id: "a", revokedAt: null },
              { id: "b", revokedAt: null },
            ],
          }),
        );
      }),
    );
    const { result } = renderHook(() =>
      useCredentialManager<Metadata, { id: string; token: string }>({
        endpoint: "/api/keys",
        resourceName: "key",
        toMetadata: ({ id }) => ({ id, revokedAt: null }),
      }),
    );
    await waitFor(() => expect(result.current.credentials).toHaveLength(2));
    act(() => {
      void result.current.revoke("a");
      void result.current.revoke("b");
      // A second click on a row already revoking sends nothing more.
      void result.current.revoke("a");
    });
    expect(deletes.size).toBe(2);
    await act(async () => deletes.get("/api/keys/a")!());
    expect(result.current.isRevoking("a")).toBe(false);
    expect(result.current.isRevoking("b")).toBe(true);
    expect(result.current.revokingId).toBe("b");
    await act(async () => deletes.get("/api/keys/b")!());
    expect(result.current.revokingId).toBeNull();
    expect(result.current.credentials.every((credential) => credential.revokedAt)).toBe(true);
  });
});
