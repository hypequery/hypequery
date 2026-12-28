import { Label } from "@/components/ui/label";
import { RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";

export function RadioCard({
  id,
  value,
  title,
  description,
  badge,
  selected,
}: {
  id: string;
  value: string;
  title: string;
  description?: string;
  /** A short tag beside the title, e.g. "Recommended". */
  badge?: string;
  selected: boolean;
}) {
  return (
    <Label
      htmlFor={id}
      className={cn(
        "flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors",
        selected
          ? "border-primary/40 bg-primary/5"
          : "border-border bg-card hover:border-border-strong",
      )}
    >
      <RadioGroupItem id={id} value={value} className="shrink-0" />
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2 text-base font-medium leading-4 text-foreground">
          {title}
          {badge ? (
            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium leading-4 text-primary">
              {badge}
            </span>
          ) : null}
        </span>
        {description ? (
          <span className="mt-1 block text-base font-normal leading-5 text-muted-foreground">
            {description}
          </span>
        ) : null}
      </span>
    </Label>
  );
}
