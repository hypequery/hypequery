import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import {
  decryptBoundSecret,
  encryptBoundSecret,
  SecretContextMismatchError,
} from "./bound-context";
import { createAesGcmSecretCipher } from "./cipher";

const cipher = createAesGcmSecretCipher({ "1": randomBytes(32).toString("base64") }, 1);
const PREFIX = "embed-oidc-client-secret:";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT = "22222222-2222-4222-8222-222222222222";
/** The project with no pre-track-X environment. */
const owner = { prefix: PREFIX, projectId: PROJECT, legacyEnvironmentId: null };

describe("project-bound inline secrets", () => {
  it("round-trips a new secret and records the project's context in it", async () => {
    const payload = await encryptBoundSecret(cipher, "client-secret", {
      prefix: PREFIX,
      projectId: PROJECT,
    });

    expect(payload.encryptionContext).toBe(`${PREFIX}${PROJECT}`);
    await expect(decryptBoundSecret(cipher, payload, owner)).resolves.toBe("client-secret");
  });

  it("decrypts a migrated payload only for the project its environment became", async () => {
    const legacyContext = `${PREFIX}old-environment-id`;
    const payload = {
      ...(await cipher.encrypt("client-secret", legacyContext)),
      encryptionContext: legacyContext,
    };

    await expect(
      decryptBoundSecret(cipher, payload, { ...owner, legacyEnvironmentId: "old-environment-id" }),
    ).resolves.toBe("client-secret");
    // Copied to a project that is not bound to that environment.
    const decrypt = vi.fn(cipher.decrypt);
    for (const other of [
      owner,
      { ...owner, projectId: OTHER_PROJECT, legacyEnvironmentId: "another-environment-id" },
    ]) {
      await expect(
        decryptBoundSecret({ ...cipher, decrypt }, payload, other),
      ).rejects.toBeInstanceOf(SecretContextMismatchError);
    }
    expect(decrypt).not.toHaveBeenCalled();
  });

  it("refuses a new payload copied into another project's row", async () => {
    const payload = await encryptBoundSecret(cipher, "client-secret", {
      prefix: PREFIX,
      projectId: PROJECT,
    });
    const decrypt = vi.fn(cipher.decrypt);

    for (const other of [
      { ...owner, projectId: OTHER_PROJECT },
      // Even one bound to a legacy environment: the project ID is not one.
      { ...owner, projectId: OTHER_PROJECT, legacyEnvironmentId: "old-environment-id" },
    ]) {
      await expect(
        decryptBoundSecret({ ...cipher, decrypt }, payload, other),
      ).rejects.toBeInstanceOf(SecretContextMismatchError);
    }
    expect(decrypt).not.toHaveBeenCalled();
  });

  it("falls back to the project's context for a payload without one", async () => {
    const payload = await cipher.encrypt("client-secret", `${PREFIX}${PROJECT}`);

    await expect(decryptBoundSecret(cipher, payload, owner)).resolves.toBe("client-secret");
    await expect(
      decryptBoundSecret(cipher, payload, { ...owner, projectId: "another-project" }),
    ).rejects.toThrow();
  });

  it("refuses a payload whose stored context is for another kind of secret", async () => {
    const otherContext = `tenant-mcp-upstream-refresh:${PROJECT}`;
    const payload = {
      ...(await cipher.encrypt("refresh-token", otherContext)),
      encryptionContext: otherContext,
    };

    await expect(decryptBoundSecret(cipher, payload, owner)).rejects.toBeInstanceOf(
      SecretContextMismatchError,
    );
    await expect(
      decryptBoundSecret(cipher, { ...payload, encryptionContext: PREFIX }, owner),
    ).rejects.toBeInstanceOf(SecretContextMismatchError);
  });

  it("does not decrypt when a stored context was altered", async () => {
    const payload = await encryptBoundSecret(cipher, "client-secret", {
      prefix: PREFIX,
      projectId: PROJECT,
    });

    await expect(
      decryptBoundSecret(
        cipher,
        { ...payload, encryptionContext: `${PREFIX}another-project` },
        owner,
      ),
    ).rejects.toThrow();
  });
});
