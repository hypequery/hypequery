// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CustomerAccessView } from "@/lib/customer-access/client";
import { IdentityProviderForm } from "./identity-provider-form";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const view: CustomerAccessView = {
  access: { mode: "jwt", completedAt: null, credential: null },
  release: null,
  customerOrigin: "https://acme.example.com",
  dataset: null,
  keyPolicy: null,
};
const saved = {
  issuer: {
    issuer: "https://login.acme.test/",
    audience: "hypequery",
    jwksUri: "https://login.acme.test/jwks.json",
    algorithms: ["RS256"],
    tenantClaim: "org_id",
    defaultPermissionSetId: "ps-1",
    maxTokenLifetimeSeconds: 3600,
    revision: 3,
  },
  health: null,
  access: { managed: true, roles: [], scopes: [] },
};

it("never offers a blank form when the saved provider can't be read", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: "Try later." }, { status: 503 }))
      .mockResolvedValueOnce(Response.json(saved)),
  );
  const user = userEvent.setup();
  render(
    <IdentityProviderForm
      view={view}
      sets={[]}
      onSetsChange={vi.fn()}
      canManage
      onSaved={vi.fn()}
    />,
  );
  expect((await screen.findByRole("alert")).textContent).toContain("Try later.");
  expect(screen.queryByLabelText("Issuer (iss)")).toBeNull();

  await user.click(screen.getByRole("button", { name: /retry|try again/i }));
  expect(await screen.findByLabelText("Issuer (iss)")).toHaveProperty(
    "value",
    "https://login.acme.test/",
  );
  expect(screen.getByRole("button", { name: "Save provider" })).toBeTruthy();
});
