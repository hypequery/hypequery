// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { iconSources, type EmbedIcon } from "../theme";
import { AssistantIconContext, AssistantMark } from "./assistant-mark";
import { AssistantAvatar } from "./conversation";

afterEach(cleanup);

const LIGHT = "https://app.acme.com/mark-light.svg";
const DARK = "https://app.acme.com/mark-dark.svg";
const DATA = "data:image/svg+xml;base64,PHN2Zy8+";

function mark(icon: EmbedIcon | undefined, working = false) {
  return render(
    <AssistantIconContext.Provider value={icon}>
      <AssistantMark working={working} className="h-6" />
    </AssistantIconContext.Provider>,
  ).container;
}

describe("iconSources", () => {
  it("accepts https and data: image URLs, alone or as a light/dark pair", () => {
    expect(iconSources(LIGHT)).toEqual({ light: LIGHT, dark: LIGHT });
    expect(iconSources(DATA)).toEqual({ light: DATA, dark: DATA });
    expect(iconSources({ light: LIGHT, dark: DARK })).toEqual({ light: LIGHT, dark: DARK });
    expect(iconSources("http://localhost:3100/mark.png")).not.toBeNull();
    expect(iconSources("none")).toBe("none");
  });

  it("falls back to hypequery's mark for anything else", () => {
    for (const icon of [
      undefined,
      "",
      "javascript:alert(1)",
      "http://app.acme.com/mark.png",
      "data:text/html,<script>alert(1)</script>",
      "/mark.png",
      { light: LIGHT },
      { light: LIGHT, dark: "javascript:alert(1)" },
      42,
    ]) {
      expect(iconSources(icon), JSON.stringify(icon)).toBeNull();
    }
  });
});

describe("AssistantMark", () => {
  it("draws hypequery's mark when the host sets no icon", () => {
    const container = mark(undefined);
    expect(container.querySelector("svg")).not.toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });

  it("draws one decorative image for a single icon, pulsing while working", () => {
    const images = mark(LIGHT, true).querySelectorAll("img");
    expect(images).toHaveLength(1);
    expect(images[0]!.getAttribute("src")).toBe(LIGHT);
    expect(images[0]!.getAttribute("alt")).toBe("");
    expect(images[0]!.className).toContain("animate-pulse");
    expect(images[0]!.className).toContain("motion-reduce:animate-none");
  });

  it("switches a light/dark pair with the color scheme in CSS", () => {
    const container = mark({ light: LIGHT, dark: DARK });
    const light = container.querySelector("[data-scheme-icon=light]")!;
    const dark = container.querySelector("[data-scheme-icon=dark]")!;
    expect(light.getAttribute("src")).toBe(LIGHT);
    expect(dark.getAttribute("src")).toBe(DARK);
    expect(light.parentElement!.className).toContain("dark:hidden");
    expect(dark.parentElement!.className).toContain("hidden dark:contents");
  });

  it("falls back to hypequery's mark when the image fails to load", () => {
    const container = mark(LIGHT);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it('draws nothing, not even the reply avatar\'s space, for "none"', () => {
    expect(mark("none").innerHTML).toBe("");
    const { container } = render(
      <AssistantIconContext.Provider value="none">
        <AssistantAvatar working />
      </AssistantIconContext.Provider>,
    );
    expect(container.innerHTML).toBe("");
  });
});
