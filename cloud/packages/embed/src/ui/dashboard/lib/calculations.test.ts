import { describe, expect, it } from "vitest";
import { describeCalculation } from "../../describe-query";
import {
  calculationColumns,
  calculationLabels,
  changeColumns,
  heldCalculations,
  type QueryCalculation,
} from "./calculations";
import { transformFormats, transformQueryShape } from "./transforms";

/*
 * `total` and `nested` (RFC 0026 amendment, RFC 0032): their columns,
 * labels and words, and when they still hold as a tile's selection changes.
 */

const label = (name: string) =>
  ({ units: "Units", revenue: "Revenue", product: "Product", region: "Region", day: "Day" })[
    name as "units"
  ] ?? name;

const total: QueryCalculation = {
  name: "units_total",
  total: { measure: "units", of: ["product"] },
};
const grand: QueryCalculation = { name: "units_all", total: { measure: "units" } };
const nested: QueryCalculation = {
  name: "units_per_product",
  nested: { measure: "units", grain: ["product"], then: "avg" },
};

describe("total and nested calculations", () => {
  it("add one column each, in the measure's unit, as Core's meta.calculations names them", () => {
    expect(calculationColumns([total, nested])).toEqual([
      { name: "units_total", kind: "total", calculation: "units_total", measure: "units" },
      {
        name: "units_per_product",
        kind: "nested",
        calculation: "units_per_product",
        measure: "units",
      },
    ]);
    // Neither is a change, and both read as their measure and draw beside it.
    expect([...changeColumns([total, nested])]).toEqual([]);
    const query = { measures: ["units"], calculations: [total, nested] };
    expect(transformFormats(query, { units: { kind: "number", decimals: 0 } })).toEqual({
      units_total: { kind: "number", decimals: 0 },
      units_per_product: { kind: "number", decimals: 0 },
    });
    expect(transformQueryShape(query).measures).toEqual([
      "units",
      "units_total",
      "units_per_product",
    ]);
  });

  it("read in words, as a chip and as the answer describes them", () => {
    const max: QueryCalculation = {
      name: "peak",
      nested: { measure: "revenue", grain: ["region", "day"], then: "max" },
    };
    expect(
      calculationLabels(
        {
          by: "month",
          calculations: [
            total,
            grand,
            nested,
            max,
            { name: "monthly", total: { measure: "units", of: ["period", "region"] } },
          ],
        },
        label,
      ),
    ).toEqual({
      units_total: "Units (total per Product)",
      units_all: "Units (grand total)",
      units_per_product: "Units: average per Product",
      peak: "Revenue: highest per Region, Day",
      monthly: "Units (total per month, Region)",
    });
    expect([total, grand, nested].map(describeCalculation)).toEqual([
      "units_total: total units for each product, on every row",
      "units_all: grand total units, on every row",
      "units_per_product: average of units per product",
    ]);
  });

  describe("as the selection changes", () => {
    it("keeps a total while its measure is picked, on the groups still picked", () => {
      const monthly: QueryCalculation = {
        name: "t",
        total: { measure: "units", of: ["period", "product"] },
      };
      expect(heldCalculations([monthly], { measures: ["units"], dimensions: ["product"] })).toEqual(
        [{ name: "t", total: { measure: "units", of: ["product"] } }],
      );
      expect(
        heldCalculations([monthly], { measures: ["units"], dimensions: [], by: "month" }),
      ).toEqual([{ name: "t", total: { measure: "units", of: ["period"] } }]);
      expect(heldCalculations([grand], { measures: ["units"] })).toEqual([grand]);
      expect(heldCalculations([total], { measures: ["revenue"] })).toEqual([]);
    });

    it("keeps a per-group value on any measure, its grain unpicked", () => {
      // Core reads any published measure for it, selected or not, and the grain
      // is the inner grouping: neither needs picking.
      expect(heldCalculations([nested], { measures: ["revenue"], dimensions: [] })).toEqual([
        nested,
      ]);
    });

    it("drops a per-group value reading a column no longer made, or one Core won't regroup", () => {
      const prior: QueryCalculation = {
        name: "units_prior",
        shift: { measure: "units", amount: 1, unit: "month" },
      };
      const ofPrior: QueryCalculation = {
        name: "n",
        nested: { measure: "units_prior", grain: ["product"], then: "sum" },
      };
      // The shift waits for a grain, so the column isn't made.
      expect(heldCalculations([prior, ofPrior], { measures: ["units"] })).toEqual([]);
      // With one, Core still won't regroup a shift's column: only a filter's or a formula's.
      expect(heldCalculations([prior, ofPrior], { measures: ["units"], by: "month" })).toEqual([
        prior,
      ]);
      const perOrder: QueryCalculation = {
        name: "per_order",
        formula: { op: "divide", args: ["revenue", "units"] },
      };
      const ofFormula: QueryCalculation = {
        name: "n",
        nested: { measure: "per_order", grain: ["product"], then: "avg" },
      };
      expect(heldCalculations([perOrder, ofFormula], { measures: ["revenue", "units"] })).toEqual([
        perOrder,
        ofFormula,
      ]);
      expect(heldCalculations([perOrder, ofFormula], { measures: ["revenue"] })).toEqual([]);
    });
  });
});
