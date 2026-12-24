import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DraftChatHeader } from "./draft-chat-header";
import type { DraftWorkingCopy } from "../use-draft-working-copy";

const page = vi.hoisted(() => ({ pathname: "/chat" }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => page.pathname,
}));
beforeEach(() => {
  page.pathname = "/chat";
});

describe("draft chat publishing navigation", () => {
  it("does not link to review with an empty model", () => {
    const model = {
      state: { deploymentDraftId: "draft", draft: { datasets: [] } },
      readOnly: false,
    } as unknown as DraftWorkingCopy;
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <DraftChatHeader model={model} staging={{ kind: "idle" }} />
      </TooltipProvider>,
    );
    expect(html).toContain("Review &amp; publish");
    expect(html).toContain("disabled");
    expect(html).not.toContain('href="/datasets/review');
  });
  it("links to review after a dataset is created", () => {
    const model = {
      state: { deploymentDraftId: "draft", draft: { datasets: [{}] } },
      readOnly: false,
    } as unknown as DraftWorkingCopy;
    const html = renderToStaticMarkup(<DraftChatHeader model={model} staging={{ kind: "idle" }} />);
    expect(html).toContain('href="/datasets/review?draft=draft&amp;from=chat"');
    // Beside the Data Model, review leads back there instead.
    page.pathname = "/datasets";
    expect(
      renderToStaticMarkup(<DraftChatHeader model={model} staging={{ kind: "idle" }} />),
    ).toContain('href="/datasets/review?draft=draft"');
  });
  it("does not link to review when the draft matches Production", () => {
    const contract = {
      datasets: [{ name: "orders", dimensions: [], measures: [], filters: [], relationships: [] }],
    };
    const model = {
      state: { deploymentDraftId: "draft", draft: contract, liveContract: contract },
      readOnly: false,
    } as unknown as DraftWorkingCopy;
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <DraftChatHeader model={model} staging={{ kind: "idle" }} />
      </TooltipProvider>,
    );
    expect(html).toContain("disabled");
    expect(html).toContain("No changes to review");
    expect(html).not.toContain('href="/datasets/review');
  });
});
