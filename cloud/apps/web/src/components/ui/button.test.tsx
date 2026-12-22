import { renderToStaticMarkup } from "react-dom/server";
import { RiAddLine as Plus } from "@remixicon/react";
import { describe, expect, it } from "vitest";
import { Button, IconButton } from "./button";

describe("IconButton", () => {
  it("uses tooltip text as its accessible name, including explicit undefined labels", () => {
    const html = renderToStaticMarkup(
      <IconButton tooltip="Add dataset" aria-label={undefined}>
        <Plus />
      </IconButton>,
    );
    expect(html).toContain('aria-label="Add dataset"');
    expect(html).not.toContain("title=");
  });
  it("keeps disabled actions inactive and their tooltip target keyboard-focusable", () => {
    const html = renderToStaticMarkup(
      <IconButton
        tooltip="Editing is coming soon"
        aria-label="Edit revenue"
        disabled
        title="Old native title"
      >
        <Plus />
      </IconButton>,
    );
    expect(html).toContain('role="group"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-label="Edit revenue"');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain("Old native title");
  });
});

describe("Button", () => {
  it("keeps its label beside the spinner while loading, never a bare loader", () => {
    const html = renderToStaticMarkup(<Button loading>Check again</Button>);
    expect(html).toContain("Check again");
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("disabled");
    expect(
      renderToStaticMarkup(
        <Button loading loadingText="Saving…">
          Save
        </Button>,
      ),
    ).toContain("Saving…");
  });
});
