import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  canDeploymentCredentialAccess,
  hashDeploymentCredentialToken,
  isDeploymentCredentialToken,
  issueDeploymentCredentialToken,
} from "./token";

describe("deployment credential tokens", () => {
  // Stored digests depend on these exact bytes: a change here orphans every credential.
  it("keeps its token format, display prefix and stored digest (known answer)", () => {
    const issued = issueDeploymentCredentialToken(new Uint8Array(32).fill(7));

    expect(issued.token).toBe("hqdp_v1_BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc");
    expect(issued.tokenPrefix).toBe("hqdp_v1_BwcHBwcH…");
    expect(issued.hashedToken).toBe(
      "246053ca804a8145e3f5ab7c9debdbb47b6321477582a8f8479d22313d351422",
    );
    expect(hashDeploymentCredentialToken(issued.token)).toBe(
      createHash("sha256")
        .update("hypequery:deployment-credential:v1\0")
        .update(issued.token)
        .digest("hex"),
    );
  });

  it("issues an opaque token and stores only its domain-separated digest", () => {
    const issued = issueDeploymentCredentialToken(new Uint8Array(32).fill(7));

    expect(issued.token).toMatch(/^hqdp_v1_[A-Za-z0-9_-]{43}$/);
    expect(issued.tokenPrefix).toMatch(/^hqdp_v1_.+…$/);
    expect(issued.hashedToken).toHaveLength(64);
    expect(issued.hashedToken).toBe(hashDeploymentCredentialToken(issued.token));
    expect(issued.hashedToken).not.toContain(issued.token);
  });

  it("recognizes only complete versioned credential tokens", () => {
    const { token } = issueDeploymentCredentialToken(new Uint8Array(32).fill(11));

    expect(isDeploymentCredentialToken(token)).toBe(true);
    expect(isDeploymentCredentialToken(`${token}extra`)).toBe(false);
    expect(isDeploymentCredentialToken("hqdp_v1_short")).toBe(false);
    expect(isDeploymentCredentialToken("browser-session")).toBe(false);
  });

  it("limits deploy credentials to deployment operations", () => {
    expect(canDeploymentCredentialAccess("deploy:submit", "submit")).toBe(true);
    expect(canDeploymentCredentialAccess("deploy:submit", "activate")).toBe(false);
    expect(canDeploymentCredentialAccess("deploy:submit", "read-current-activation")).toBe(false);
    expect(canDeploymentCredentialAccess("deploy", "submit")).toBe(false);
    expect(canDeploymentCredentialAccess("deploy:submit deploy:read-source", "read-source")).toBe(
      true,
    );
    expect(canDeploymentCredentialAccess("deploy:submit", "read-source")).toBe(false);
  });
});
