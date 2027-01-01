// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { TooltipProvider } from "@/components/ui/tooltip";
import { licenseWarning } from "@/lib/entitlements/license";
import { LicenseBanner } from "./license-banner";

afterEach(cleanup);

const license = { id: "lic_test", lastDay: "2027-12-31", featuresLastDay: "2028-01-14" };

it("warns only when a licence ends soon or is in its grace period", () => {
  expect(licenseWarning(null)).toBeNull();
  expect(licenseWarning({ ...license, status: "active" })).toBeNull();
  expect(licenseWarning({ ...license, status: "expired" })).toBeNull();
  expect(licenseWarning({ ...license, status: "ending" })?.status).toBe("ending");
  expect(licenseWarning({ ...license, status: "grace" })?.status).toBe("grace");
});

it("says when features turn off, links to the licence, and can be dismissed", async () => {
  render(
    <TooltipProvider>
      <LicenseBanner license={{ ...license, status: "grace" }} />
    </TooltipProvider>,
  );
  expect(screen.getByRole("status").textContent).toContain(
    "ended on 31 December 2027. Enterprise features turn off after 14 January 2028",
  );
  expect(screen.getByRole("link", { name: "View licence" }).getAttribute("href")).toBe(
    "/settings/licence",
  );
  await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("status")).toBeNull();
});
