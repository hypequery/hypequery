import { expect, it } from "vitest";
import { selectedOptions, toggleOption } from "./playground-input";

const EXAMPLE = JSON.stringify({ measures: ["revenue"], limit: 10 });

it("reads the options the input names, and none while it isn't valid JSON", () => {
  expect(selectedOptions('{"dimensions":["region",1],"measures":["revenue"]}')).toEqual({
    dimensions: ["region"],
    measures: ["revenue"],
  });
  expect(selectedOptions('{"dimensions":[')).toEqual({ dimensions: [], measures: [] });
  expect(selectedOptions("[]")).toEqual({ dimensions: [], measures: [] });
});

it("adds and removes an option, keeping the rest of the input", () => {
  const added = toggleOption('{"limit":5}', EXAMPLE, "dimensions", "region");
  expect(JSON.parse(added)).toEqual({ limit: 5, dimensions: ["region"] });
  expect(JSON.parse(toggleOption(added, EXAMPLE, "dimensions", "region"))).toEqual({
    limit: 5,
    dimensions: [],
  });
});

it("starts from the example when the input can't be read", () => {
  expect(JSON.parse(toggleOption("{", EXAMPLE, "measures", "orders"))).toEqual({
    measures: ["revenue", "orders"],
    limit: 10,
  });
});

it("keeps the example's own option when it is picked and the input can't be read", () => {
  for (const text of ["", "{"])
    expect(JSON.parse(toggleOption(text, EXAMPLE, "measures", "revenue"))).toEqual({
      measures: ["revenue"],
      limit: 10,
    });
});
