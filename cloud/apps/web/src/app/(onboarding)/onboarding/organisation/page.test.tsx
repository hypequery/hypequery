// @vitest-environment jsdom
import { useSyncExternalStore } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Auth state the page reads, refetched like Better Auth does after setActive. */
const auth = vi.hoisted(() => {
  type State = {
    session: { data: unknown; isPending: boolean };
    organizations: {
      data: unknown;
      isPending: boolean;
      error?: { message: string };
      refetch?: () => void;
    };
  };
  let state: State = {
    session: { data: null, isPending: true },
    organizations: { data: undefined, isPending: true },
  };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: (next: Partial<State>) => {
      state = { ...state, ...next };
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setActive: vi.fn(),
    push: vi.fn(),
    track: vi.fn(),
  };
});

vi.mock("@/lib/client/auth-client", () => ({
  authClient: {
    useSession: () => useSyncExternalStore(auth.subscribe, () => auth.get().session),
    useListOrganizations: () =>
      useSyncExternalStore(auth.subscribe, () => auth.get().organizations),
    organization: { setActive: auth.setActive },
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: auth.push, replace: auth.push }),
}));
vi.mock("@/components/onboarding/funnel-tracker", () => ({ trackOnboarding: auth.track }));

import OrganisationOnboardingPage from "./page";

const signedIn = { session: { activeOrganizationId: null }, user: { id: "u1" } };
type Reply = { status?: number; body: unknown };
let taken: Set<string>;
let createReply: (body: { slug: string }) => Reply;
let projectReply: Reply;
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), "http://localhost");
  let reply: Reply;
  if (url.pathname === "/api/onboarding/slug") {
    const slug = url.searchParams.get("slug")!;
    reply = {
      body: taken.has(slug)
        ? { available: false, error: "That URL is taken." }
        : { available: true },
    };
  } else if (url.pathname === "/api/onboarding/workspace") {
    reply = createReply(JSON.parse(String(init?.body)));
  } else if (url.pathname === "/api/onboarding/deployment-target") {
    reply = projectReply;
  } else {
    reply = { status: 404, body: {} };
  }
  return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
});

const orgInput = () => screen.getByPlaceholderText("Acme Co") as HTMLInputElement;
const projectInput = () => screen.getByRole("textbox", { name: "Project" }) as HTMLInputElement;
const urlInput = () => screen.getByRole("textbox", { name: "URL" }) as HTMLInputElement;
const continueButton = () => screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement;

