import { describe, expect, it } from "vitest";

import { PLAN_LIMIT_CODES, planLimitDocsUrl } from "@/lib/billing/plan-limits";
import { REFUSAL_REASONS, refusalDocsUrl } from "@/lib/request-logs/access-refusals";
import { errorDocs } from "./error-docs";
import { ERROR_DOCS_BASE, OPERATION_ERRORS, errorDocsUrl } from "./errors";

const keys = <T extends object>(value: T) => Object.keys(value) as (keyof T)[];

describe("the error reference", () => {
  const page = errorDocs();
  const headings = [...page.matchAll(/^### (.+)$/gm)].map((match) => match[1]);

  it("matches the committed page (update with vitest -u and review the diff)", async () => {
    await expect(page).toMatchFileSnapshot("../../../../../../website-next/docs/errors.mdx");
  });

  it("has one entry for every docsUrl the app sends", () => {
    const sent = new Set([
      ...keys(OPERATION_ERRORS).map(errorDocsUrl),
      ...keys(REFUSAL_REASONS).map(refusalDocsUrl),
      ...Object.values(PLAN_LIMIT_CODES).map(planLimitDocsUrl),
    ]);
    expect(new Set(headings.map((heading) => `${ERROR_DOCS_BASE}/${heading}`))).toEqual(sent);
    expect(headings).toHaveLength(sent.size);
  });
});
