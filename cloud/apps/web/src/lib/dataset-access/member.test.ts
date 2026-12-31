import { beforeEach, expect, it, vi } from "vitest";
import { ORDERS, PAYROLL, release, VISITS } from "./dataset-access.fixture";
import { limitsAgainst } from "./limits-against";
import { memberContract, memberDatasetAccess, NOT_A_MEMBER, seesEveryDataset } from "./member";
import { datasetIdentity } from "./rules";

const member = { projectId: "p1", userId: "u1" };
const deployment = release(PAYROLL, ORDERS, VISITS);
const active = {
  deployment,
  businessContext: { notes: "payroll is monthly" },
  releaseIdentity: "r",
};
const limited = () =>
  vi.mocked(limitsAgainst).mockResolvedValue([
    {
      id: "l1",
      name: "payroll",
      tables: ["hr.payroll"],
      known: deployment.datasets.map((dataset) => datasetIdentity(dataset as never)),
    },
  ]);

beforeEach(() => {
  vi.mocked(limitsAgainst).mockReset().mockResolvedValue([]);
});

it("changes nothing for a member no limit is against", async () => {
  expect(await memberDatasetAccess(member, deployment)).toEqual(NOT_A_MEMBER);
  expect(await memberContract(member, active)).toBe(active);
  expect(await seesEveryDataset("p1", "u1")).toBe(true);
});

it("leaves out what is closed, with the organisation's notes, which are prose about anything", async () => {
  limited();
  const open = (await memberContract(member, active))!;
  expect(open.limitedForMember).toBe(true);
  expect(JSON.stringify(open)).not.toContain("payroll");
  expect(open.releaseIdentity).toBe("r");
  expect(await seesEveryDataset("p1", "u1")).toBe(false);
});

it("reads the limits again each time, so leaving a group takes effect at once", async () => {
  expect((await memberDatasetAccess(member, deployment)).closed.size).toBe(0);
  limited();
  expect([...(await memberDatasetAccess(member, deployment)).closed]).toEqual(["payroll"]);
  expect(limitsAgainst).toHaveBeenCalledTimes(2);
});

it("still counts as limited when the dataset isn't in this release", async () => {
  limited();
  const access = await memberDatasetAccess(member, release(VISITS));
  expect(access.closed.has("payroll")).toBe(true);
  expect(access.visibility?.datasets).toEqual({ visits: { dimensions: "*", measures: "*" } });
});

it("won't judge a release that was already narrowed, where every limit would look lost", async () => {
  limited();
  const open = (await memberContract(member, active))!;
  await expect(memberDatasetAccess(member, open.deployment)).rejects.toThrow("whole release");
});
