import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { onboardingHeading } from "./clickhouse-onboarding";

describe("the add-data step", () => {
  it("offers a choice between connecting and uploading", () => {
    const heading = onboardingHeading("choose");
    expect(heading.title).toBe("Add your data");
    expect(heading.description).toBeUndefined();
  });

  it("names the picked option", () => {
    expect(onboardingHeading("upload").title).toBe("Upload CSV files");
    expect(onboardingHeading("connect").title).toBe("Connect ClickHouse");
  });
});
