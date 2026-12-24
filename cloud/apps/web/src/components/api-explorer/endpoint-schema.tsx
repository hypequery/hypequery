import { Button } from "@/components/ui/button";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import type { ProtocolSchema } from "@hypequery/protocol";
import { CopyButton } from "@/components/ui/copy-button";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { ApiSectionHeading } from "./api-explorer-shared";
import {
  datasetQueryCapabilities,
  schemaKindLabel,
  schemaToTypeScript,
} from "@/lib/api-explorer/model";
import type { CloudGatewayRegistryEndpoint } from "@/lib/endpoints/gateway-contract";

function schemaConstraints(schema: ProtocolSchema) {
  const values: string[] = [];
  if ("default" in schema && schema.default !== undefined) {
    values.push(`default ${JSON.stringify(schema.default)}`);
  }
  if (schema.kind === "string") {
    if (schema.minLength !== undefined) values.push(`min ${schema.minLength}`);
    if (schema.maxLength !== undefined) values.push(`max ${schema.maxLength}`);
  }
  if (schema.kind === "number" || schema.kind === "integer") {
    if (schema.minimum !== undefined) values.push(`≥ ${schema.minimum}`);
    if (schema.exclusiveMinimum !== undefined) values.push(`> ${schema.exclusiveMinimum}`);
    if (schema.maximum !== undefined) values.push(`≤ ${schema.maximum}`);
    if (schema.exclusiveMaximum !== undefined) values.push(`< ${schema.exclusiveMaximum}`);
  }
  if (schema.kind === "array") {
    if (schema.minItems !== undefined) values.push(`min ${schema.minItems} items`);
    if (schema.maxItems !== undefined) values.push(`max ${schema.maxItems} items`);
  }
  return values.join(" · ");
}

function stringOptions(schema: ProtocolSchema): string[] {
  if (schema.kind === "literal" && typeof schema.value === "string") return [schema.value];
  if (schema.kind === "enum")
    return schema.values.filter((value): value is string => typeof value === "string");
  if (schema.kind === "union") return schema.variants.flatMap(stringOptions);
  return [];
}

function conciseFiltersType(schema: ProtocolSchema) {
  if (schema.kind !== "array") return null;
  const variants = schema.items.kind === "union" ? schema.items.variants : [schema.items];
  const operators = [
    ...new Set(
      variants.flatMap((variant) => {
        if (variant.kind !== "object") return [];
        const operator = Object.entries(variant.properties).find(
          ([name]) => name === "operator",
        )?.[1];
        return operator ? stringOptions(operator) : [];
      }),
    ),
  ];
  if (!operators.length) return null;
  return `{
  field: string;
  operator: ${operators.map((operator) => JSON.stringify(operator)).join(" | ")};
  value: unknown;
}[]`;
}

type PropertyRow = { name: string; property: ProtocolSchema; optional: boolean };

const propertyColumns: ColumnDef<PropertyRow>[] = [
  {
    id: "field",
    header: "Field",
    cell: ({ row: { original } }) => (
      <div className="flex items-start gap-2">
        <code className="font-mono text-base text-foreground">{original.name}</code>
        {original.optional ? (
          <span className="font-mono text-base uppercase tracking-[0.06em] text-text-dim">
            optional
          </span>
        ) : null}
      </div>
    ),
    meta: { className: "w-36 align-top" },
  },
  {
    id: "type",
    header: "Type",
    cell: ({ row: { original } }) => (
      <PropertyType name={original.name} property={original.property} />
    ),
    meta: { className: "min-w-0 align-top whitespace-normal" },
  },
];

function PropertyType({ name, property }: { name: string; property: ProtocolSchema }) {
  const constraints = schemaConstraints(property);
  return (
    <div className="min-w-0">
      {name === "filters" && conciseFiltersType(property) ? (
        <pre className="whitespace-pre-wrap break-words font-mono text-base leading-relaxed text-accent">
          <code>{conciseFiltersType(property)}</code>
        </pre>
      ) : property.kind === "array" &&
        (property.items.kind === "object" || property.items.kind === "union") ? (
        <pre className="whitespace-pre-wrap break-words font-mono text-base leading-relaxed text-accent">
          <code>{schemaToTypeScript(property)}</code>
        </pre>
      ) : (
        <code className="font-mono text-base text-accent">{schemaKindLabel(property)}</code>
      )}
      {property.description ? (
        <p className="mt-1 text-base leading-relaxed text-muted-foreground">
          {property.description}
        </p>
      ) : null}
      {constraints ? <p className="mt-1 font-mono text-base text-text-dim">{constraints}</p> : null}
    </div>
  );
}

