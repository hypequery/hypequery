// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/lib/client/browser-state", () => ({ useWindowOrigin: () => "https://cloud.example" }));
vi.mock("@/components/ui/copyable-code-block", () => ({
  CopyableCodeBlock: ({ code }: { code: string }) => <pre data-testid="workflow">{code}</pre>,
}));
import { GitHubActionsSetup } from "./github-actions-setup";
afterEach(cleanup);
it("regenerates a copyable workflow from repository settings and blocks invalid paths", () => {
  render(<GitHubActionsSetup target={{ project: "acme:analytics" }} />);
  fireEvent.change(screen.getByLabelText("Source directory"), {
    target: { value: "packages/analytics" },
  });
  fireEvent.change(screen.getByLabelText("Entrypoint"), { target: { value: "src/cloud.ts" } });
  fireEvent.change(screen.getByLabelText("Deploy branch"), {
    target: { value: "release/production" },
  });
  const workflow = screen.getByTestId("workflow").textContent;
  expect(workflow).toContain('working-directory: "packages/analytics"');
  expect(workflow).toContain("deploy 'src/cloud.ts'");
  expect(workflow).toContain('- "release/production"');
  expect(workflow).toContain('environment: "production"');
  expect(workflow).toContain("--environment 'production'");
  expect(screen.getByText(/create a GitHub environment named/).textContent).toContain(
    "named production and add the key as HYPEQUERY_API_TOKEN",
  );
  fireEvent.change(screen.getByLabelText("Install directory"), { target: { value: "../outside" } });
  expect(screen.getByRole("alert").textContent).toContain("relative repository path");
  expect(screen.queryByTestId("workflow")).toBeNull();
});
