import { describe, expect, it, vi } from "vitest";

const joins = vi.hoisted(() => ({ pending: [] as unknown[] }));
vi.mock("@/components/semantic-draft/checks/join-candidates", () => ({
  pendingJoins: () => joins.pending,
}));

import { setupStepOf } from "./setup-step";

const finding = {
  id: "f",
  kind: "internal-rows",
  table: "users",
  measures: [],
  summary: "",
  effect: "",
  ask: { question: "?", options: ["A", "B"], recommended: "A" },
  addressed: false,
};
const model = (numberFindings: unknown[] = [], datasets = 1) =>
  ({
    state: { draft: { datasets: Array.from({ length: datasets }, () => ({})) }, numberFindings },
  }) as never;

describe("setup shows one card at a time", () => {
  it("shows nothing while the assistant asks or before any dataset", () => {
    expect(setupStepOf(model([finding]), true)).toBe("none");
    expect(setupStepOf(model([], 0), false)).toBe("none");
  });
  it("moves on from findings the member skipped", () => {
    expect(setupStepOf(model([finding]), false, new Set(["f"]))).toBe("end");
    const other = { ...finding, id: "g" };
    expect(setupStepOf(model([finding, other]), false, new Set(["f"]))).toBe("worth-knowing");
  });
  it("asks about joins, then what changes a number, then ends", () => {
    joins.pending = [{}];
    expect(setupStepOf(model([finding]), false)).toBe("joins");
    joins.pending = [];
    expect(setupStepOf(model([finding]), false)).toBe("worth-knowing");
    expect(setupStepOf(model([{ ...finding, addressed: true }]), false)).toBe("end");
  });
});
