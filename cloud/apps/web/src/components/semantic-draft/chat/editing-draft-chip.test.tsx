import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EditingDraftChip } from "./editing-draft-chip";

describe("EditingDraftChip", () => {
  it("doesn't show the generated name before the first publish", () => {
    const html = renderToStaticMarkup(<EditingDraftChip name="keen-otter-70" firstPublish />);
    expect(html).not.toContain("keen-otter-70");
    expect(html).toContain(">Draft<");
  });
  it("names the draft once there is a live model", () => {
    const html = renderToStaticMarkup(<EditingDraftChip name="Revenue" firstPublish={false} />);
    expect(html).toContain("Editing");
    expect(html).toContain("Revenue");
  });
});
