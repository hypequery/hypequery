import { NEEDS_EVERY_DATASET } from "@/lib/dataset-access/copy";

/** In place of a page that shows the whole model, for a member who may not see all of it. */
export function LimitedDataNotice() {
  return (
    <p role="status" className="p-6 text-base text-muted-foreground">
      {NEEDS_EVERY_DATASET}
    </p>
  );
}
