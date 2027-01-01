// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { DEFAULT_DASHBOARD_THEME, type DashboardTheme } from "@/lib/dashboards/theme";

const saveDashboardTheme = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/dashboards/client", () => ({ saveDashboardTheme }));
import { DashboardThemeSettings } from "./dashboard-theme-settings";

const theme: DashboardTheme = { ...DEFAULT_DASHBOARD_THEME, palette: "monochrome", revision: 2 };
const checked = (name: string) => screen.getByRole("radio", { checked: true, name });
const save = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;

beforeEach(() => {
  saveDashboardTheme.mockReset();
  refresh.mockReset();
});
afterEach(cleanup);

describe("dashboard theme settings", () => {
  it("saves a palette for every dashboard", async () => {
    saveDashboardTheme.mockResolvedValue({
      ok: true,
      value: { ...theme, palette: "sunset", revision: 3 },
    });
    render(<DashboardThemeSettings theme={theme} canManage />);
    expect(checked("Monochrome")).toBeTruthy();
    expect(save().disabled).toBe(true);
    await userEvent.click(screen.getByRole("radio", { name: "Sunset" }));
    await userEvent.click(save());
    expect(saveDashboardTheme).toHaveBeenCalledWith({ palette: "sunset", custom: null }, 2);
    expect(toast.success).toHaveBeenCalledWith("Theme saved");
    expect(screen.queryByRole("status")).toBeNull();
    expect(refresh).toHaveBeenCalled();
    expect(save().disabled).toBe(true);
  });

  it("makes a palette the member's own when a colour of it changes", async () => {
    saveDashboardTheme.mockResolvedValue({ ok: false, status: 409, message: "Stale." });
    render(<DashboardThemeSettings theme={theme} canManage />);
    const first = screen.getByLabelText("Light colour 1") as HTMLInputElement;
    expect(first.value).toBe("#1e2160");
    fireEvent.change(first, { target: { value: "#112233" } });
    expect(checked("Custom")).toBeTruthy();
    await userEvent.click(save());
    const [sent] = saveDashboardTheme.mock.calls[0]!;
    expect(sent.palette).toBe("custom");
    // The rest of the palette stays.
    expect(sent.custom.light.slice(0, 2)).toEqual(["#112233", "#3a3f8c"]);
    expect((await screen.findByRole("alert")).textContent).toContain("Stale.");
  });

  it("only shows it to roles that can't change it", () => {
    render(<DashboardThemeSettings theme={theme} canManage={false} />);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByLabelText("Light colour 1")).toBeNull();
    expect((screen.getByRole("radio", { name: "Ocean" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