export function SchemaPanel({
  title,
  schema,
  typeOverride,
}: {
  title: string;
  schema: ProtocolSchema;
  typeOverride?: string;
}) {
  const properties = schema.kind === "object" ? Object.entries(schema.properties) : [];
  const required = new Set<string>(schema.kind === "object" ? schema.required : []);
  const type = typeOverride ?? schemaToTypeScript(schema);
  const schemaDeclared = schema.kind !== "any";

  return (
    <section className="border-t border-border pt-5" aria-label={`${title} schema`}>
      <ApiSectionHeading
        title={title}
        trailing={schemaDeclared ? <CopyButton value={type} label="Copy type" /> : undefined}
      />

      {schema.description ? (
        <p className="mt-2 text-base leading-relaxed text-muted-foreground">{schema.description}</p>
      ) : null}

      {typeOverride ? (
        <CopyableCodeBlock code={typeOverride} language="typescript" className="mt-3" />
      ) : schema.kind === "any" ? (
        <div className="mt-3 rounded-md border border-border bg-bg-alt/35 px-3.5 py-3">
          <p className="text-base leading-relaxed text-muted-foreground">
            This deployment does not include a portable {title.toLowerCase()} schema.
          </p>
          <p className="mt-1 text-base leading-relaxed text-text-dim">
            Declare the schema in the query definition and redeploy to publish typed documentation.
          </p>
        </div>
      ) : schema.kind === "void" ? (
        <p className="mt-3 rounded-md bg-bg-alt px-3 py-3 text-base text-text-dim">
          This endpoint does not accept a request payload.
        </p>
      ) : properties.length > 0 ? (
        <DataTable
          columns={propertyColumns}
          data={properties.map(([name, property]) => ({
            name,
            property,
            optional: !required.has(name),
          }))}
          pageSize="all"
          getRowId={(row) => row.name}
          ariaLabel={`${title} fields`}
          emptyMessage="No fields."
          className="mt-3"
        />
      ) : (
        <CopyableCodeBlock code={type} language="typescript" className="mt-3" />
      )}
    </section>
  );
}

export function DatasetQueryOptions({
  endpoint,
  selectedDimensions,
  selectedMeasures,
  onToggleOption,
}: {
  endpoint: CloudGatewayRegistryEndpoint;
  selectedDimensions: readonly string[];
  selectedMeasures: readonly string[];
  onToggleOption: (kind: "dimensions" | "measures", name: string) => void;
}) {
  if (!endpoint.tags.includes("datasets")) return null;
  const capabilities = datasetQueryCapabilities(endpoint.inputSchema);
  if (!capabilities) return null;

  return (
    <section className="border-t border-border pt-5" aria-labelledby="dataset-options-heading">
      <ApiSectionHeading id="dataset-options-heading" title="Dataset options" />
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        {capabilities.dimensions.length > 0 ? (
          <div>
            <h3 className="font-mono text-base uppercase tracking-[0.1em] text-text-dim">
              Dimensions
            </h3>
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-2">
              {capabilities.dimensions.map((dimension) => (
                <Button
                  variant="ghost"
                  size="sm"
                  key={dimension}
                  type="button"
                  onClick={() => onToggleOption("dimensions", dimension)}
                  aria-pressed={selectedDimensions.includes(dimension)}
                  title={`${selectedDimensions.includes(dimension) ? "Remove" : "Add"} ${dimension} ${selectedDimensions.includes(dimension) ? "from" : "to"} the playground input`}
                  className={`inline-flex items-center rounded border px-2 py-1 font-mono text-base transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    selectedDimensions.includes(dimension)
                      ? "border-accent/40 bg-accent-soft text-accent"
                      : "border-border bg-bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {dimension}
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        {capabilities.measures.length > 0 ? (
          <div>
            <h3 className="font-mono text-base uppercase tracking-[0.1em] text-text-dim">
              Measures
            </h3>
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-2">
              {capabilities.measures.map((measure) => (
                <Button
                  variant="ghost"
                  size="sm"
                  key={measure}
                  type="button"
                  onClick={() => onToggleOption("measures", measure)}
                  aria-pressed={selectedMeasures.includes(measure)}
                  title={`${selectedMeasures.includes(measure) ? "Remove" : "Add"} ${measure} ${selectedMeasures.includes(measure) ? "from" : "to"} the playground input`}
                  className={`inline-flex items-center rounded border px-2 py-1 font-mono text-base transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    selectedMeasures.includes(measure)
                      ? "border-accent/40 bg-accent-soft text-accent"
                      : "border-border bg-bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {measure}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
