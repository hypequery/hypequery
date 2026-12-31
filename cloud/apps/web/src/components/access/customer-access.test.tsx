// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CustomerAccess } from "./customer-access";

const scrollIntoView = vi.fn();
Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
  configurable: true,
  value: scrollIntoView,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  scrollIntoView.mockClear();
  window.history.replaceState(null, "", "/");
});

const ORIGIN = "https://acme-prod.hypequery.app";
const SET = {
  id: "8e1d3d2f-4c9b-4a7f-8b62-3d5e7f9a1b2c",
  name: "all-datasets",
  label: "All datasets",
  datasets: "*",
};
const view = (mode: string | null = null, credential: unknown = null) => ({
  access: { mode, completedAt: mode ? "2026-11-01T10:00:00.000Z" : null, credential },
  release: "rel-1",
  customerOrigin: ORIGIN,
  dataset: {
    name: "orders",
    path: "/api/analytics/datasets/orders/query",
    body: { dimensions: ["status"], measures: ["revenue"], limit: 100 },
  },
});
const scoped = {
  datasets: [{ dataset: "orders", scoped: true, scopedBy: "tenant_id", candidate: null }],
};

type Handler = (init: RequestInit | undefined) => unknown;
/** A fetch answering each `METHOD url` from the table; anything else fails the test. */
function server(routes: Record<string, Handler | unknown>) {
  const calls: { key: string; body: unknown }[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url}`;
    calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (!(key in routes)) throw new Error(`unexpected ${key}`);
    const route = routes[key];
    const answer = typeof route === "function" ? (route as Handler)(init) : route;
    return answer instanceof Response ? answer : Response.json(answer);
  });
  vi.stubGlobal("fetch", fetch);
  return calls;
}
const base = (mode: string | null = null, sets: unknown[] = [SET]) => ({
  "GET /api/embed/access": view(mode),
  "GET /api/embed/settings": {
    settings: { allowedOrigins: [], tenantRegistration: "automatic", revision: 0 },
  },
  "GET /api/embed/permission-sets": { permissionSets: sets },
  "GET /api/onboarding/customer-scope": scoped,
  "GET /api/embed/tenants": { tenants: [{ tenantKey: "northwind", enabled: true }] },
});

describe("Customer access", () => {
  it("shows a loading placeholder for each of the five steps", () => {
    server({
      ...base(),
      "GET /api/embed/access": () => new Promise(() => {}),
    });
    render(<CustomerAccess canManage />);
    expect(
      screen
        .getByRole("status", { name: "Loading customer access" })
        .querySelectorAll(':scope > [aria-hidden="true"].space-y-2'),
    ).toHaveLength(5);
  });

  it("is a neutral note while nothing is at risk", async () => {
    const user = userEvent.setup();
    server(base());
    render(<CustomerAccess canManage />);
    const link = await screen.findByRole("link", {
      name: "how your app knows who's signed in",
    });
    expect(link.closest("[role=note]")!.textContent).toBe(
      "Not set up. When your customers need access, choose how your app knows who's signed in.",
    );
    // Choosing none is how to say there are no customers yet.
    expect(screen.getAllByRole("radio", { checked: false })).not.toHaveLength(0);
    expect(screen.queryByRole("radio", { name: /Internal only/ })).toBeNull();
    // Browser origins prefill the usual development origin.
    expect((screen.getByLabelText(/Allowed origins/) as HTMLTextAreaElement).value).toBe(
      "http://localhost:3000",
    );
    await user.click(link);
    expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById("customer-access-step-2"));
  });

  it("keeps finished setup open when its datasets can't be read, so they can be retried", async () => {
    server({
      ...base("minted"),
      "GET /api/onboarding/customer-scope": () =>
        Response.json({ error: "Boom." }, { status: 500 }),
    });
    render(<CustomerAccess canManage layout="sections" />);
    expect((await screen.findByRole("alert")).textContent).toContain("Boom.");
    expect(screen.queryByRole("button", { name: "Review setup" })).toBeNull();
    expect(screen.getAllByRole("radio").length).toBeGreaterThan(0);
  });

  it("warns when a dataset shows every customer's rows, chosen mode or not", async () => {
    for (const mode of [null, "minted"]) {
      const routes = {
        ...base(mode),
        "GET /api/onboarding/customer-scope": {
          datasets: [
            {
              dataset: "users",
              scoped: false,
              scopedBy: null,
              candidate: "tenant_id",
            },
          ],
        },
      };
      server(routes);
      render(<CustomerAccess canManage layout="sections" />);
      const warning = await screen.findByText(
        /1 dataset with customers' rows has no tenant key, so any API key can read/,
      );
      // One warning, with how to fix it.
      expect(screen.getAllByRole("note")).toEqual([warning.closest("[role=note]")]);
      expect(
        screen.getByRole("link", { name: "How to set a tenant key" }).getAttribute("href"),
      ).toBe("https://hypequery.com/docs/datasets/multi-tenancy#declare-the-tenant-key");
      expect(screen.queryByText(/Not set up/)).toBeNull();
      // Dismissed, the dataset still says it in the list.
      await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(screen.queryByText(/has no tenant key/)).toBeNull();
      expect(screen.getByRole("note").textContent).toContain(
        mode ? "Customers are set up" : "Not set up",
      );
      expect(screen.getByText(/Every customer's rows are readable/)).toBeTruthy();
      cleanup();
      // It stays dismissed on the next visit, until another release goes live.
      render(<CustomerAccess canManage layout="sections" />);
      await screen.findByText(/Every customer's rows are readable/);
      expect(screen.queryByText(/has no tenant key/)).toBeNull();
      cleanup();
      server({ ...routes, "GET /api/embed/access": { ...view(mode), release: "rel-2" } });
      render(<CustomerAccess canManage layout="sections" />);
      expect(await screen.findByText(/has no tenant key/)).toBeTruthy();
      cleanup();
      window.localStorage.clear();
    }
  });

  it("fills a provider preset and saves it under a credential the app keeps", async () => {
    const user = userEvent.setup();
    const issuer = {
      issuer: "https://securetoken.google.com/acme-prod",
      audience: "acme-prod",
      jwksUri:
        "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
      algorithms: ["RS256"],
      tenantClaim: "tenant_id",
      defaultPermissionSetId: SET.id,
      maxTokenLifetimeSeconds: 3600,
      revision: 1,
    };
    let saved = false;
    const calls = server({
      ...base(null, []),
      "GET /api/embed/jwt-issuer": () =>
        saved
          ? {
              issuer,
              health: { credential: "active", permissionSet: "ok" },
              access: { managed: true, roles: [], scopes: [] },
            }
          : { issuer: null, health: null, access: null },
      "POST /api/embed/permission-sets": Response.json({ permissionSet: SET }, { status: 201 }),
      "PUT /api/embed/jwt-issuer": () => {
        saved = true;
        return { issuer };
      },
      "PUT /api/embed/access": { access: view("jwt").access },
    });
    render(<CustomerAccess canManage />);
    await user.click(await screen.findByRole("radio", { name: /Your sign-in provider's tokens/ }));
    await user.click(await screen.findByRole("button", { name: "Firebase" }));
    await user.type(screen.getByLabelText("Project ID"), "acme-prod");
    expect((screen.getByLabelText("Issuer (iss)") as HTMLInputElement).value).toBe(issuer.issuer);
    expect((screen.getByLabelText("Audience (aud)") as HTMLInputElement).value).toBe("acme-prod");
    // No set yet: offer the one covering every dataset (decision 2).
    await user.click(screen.getByRole("button", { name: "Create an All datasets set" }));
    expect(calls.find((call) => call.key === "POST /api/embed/permission-sets")?.body).toEqual({
      name: "all-datasets",
      label: "All datasets",
      datasets: "*",
    });
    await user.click(await screen.findByRole("button", { name: "Save and use JWTs" }));

    expect(
      await screen.findByText(/hypequery accepts tokens from https:\/\/securetoken/),
    ).toBeTruthy();
    const body = calls.find((call) => call.key === "PUT /api/embed/jwt-issuer")?.body as Record<
      string,
      unknown
    >;
    expect(body).toMatchObject({
      issuer: issuer.issuer,
      jwksUri: issuer.jwksUri,
      tenantClaim: "tenant_id",
      defaultPermissionSetId: SET.id,
      roles: [],
      scopes: [],
    });
    expect(body).not.toHaveProperty("credentialId");
    expect(calls.find((call) => call.key === "PUT /api/embed/access")?.body).toEqual({
      mode: "jwt",
    });
    // The code and the agent prompt are in a dialog, not on the page.
    await user.click(screen.getByRole("button", { name: "Set up your app" }));
    const prompt = await screen.findByText(/Make this app's signed-in users query hypequery/);
    expect(prompt.textContent).toContain("issuer (iss): https://securetoken.google.com/acme-prod");
    expect(prompt.textContent).toContain(`POST ${ORIGIN}/api/analytics/datasets/orders/query`);
  });

  it("creates the minting key once and shows the token route, never in the prompt", async () => {
    const user = userEvent.setup();
    const credential = {
      id: "key-1",
      label: "Token minting (Customers)",
      tokenPrefix: "hqgw_v1_ab",
      active: true,
    };
    server({
      ...base(),
      "PUT /api/embed/access": {
        access: view("minted", credential).access,
        token: "hqgw_v1_secret",
      },
    });
    render(<CustomerAccess canManage />);
    const minted = await screen.findByRole("radio", { name: /Tokens from your server/ });
    // The recommended one first; how each works is in the docs, a link away.
    expect(within(minted.closest("label")!).getByText("Recommended")).toBeTruthy();
    expect(
      screen.getAllByRole("link", { name: "Learn more" }).map((link) => link.getAttribute("href")),
    ).toContain(
      "https://hypequery.com/docs/cloud/customer-access#choose-how-your-app-identifies-users",
    );
    await user.click(minted);
    await user.click(screen.getByRole("button", { name: "Create server key" }));
    expect(await screen.findByText("hqgw_v1_secret")).toBeTruthy();
    expect(screen.getByText(/hypequery can't show it again/)).toBeTruthy();
    // The server code waits in a dialog rather than filling the page.
    expect(screen.queryByText(/app\/api\/hypequery-token\/route\.ts/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Server code" }));
    expect(await screen.findByText(/app\/api\/hypequery-token\/route\.ts/)).toBeTruthy();
    const prompt = screen.getByText(/Add a server route that gives each signed-in user/);
    expect(prompt.textContent).not.toContain("hqgw_v1_secret");
    expect(prompt.textContent).toContain('"permissionSet": "all-datasets"');
  });

  it("proves it as a customer, and names a failure", async () => {
    const user = userEvent.setup();
    const results = [
      {
        ok: true,
        dataset: "orders",
        tenantId: "northwind",
        tenantFilter: "tenant_id = 'northwind'",
        rowCount: 3,
        origin: null,
        via: "minted",
        registered: false,
        noTenant: { status: 400, message: "A tenant is required for this dataset." },
      },
      {
        ok: false,
        failure: { code: "tenant-not-registered", tenantId: "contoso" },
        message: '"contoso" isn\'t registered, and this project only accepts registered customers.',
      },
    ];
    const calls = server({
      ...base("backend"),
      "POST /api/onboarding/access/prove": () => ({ result: results.shift() }),
    });
    render(<CustomerAccess canManage />);
    // Setup is already complete, so its steps start folded away.
    expect(await screen.findByText(/Customers are set up/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /Test tenant isolation/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Review setup" }));
    const step = screen.getByRole("heading", { name: /Test tenant isolation/ }).closest("section")!;
    // The first registered customer is filled in, so the test runs without typing.
    await waitFor(() =>
      expect((within(step).getByLabelText("Customer ID") as HTMLInputElement).value).toBe(
        "northwind",
      ),
    );
    await user.click(within(step).getByRole("button", { name: "Run test" }));
    expect(await within(step).findByText(/3 rows from orders for/)).toBeTruthy();
    expect(within(step).getByText("tenant_id = 'northwind'")).toBeTruthy();
    expect(within(step).getByText(/A call naming no customer was refused \(400\)/)).toBeTruthy();
    expect(calls.find((call) => call.key === "POST /api/onboarding/access/prove")?.body).toEqual({
      tenantId: "northwind",
      origin: null,
      permissionSetId: null,
      sampleToken: null,
    });

    await user.clear(within(step).getByLabelText("Customer ID"));
    await user.type(within(step).getByLabelText("Customer ID"), "contoso");
    await user.click(within(step).getByRole("button", { name: "Run test" }));
    expect((await within(step).findByRole("alert")).textContent).toContain(
      '"contoso" isn\'t registered',
    );
  });

  it("in Settings, tests isolation from a dialog and leaves new keys to Keys", async () => {
    const user = userEvent.setup();
    const credential = {
      id: "key-1",
      label: "Token minting (Customers)",
      tokenPrefix: "hqgw_v1_abc",
      active: true,
    };
    server({
      ...base("minted"),
      "GET /api/embed/access": view("minted", credential),
      "GET /api/embed/settings": {
        settings: {
          allowedOrigins: ["https://app.acme.com"],
          tenantRegistration: "automatic",
          revision: 1,
        },
      },
    });
    render(<CustomerAccess canManage layout="sections" />);
    expect(await screen.findByText(/Customers are set up/)).toBeTruthy();
    // No standing test step in Settings: it's a dialog beside the status.
    expect(screen.queryByRole("heading", { name: /Test tenant isolation/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Test isolation" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Test tenant isolation" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Run test" })).toBeTruthy();
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Review setup" }));
    expect(screen.getByRole("link", { name: "Manage it in Keys" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Create a new server key/ })).toBeNull();
    // The default is register on first sign-in; neither registration option is singled out.
    const listed = screen.getByRole("radio", { name: /Registered customers only/ });
    expect(within(listed.closest("label")!).queryByText("Recommended")).toBeNull();
  });

  it("opens and scrolls to a setup step named by the initial hash after loading", async () => {
    server(base("backend"));
    window.history.replaceState(null, "", "/settings/customers/setup#customer-access-step-3");
    render(<CustomerAccess canManage layout="sections" />);

    expect(await screen.findByText(/Customers are set up/)).toBeTruthy();
    expect(
      await screen.findByRole("heading", { name: /How customers are registered/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hide setup" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    await waitFor(() =>
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" }),
    );
  });

  it("is read-only for members who can't change it", async () => {
    server(base("jwt"));
    render(<CustomerAccess canManage={false} />);
    expect(await screen.findByText(/Ask an organisation owner or admin/)).toBeTruthy();
    // Setup is complete, so the steps are folded until asked for.
    fireEvent.click(await screen.findByRole("button", { name: "Review setup" }));
    expect(
      screen.getByRole("radio", { name: /Tokens from your server/ }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("offers to retry when it can't load", async () => {
    server({
      ...base(),
      "GET /api/embed/access": Response.json({ error: "Boom." }, { status: 500 }),
    });
    render(<CustomerAccess canManage />);
    expect((await screen.findByRole("alert")).textContent).toBe("Boom.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
