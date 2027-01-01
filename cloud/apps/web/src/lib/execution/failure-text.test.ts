import { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import { failureText } from "./failure-text";

describe("failureText", () => {
  it("never says semantic query, whichever of the protocol's sentences it is given", () => {
    const texts = Object.values(PROTOCOL_SEMANTIC_FAILURE_MESSAGES).map((message) =>
      failureText({ message }),
    );
    expect(texts).toContain("The query is invalid.");
    expect(texts.join(" ")).not.toMatch(/semantic/i);
  });

  it("keeps a message of its own", () => {
    expect(failureText({ message: "There is no field named x." })).toBe(
      "There is no field named x.",
    );
  });
});
