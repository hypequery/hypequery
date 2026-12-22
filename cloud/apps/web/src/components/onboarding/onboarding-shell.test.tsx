import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ usePathname: () => "/onboarding/organisation" }));
vi.mock("@/lib/client/auth-client", () => ({ authClient: {} }));

import { TRIAL_EXTENSION_URL } from "@/lib/billing/plan-limits";
import { OnboardingShell } from "./onboarding-shell";

describe("onboarding shell", () => {
  it("offers a call with the founders on every setup step, in a new tab", () => {
    const html = renderToStaticMarkup(
      <OnboardingShell founderCall>
        <p>step</p>
      </OnboardingShell>,
    );
    expect(html).toContain(`href="${TRIAL_EXTENSION_URL}"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain("Book a call");
    expect(html).toContain("Step 1 of");
  });

  it("offers no call on a self-hosted instance", () => {
    const html = renderToStaticMarkup(
      <OnboardingShell founderCall={false}>
        <p>step</p>
      </OnboardingShell>,
    );
    expect(html).not.toContain("Book a call");
    expect(html).toContain("Step 1 of");
  });
});
