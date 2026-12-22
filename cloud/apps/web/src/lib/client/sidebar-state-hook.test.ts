import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  values: new Map<string, string>(),
  effects: [] as (() => void)[],
  hydrating: false,
  write: vi.fn(),
}));
vi.mock("react", () => ({ useEffect: (effect: () => void) => mocks.effects.push(effect) }));
vi.mock("@/lib/client/browser-state", () => ({
  useLocalStorageItem: (key: string) => (mocks.hydrating ? null : (mocks.values.get(key) ?? null)),
  setLocalStorageItem: (key: string, value: string) => {
    mocks.write(key, value);
    mocks.values.set(key, value);
  },
}));
import { SIDEBAR_COLLAPSED_KEY, useSidebarState } from "./sidebar-state";
describe("sidebar state persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.values.clear();
    mocks.effects.length = 0;
    mocks.hydrating = false;
    vi.stubGlobal("window", {
      localStorage: { getItem: (key: string) => mocks.values.get(key) ?? null },
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  it("does not overwrite persisted collapse with the server hydration default", () => {
    mocks.values.set(SIDEBAR_COLLAPSED_KEY, "true");
    mocks.hydrating = true;
    expect(useSidebarState("model-width").collapsed).toBe(false);
    mocks.effects.forEach((effect) => effect());
    expect(mocks.write).not.toHaveBeenCalled();
    mocks.hydrating = false;
    expect(useSidebarState("model-width").collapsed).toBe(true);
  });
  it("migrates actual legacy storage instead of the hydration snapshot", () => {
    mocks.values.set("model-width", "28");
    mocks.values.set("model-width:expanded", "320");
    mocks.hydrating = true;
    useSidebarState("model-width");
    mocks.effects.forEach((effect) => effect());
    expect(mocks.values.get(SIDEBAR_COLLAPSED_KEY)).toBe("true");
    mocks.hydrating = false;
    const state = useSidebarState("model-width");
    expect(state.width).toBe(0);
    expect(state.expandedWidth).toBe(320);
  });
  it("shares collapse across pages, keeping resizing and restoration independent", () => {
    mocks.values.set("model-width", "300");
    mocks.values.set("settings-width", "180");
    useSidebarState("model-width").toggle();
    expect(useSidebarState("settings-width").collapsed).toBe(true);
    useSidebarState("settings-width").setCollapsed(false);
    expect(useSidebarState("model-width").width).toBe(300);
    useSidebarState("settings-width").setWidth(260);
    expect(useSidebarState("settings-width").width).toBe(260);
    expect(useSidebarState("model-width").width).toBe(300);
    useSidebarState("settings-width").setWidth(0);
    expect(useSidebarState("model-width").collapsed).toBe(true);
    useSidebarState("model-width").toggle();
    expect(useSidebarState("settings-width").width).toBe(260);
  });
});