beforeEach(() => {
  taken = new Set();
  createReply = () => ({ body: { organizationId: "org1" } });
  projectReply = {
    body: {
      target: { project: { name: "Production", endpointSlug: "acme", currentRevision: null } },
    },
  };
  vi.stubGlobal("fetch", fetchMock);
  auth.setActive.mockResolvedValue({ error: null });
  auth.set({
    session: { data: signedIn, isPending: false },
    organizations: { data: [], isPending: false },
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("workspace step", () => {
  it("shows the skeleton only until the session and organisations first load", () => {
    auth.set({
      session: { data: null, isPending: true },
      organizations: { data: undefined, isPending: true },
    });
    render(<OrganisationOnboardingPage />);
    expect(screen.getByRole("status", { name: "Loading organisation" })).toBeTruthy();
    act(() =>
      auth.set({
        session: { data: signedIn, isPending: false },
        organizations: { data: [], isPending: false },
      }),
    );
    expect(screen.queryByRole("status", { name: "Loading organisation" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Create your workspace" })).toBeTruthy();
  });

  it("asks for the organisation, the project and the URL on one step", () => {
    render(<OrganisationOnboardingPage />);
    expect(orgInput()).toBeTruthy();
    expect(projectInput().value).toBe("Analytics");
    expect(urlInput().value).toBe("");
    expect(screen.getByText(".hypequery.app")).toBeTruthy();
    // The first step: nothing to go back to.
    expect(document.querySelector("[data-onboarding-back]")).toBeNull();
  });

  it("prefills the URL from the organisation name alone, not joined with the project", async () => {
    render(<OrganisationOnboardingPage />);
    await userEvent.type(orgInput(), "Acme Co");
    expect(urlInput().value).toBe("acme-co");
    await userEvent.clear(projectInput());
    await userEvent.type(projectInput(), "Production");
    expect(urlInput().value).toBe("acme-co");
    expect(await screen.findByText("Available")).toBeTruthy();
  });

  it("lets the member edit the URL in full, and stops following the name", async () => {
    render(<OrganisationOnboardingPage />);
    await userEvent.type(orgInput(), "Acme");
    await userEvent.clear(urlInput());
    await userEvent.type(urlInput(), "Data-Team");
    expect(urlInput().value).toBe("data-team");
    await userEvent.type(orgInput(), " Corp");
    expect(urlInput().value).toBe("data-team");
  });

  it("explains a malformed or reserved URL without asking the server", async () => {
    render(<OrganisationOnboardingPage />);
    await userEvent.type(orgInput(), "Acme");
    await userEvent.clear(urlInput());
    await userEvent.type(urlInput(), "ab");
    expect(await screen.findByText("Use at least 3 characters.")).toBeTruthy();
    await userEvent.clear(urlInput());
    await userEvent.type(urlInput(), "www");
    expect(await screen.findByText("That URL is reserved.")).toBeTruthy();
    await userEvent.clear(urlInput());
    await userEvent.type(urlInput(), "a--b");
    expect(
      await screen.findByText("Use lowercase letters, numbers and single hyphens."),
    ).toBeTruthy();
    expect(continueButton().disabled).toBe(true);
    const checked = fetchMock.mock.calls.map(([input]) => String(input));
    expect(checked.some((url) => url.includes("slug=www") || url.includes("slug=ab&"))).toBe(false);
  });

  it("checks availability once typing pauses and blocks a taken URL", async () => {
    taken.add("acme");
    render(<OrganisationOnboardingPage />);
    await userEvent.type(orgInput(), "Acme");
    expect(await screen.findByText("That URL is taken.")).toBeTruthy();
    expect(continueButton().disabled).toBe(true);
    const slugChecks = fetchMock.mock.calls.filter(([input]) =>
      String(input).startsWith("/api/onboarding/slug"),
    );
    // Debounced: one check for "acme", none for "a", "ac" or "acm".
    expect(slugChecks.map(([input]) => String(input))).toEqual(["/api/onboarding/slug?slug=acme"]);
  });

  it("creates the workspace in one request and moves on", async () => {
    render(<OrganisationOnboardingPage />);
    await userEvent.type(orgInput(), "Acme Feedback");
    await screen.findByText("Available");
    await userEvent.click(continueButton());

    await waitFor(() => expect(auth.push).toHaveBeenCalledWith("/onboarding/clickhouse"));
    const create = fetchMock.mock.calls.find(([input]) => input === "/api/onboarding/workspace");
    expect(JSON.parse(String(create![1]!.body))).toEqual({
      organisation: { name: "Acme Feedback" },
      project: { name: "Analytics" },
      slug: "acme-feedback",
    });
    expect(auth.setActive).toHaveBeenCalledWith({ organizationId: "org1" });
    expect(auth.track).toHaveBeenCalledWith({ step: "organisation", event: "completed" });
    expect(auth.track).toHaveBeenCalledWith({ step: "project", event: "completed" });
  });

  it("shows a URL taken since the check inline, and lets the member pick another", async () => {
    createReply = ({ slug }) =>
      slug === "acme"
        ? { status: 409, body: { error: "That URL is taken.", field: "slug" } }
        : { body: { organizationId: "org1" } };
    render(<OrganisationOnboardingPage />);
    await userEvent.type(orgInput(), "Acme");
    await screen.findByText("Available");
    await userEvent.click(continueButton());

    expect(await screen.findByText("That URL is taken.")).toBeTruthy();
    expect(continueButton().disabled).toBe(true);
    expect(auth.push).not.toHaveBeenCalled();

    await userEvent.type(urlInput(), "-data");
    await screen.findByText("Available");
    await userEvent.click(continueButton());
    await waitFor(() => expect(auth.push).toHaveBeenCalledWith("/onboarding/clickhouse"));
  });

  it("lets the member try again after a failed create", async () => {
    createReply = () => ({ status: 500, body: { error: "Could not create the organisation." } });
    render(<OrganisationOnboardingPage />);
    await userEvent.type(orgInput(), "Acme");
    await screen.findByText("Available");
    await userEvent.click(continueButton());
    expect(await screen.findByText("Could not create the organisation.")).toBeTruthy();
    expect(orgInput().disabled).toBe(false);
  });

  it("shows an existing workspace's details without rewriting its URL", async () => {
    auth.set({
      session: {
        data: { ...signedIn, session: { activeOrganizationId: "org1" } },
        isPending: false,
      },
      organizations: { data: [{ id: "org1", name: "Acme", slug: "acme" }], isPending: false },
    });
    render(<OrganisationOnboardingPage />);
    expect(await screen.findByRole("heading", { name: "Workspace details" })).toBeTruthy();
    expect(projectInput().value).toBe("Production");
    expect(urlInput().value).toBe("acme");
    await userEvent.type(orgInput(), " Corp");
    expect(urlInput().value).toBe("acme");
  });

  it("shows no availability check for the project's own URL, and goes on to step 2", async () => {
    auth.set({
      session: {
        data: { ...signedIn, session: { activeOrganizationId: "org1" } },
        isPending: false,
      },
      organizations: { data: [{ id: "org1", name: "Acme", slug: "acme" }], isPending: false },
    });
    render(<OrganisationOnboardingPage />);
    expect(await screen.findByRole("heading", { name: "Workspace details" })).toBeTruthy();
    expect(urlInput().value).toBe("acme");
    expect(screen.queryByText("Checking…")).toBeNull();
    expect(screen.queryByText("Available")).toBeNull();
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).startsWith("/api/onboarding/slug")),
    ).toBe(false);
    await waitFor(() => expect(continueButton().disabled).toBe(false));
    await userEvent.click(continueButton());
    // "Step 1 of 2" holds: an existing workspace still sees its data step.
    await waitFor(() => expect(auth.push).toHaveBeenCalledWith("/onboarding/clickhouse"));
  });

  const acme = { id: "org1", name: "Acme", slug: "acme" };
  const activeAcme = {
    session: {
      data: { ...signedIn, session: { activeOrganizationId: "org1" } },
      isPending: false,
    },
    organizations: { data: [acme], isPending: false },
  };

  it("shows a failed project load with a retry, not a form that would replace the project", async () => {
    auth.set(activeAcme);
    const loaded = projectReply;
    projectReply = { status: 500, body: { error: "Could not load the project." } };
    render(<OrganisationOnboardingPage />);
    expect(await screen.findByText("Could not load the project.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    projectReply = loaded;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Workspace details" })).toBeTruthy();
    expect(projectInput().value).toBe("Production");
  });

  it("opens the first organisation when none is active, and can retry when that fails", async () => {
    auth.set({ organizations: { data: [acme], isPending: false } });
    auth.setActive.mockResolvedValueOnce({ error: { message: "Could not open Acme." } });
    render(<OrganisationOnboardingPage />);
    expect(await screen.findByText("Could not open Acme.")).toBeTruthy();
    expect(auth.setActive).toHaveBeenCalledTimes(1);
    auth.setActive.mockImplementationOnce(async () => {
      auth.set(activeAcme);
      return { error: null };
    });
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Workspace details" })).toBeTruthy();
    expect(orgInput().value).toBe("Acme");
  });

  it("doesn't offer a new workspace when the organisations could not be listed", async () => {
    const refetch = vi.fn();
    auth.set({
      organizations: {
        data: undefined,
        isPending: false,
        error: { message: "Could not list organisations." },
        refetch,
      },
    });
    render(<OrganisationOnboardingPage />);
    expect(await screen.findByText("Could not list organisations.")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  it("returns a CLI device sign-in to its approval once the workspace exists", async () => {
    window.history.replaceState(null, "", "/onboarding/organisation?cli_device=bcdf-ghjk");
    render(<OrganisationOnboardingPage />);
    await userEvent.type(orgInput(), "Acme");
    await screen.findByText("Available");
    await userEvent.click(continueButton());

    await waitFor(() => expect(auth.push).toHaveBeenCalledWith("/cli/device?code=BCDF-GHJK"));
    window.history.replaceState(null, "", "/");
  });

  it("ignores a cli_device value that isn't a user code", async () => {
    window.history.replaceState(null, "", "/onboarding/organisation?cli_device=//evil.example");
    render(<OrganisationOnboardingPage />);
    await userEvent.type(orgInput(), "Acme");
    await screen.findByText("Available");
    await userEvent.click(continueButton());

    await waitFor(() => expect(auth.push).toHaveBeenCalledWith("/onboarding/clickhouse"));
    window.history.replaceState(null, "", "/");
  });
});
