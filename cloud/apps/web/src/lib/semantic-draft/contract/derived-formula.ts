import { compilePortableSqlExpression } from "@hypequery/datasets";
import type { ProtocolExpression, ProtocolIdentifier } from "@hypequery/protocol";

export type CompiledFormula =
  | {
      readonly ok: true;
      readonly expression: ProtocolExpression;
      readonly uses: readonly { alias: ProtocolIdentifier; measure: ProtocolIdentifier }[];
    }
  | { readonly ok: false; readonly issues: readonly string[] };

/**
 * A derived measure's formula, compiled with Core's published parser. The Data
 * Model table and the assistant both go through here, so a formula one of them
 * accepts the other accepts too. No SQL is executed.
 */
export function compileDerivedFormula(formula: string): CompiledFormula {
  const compiled = compilePortableSqlExpression(formula);
  if (!compiled.portable)
    return {
      ok: false,
      issues: compiled.issues.map((issue) => `${issue.message} (character ${issue.start + 1})`),
    };
  return {
    ok: true,
    expression: compiled.expression,
    uses: compiled.dependencies.map((name) => ({
      alias: name as ProtocolIdentifier,
      measure: name as ProtocolIdentifier,
    })),
  };
}
