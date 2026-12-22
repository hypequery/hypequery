import type { ProtocolDatasetFilter } from "@hypequery/protocol";
export {
  FILTER_OPERATORS,
  OPERATOR_COLUMN_TYPES,
  filterOperatorsFor,
} from "@/lib/filter-operators";
export type FilterEdit = {
  originalName?: string;
  name: string;
  field: string;
  operators: string[];
  label: string;
  description: string;
};
export function filterEditOf(filter: ProtocolDatasetFilter): FilterEdit {
  return {
    originalName: filter.name,
    name: filter.name,
    field: filter.field,
    operators: [...filter.operators],
    label: filter.label ?? "",
    description: filter.description ?? "",
  };
}
