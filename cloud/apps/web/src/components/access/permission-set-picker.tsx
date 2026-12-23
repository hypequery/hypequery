"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { customerAccessApi, type PermissionSetSummary } from "@/lib/customer-access/client";
import { ErrorNotice } from "@/components/ui/error-notice";

/**
 * Which permission set signed-in users get: chips for the project's sets,
 * and, when none covers every dataset, the All datasets set (decision 2).
 */
export function PermissionSetPicker({
  sets,
  value,
  onChange,
  onCreated,
  disabled,
}: {
  sets: readonly PermissionSetSummary[];
  value: string | null;
  onChange: (id: string) => void;
  onCreated: (set: PermissionSetSummary) => void;
  disabled: boolean;
}) {
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    setCreating(true);
    setError(null);
    try {
      const created = await customerAccessApi.createAllDatasetsSet();
      onCreated(created);
      onChange(created.id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not create the set.");
    } finally {
      setCreating(false);
    }
  };
  return (
    <div className="space-y-2">
      <p className="text-base font-medium">What signed-in users may see</p>
      {sets.length ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Permission set">
          {sets.map((set) => (
            <Button
              key={set.id}
              type="button"
              size="sm"
              variant={value === set.id ? "default" : "outline"}
              aria-pressed={value === set.id}
              disabled={disabled}
              onClick={() => onChange(set.id)}
            >
              {set.label}
              {set.datasets === "*" ? " (every dataset)" : ""}
            </Button>
          ))}
        </div>
      ) : (
        <p className="text-base text-muted-foreground">
          No permission set yet. All datasets lets each user see every published dataset, only for
          their own customer.
        </p>
      )}
      {sets.some((set) => set.datasets === "*") ? null : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          loading={creating}
          disabled={disabled}
          onClick={() => void create()}
        >
          Create an All datasets set
        </Button>
      )}
      {error ? <ErrorNotice message={error} /> : null}
    </div>
  );
}
