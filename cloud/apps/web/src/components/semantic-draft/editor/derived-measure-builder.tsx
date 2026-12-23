"use client";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  FORMULA_OPERATIONS,
  formulaText,
  formulaDepth,
  newFormulaNode,
  operationOf,
  type FormulaNode,
  type FormulaOperation,
} from "@/lib/semantic-draft/contract/formula-builder";
type MeasureChoice = { name: string; label: string };
export function DerivedMeasureBuilder({
  node,
  invalid = false,
  inputRef,
  describedBy,
  measures,
  disabled,
  checking,
  formula,
  onChange,
}: {
  node: FormulaNode | null;
  invalid?: boolean;
  inputRef?: React.Ref<HTMLButtonElement>;
  describedBy?: string;
  measures: MeasureChoice[];
  disabled: boolean;
  checking: boolean;
  formula: string;
  onChange: (node: FormulaNode) => void;
}) {
  return (
    <div role="group" className="space-y-2" aria-label="Derived measure builder">
      {node ? (
        <FormulaField
          node={node}
          measures={measures}
          disabled={disabled}
          onChange={onChange}
          path="Calculation"
          depth={0}
          invalid={invalid}
          inputRef={inputRef}
          describedBy={describedBy}
        />
      ) : (
        <div className="space-y-2">
          {checking ? (
            <div
              role="status"
              aria-label="Loading calculation"
              aria-busy="true"
              className="space-y-2"
            >
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-2/3" />
            </div>
          ) : (
            <p className="text-base text-text-dim">
              This expression cannot be edited with the measure builder. Its saved definition is
              preserved until you replace it.
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            ref={inputRef}
            aria-describedby={describedBy}
            size="sm"
            disabled={disabled || checking}
            onClick={() => onChange(newFormulaNode("measure", measures[0]?.name ?? ""))}
          >
            Build a replacement
          </Button>
        </div>
      )}
      {!measures.length ? (
        <p className="text-base text-text-dim">
          Add another measure to this dataset to reference it in this calculation.
        </p>
      ) : null}
      <div className="rounded-md border border-border bg-bg px-3 py-2">
        <p className="mb-1 text-xs text-text-dim">Expression preview</p>
        <output aria-label="Generated expression" className="block break-words font-mono text-base">
          {node ? formulaText(node) || "Choose a measure or enter a number" : formula}
        </output>
      </div>
    </div>
  );
}
function FormulaField({
  node,
  measures,
  disabled,
  onChange,
  path,
  depth,
  invalid = false,
  inputRef,
  describedBy,
}: {
  node: FormulaNode;
  measures: MeasureChoice[];
  disabled: boolean;
  onChange: (node: FormulaNode) => void;
  path: string;
  depth: number;
  invalid?: boolean;
  inputRef?: React.Ref<HTMLButtonElement>;
  describedBy?: string;
}) {
  const operation = operationOf(node);
  const choices = FORMULA_OPERATIONS.filter(
    (item) =>
      depth + formulaDepth(node) < 8 ||
      item.value === "measure" ||
      item.value === "number" ||
      item.value === operation,
  );
  return (
    <div className="min-w-0 space-y-2 border-l border-border pl-2">
      <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2">
        <Select
          value={operation}
          disabled={disabled}
          onValueChange={(next) =>
            onChange(newFormulaNode(next as FormulaOperation, measures[0]?.name ?? "", node))
          }
        >
          <SelectTrigger
            ref={inputRef}
            aria-describedby={describedBy}
            aria-label={`${path} operation`}
            aria-invalid={invalid || undefined}
            className="h-8 w-full px-2 text-base aria-invalid:border-destructive"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {choices.map((choice) => (
              <SelectItem key={choice.value} value={choice.value}>
                {choice.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {node.kind === "measure" ? (
          <Select
            value={node.name || "__choose"}
            disabled={disabled}
            onValueChange={(name) => {
              if (name !== "__choose") onChange({ ...node, name });
            }}
          >
            <SelectTrigger
              aria-label={`${path} measure`}
              className="h-8 min-w-0 flex-1 px-2 text-base"
            >
              <SelectValue placeholder="Choose a measure" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__choose" disabled>
                Choose a measure
              </SelectItem>
              {node.name && !measures.some((measure) => measure.name === node.name) ? (
                <SelectItem value={node.name} disabled>
                  Unavailable: {node.name}
                </SelectItem>
              ) : null}
              {measures.map((measure) => (
                <SelectItem key={measure.name} value={measure.name}>
                  {measure.label ? `${measure.label} · ${measure.name}` : measure.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : node.kind === "number" ? (
          <Input
            aria-label={`${path} number`}
            inputMode="decimal"
            className="h-8 min-w-0 flex-1 px-2 text-base"
            value={node.text}
            disabled={disabled}
            onChange={(event) => onChange({ ...node, text: event.target.value })}
          />
        ) : null}
      </div>
      {node.kind === "binary" ? (
        <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-2">
          <FormulaField
            node={node.left}
            measures={measures}
            disabled={disabled}
            path={`${path} left`}
            depth={depth + 1}
            onChange={(left) => onChange({ ...node, left })}
          />
          <FormulaField
            node={node.right}
            measures={measures}
            disabled={disabled}
            path={`${path} right`}
            depth={depth + 1}
            onChange={(right) => onChange({ ...node, right })}
          />
        </div>
      ) : node.kind === "call" ? (
        <div className="grid min-w-0 gap-2">
          {(node.function === "round" && node.args.length === 1
            ? [...node.args, { kind: "number" as const, text: "0" }]
            : node.args
          ).map((arg, index, args) =>
            node.function === "round" && index === 1 ? (
              <div key={index} className="space-y-1">
                <p className="text-base text-text-dim">Decimal places</p>
                <Input
                  aria-label={`${path} decimals`}
                  inputMode="numeric"
                  className="h-8 px-2 text-base"
                  disabled={disabled}
                  value={arg.kind === "number" ? arg.text : ""}
                  onChange={(event) =>
                    onChange({
                      ...node,
                      args: args.map((value, i) =>
                        i === index ? { kind: "number", text: event.target.value } : value,
                      ),
                    })
                  }
                />
              </div>
            ) : (
              <FormulaField
                key={index}
                node={arg}
                measures={measures}
                disabled={disabled}
                path={`${path} ${node.function === "round" && index === 1 ? "decimals" : node.function === "coalesce" && index === 1 ? "fallback" : `input ${index + 1}`}`}
                depth={depth + 1}
                onChange={(next) =>
                  onChange({
                    ...node,
                    args: args.map((value, i) => (i === index ? next : value)),
                  })
                }
              />
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}
