// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { FirstDeploymentProgress } from "./first-deployment-progress";

afterEach(cleanup);

describe("first deployment progress", () => {
  it("marks the step the page knows, e.g. Publish on Review & publish", () => {
    render(<FirstDeploymentProgress hasDatasets step={3} />);
    const current = document.querySelector('[aria-current="step"]');
    expect(current?.textContent).toContain("Publish");
    expect(current?.textContent).not.toMatch(/\bv\d+\b/);
    // Every earlier step shows as done, Review draft included.
    const steps = [...document.querySelectorAll("ol > li")].map((step) => step.textContent);
    expect(steps.slice(0, 3).every((text) => text?.startsWith("✓"))).toBe(true);
    expect(steps[3]).toContain("4");
    // Only Connect ClickHouse links anywhere.
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/onboarding/clickhouse",
    ]);
  });

  it("links Review draft to Review & publish once the draft is ready", () => {
    render(
      <FirstDeploymentProgress hasDatasets reviewHref="/datasets/review?draft=d1&from=chat" />,
    );
    expect(screen.getByRole("link", { name: "Review draft" }).getAttribute("href")).toBe(
      "/datasets/review?draft=d1&from=chat",
    );
    expect(screen.getByRole("link", { name: "Publish" }).getAttribute("href")).toBe(
      "/datasets/review?draft=d1&from=chat",
    );
  });

  it("leaves Review draft as plain text until the draft is ready", () => {
    render(<FirstDeploymentProgress hasDatasets />);
    expect(screen.queryByRole("link", { name: "Review draft" })).toBeNull();
  });
});
