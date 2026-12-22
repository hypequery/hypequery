/** Moved to the shared dashboard renderer: packages/embed/src/ui/dashboard/lib. */
export * from "@hypequery/embed/internal/dashboard-lib/tile-query";
// The contract-reading half stays on the server.
export { dashboardFilterCatalog, effectiveFilters } from "./filter-catalog";
