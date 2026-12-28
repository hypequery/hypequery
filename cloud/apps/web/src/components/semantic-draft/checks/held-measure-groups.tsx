import { heldGroups, type HeldMeasure } from "@/lib/semantic-draft/checks/held-reasons";
import { cn } from "@/lib/utils";

/** Held measures grouped by why, largest group first: the reason, then `dataset.measure` names. */
export function HeldMeasureGroups({
  measures,
  className,
}: {
  measures: readonly HeldMeasure[];
  className?: string;
}) {
  return (
    <ul className={cn("space-y-2", className)}>
      {heldGroups(measures).map((group) => (
        <li key={group.reason}>
          <p>{group.reason}</p>
          <p className="font-mono text-muted-foreground">
            {group.measures.map((item) => `${item.dataset}.${item.measure}`).join(", ")}
          </p>
        </li>
      ))}
    </ul>
  );
}
