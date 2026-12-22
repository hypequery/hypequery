import { describe, expect, it } from "vitest";
import {
  currentVersionActivation,
  recordProtocolActivationActor,
  withProtocolActivationActor,
  withVersionActivation,
} from "./version-activation";

describe("protocol activation actor", () => {
  it("is visible to the registry after an awaited authorizer records it", async () => {
    const seen = await withProtocolActivationActor(async () => {
      // The control plane awaits the authorizer, then calls the registry.
      await (async () => {
        await Promise.resolve();
        recordProtocolActivationActor({ userId: "user-1", credentialId: "credential-1" });
      })();
      return currentVersionActivation();
    });
    expect(seen).toEqual({ userId: "user-1", credentialId: "credential-1" });
  });

  it("is not shared between requests or recorded outside one", async () => {
    recordProtocolActivationActor({ userId: "stray" });
    expect(currentVersionActivation()).toBeUndefined();
    const [first, second] = await Promise.all([
      withProtocolActivationActor(async () => {
        recordProtocolActivationActor({ userId: "first" });
        await new Promise((resolve) => setTimeout(resolve, 5));
        return currentVersionActivation();
      }),
      withProtocolActivationActor(async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return currentVersionActivation();
      }),
    ]);
    expect(first).toEqual({ userId: "first", credentialId: undefined });
    expect(second).toBeUndefined();
  });

  it("yields to an explicit version activation", () => {
    const seen = withProtocolActivationActor(() => {
      recordProtocolActivationActor({ userId: "protocol" });
      return withVersionActivation({ userId: "explicit", rollbackVersion: 2 }, () =>
        currentVersionActivation(),
      );
    });
    expect(seen).toEqual({ userId: "explicit", rollbackVersion: 2 });
  });
});
