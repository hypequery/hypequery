import { describe, expect, it } from "vitest";
import { ORDERS, PAYROLL, publicDataset, release, VISITS } from "./dataset-access.fixture";
import { datasetAccessOverview } from "./limit-overview";
import { closedDatasets, datasetIdentity, limitReach, type DatasetLimit } from "./rules";

const before = release(PAYROLL, ORDERS, VISITS);
const limit: DatasetLimit = {
  id: "l1",
  name: "payroll",
  tables: ["hr.payroll"],
  known: before.datasets.map((dataset) => datasetIdentity(dataset as never)),
};
const closed = (...datasets: object[]) =>
  [...closedDatasets(release(...datasets), [limit])].filter((name) => name !== "payroll").sort();

describe("which datasets a limit closes", () => {
  it("closes its own, and nothing else", () => {
    expect([...closedDatasets(before, [limit])]).toEqual(["payroll"]);
    expect(limitReach(before, limit)).toEqual({ matched: ["payroll"], held: [], lost: false });
  });

  it("follows a rename by its table, and a move to another table by its name", () => {
    expect(closed(publicDataset("salaries", "hr.payroll"), ORDERS_ALONE, VISITS)).toEqual([
      "salaries",
    ]);
    expect(closed(publicDataset("payroll", "hr.payroll_v2"), VISITS)).toEqual([]);
  });

  it("closes a second dataset over the same table, however its database is written", () => {
    expect(closed(PAYROLL, publicDataset("copy", "payroll"))).toEqual(["copy"]);
    expect(closed(PAYROLL, publicDataset("other", "finance.payroll"))).toEqual([]);
  });

  it("holds every newer dataset when both the name and the table changed", () => {
    const reach = limitReach(
      release(publicDataset("salaries", "hr.wages"), ORDERS_ALONE, VISITS),
      limit,
    );
    expect(reach).toEqual({ matched: [], held: ["salaries"], lost: true });
    // One that was there all along can't be what it became.
    expect(closed(publicDataset("salaries", "hr.wages"), VISITS)).toEqual(["salaries"]);
  });

  it("isn't satisfied by a dataset that was already there over the same table", () => {
    const twin = publicDataset("twin", "hr.payroll");
    const whole = release(PAYROLL, twin, VISITS);
    const made = { ...limit, known: whole.datasets.map((d) => datasetIdentity(d as never)) };
    const reach = limitReach(release(twin, VISITS, publicDataset("salaries", "hr.wages")), made);
    expect(reach).toEqual({ matched: ["twin"], held: ["salaries"], lost: true });
  });

  it("finds it again when a rollback brings it back", () => {
    expect(limitReach(before, limit).lost).toBe(false);
    // And in a release from before it existed, everything unknown is held.
    expect(limitReach(release(VISITS), limit)).toEqual({ matched: [], held: [], lost: true });
  });

  it("needs every table a SQL dataset reads", () => {
    const sql = (name: string, dependencies: string[]) => ({ name, source: { dependencies } });
    const joined = { ...limit, name: "pay", tables: ["hr.payroll", "hr.people"], known: [] };
    const contract = {
      datasets: [
        sql("pay", ["hr.payroll", "hr.people"]),
        sql("wide", ["hr.payroll", "hr.people", "x.y"]),
        sql("part", ["hr.people"]),
      ],
    } as never;
    expect(limitReach(contract, joined).matched).toEqual(["pay", "wide"]);
  });
});

const ORDERS_ALONE = publicDataset("orders", "sales.orders");

describe("what Settings shows", () => {
  const managed = { ...limit, groups: [{ id: "g1", name: "Finance" }] };

  it("puts a limit beside its dataset, and says what shares its tables", () => {
    const { rows, missing } = datasetAccessOverview(
      release(PAYROLL, publicDataset("copy", "hr.payroll")),
      [managed],
    );
    expect(rows).toEqual([
      { dataset: "copy", sharesTablesWith: ["payroll"], heldFor: [] },
      {
        dataset: "payroll",
        limit: { id: "l1", name: "payroll", groups: managed.groups },
        sharesTablesWith: [],
        heldFor: [],
      },
    ]);
    expect(missing).toEqual([]);
  });

  it("reports a limit that lost its dataset, and what it holds", () => {
    const { rows, missing } = datasetAccessOverview(
      release(publicDataset("salaries", "hr.wages"), VISITS),
      [managed],
    );
    expect(rows.map((row) => [row.dataset, row.heldFor])).toEqual([
      ["salaries", ["payroll"]],
      ["visits", []],
    ]);
    expect(missing).toMatchObject([{ name: "payroll", lost: true, held: ["salaries"] }]);
  });

  it("shows every limit when nothing is published", () => {
    expect(datasetAccessOverview(undefined, [managed]).missing).toHaveLength(1);
  });
});
