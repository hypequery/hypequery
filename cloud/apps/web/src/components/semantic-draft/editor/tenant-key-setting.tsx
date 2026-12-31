"use client";
import { useId, useState } from "react";
import { RiPencilLine as Edit } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { DatasetCustomerScope } from "@/lib/customer-access/contract-customer-scope";

/** Not a column name: ClickHouse columns are offered by name beside it. */
const EVERYONE = "\u0000everyone";

/**
 * Beside a dataset's title: its tenant key, the column that says whose row it
 * is, and a dialog to change it. It never warns about a missing one: Review &
 * publish and Access setup do.
 */
export function TenantKeySetting({
  scope,
  columns,
  disabled,
  error,
  onChange,
}: {
  scope: DatasetCustomerScope;
  /** The columns that could name a customer, the likeliest first. */
  columns: readonly string[];
  disabled: boolean;
  /** Why the last change wasn't saved. */
  error: string | null;
  /** Resolves true once saved; null shares the dataset with every customer. */
  onChange: (column: string | null) => Promise<boolean>;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState(EVERYONE);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = scope.scopedBy ?? EVERYONE;
  // A column set in code or since dropped from the table is still the current choice.
  const options =
    scope.scopedBy && !columns.includes(scope.scopedBy) ? [scope.scopedBy, ...columns] : columns;

  const show = () => {
    // Opens on the column the dataset seems to need; nothing changes until Save.
    const suggested = scope.via ? null : scope.candidate;
    setChoice(suggested && columns.includes(suggested) ? suggested : current);
    setFailed(false);
    setOpen(true);
  };
  const save = async () => {
    setSaving(true);
    try {
      const saved = await onChange(choice === EVERYONE ? null : choice);
      setFailed(!saved);
      if (saved) setOpen(false);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={disabled}
        onClick={show}
        className="h-7 gap-1.5 px-2 text-base text-text-dim"
      >
        Tenant key: {scope.scoped ? (scope.scopedBy ?? "required") : "none"}
        <Edit aria-hidden className="size-3.5" />
      </Button>
      <ConfirmDialog
        open={open}
        title={`Tenant key for ${scope.dataset}`}
        description="If each row belongs to one of your customers, choose the column that says which."
        error={failed ? (error ?? "Could not save the tenant key.") : null}
        confirmLabel="Save"
        pendingLabel="Saving…"
        pending={saving}
        confirmDisabled={choice === current}
        onConfirm={() => void save()}
        onCancel={() => setOpen(false)}
      >
        <Field
          id={id}
          label="Tenant key"
          hint={
            choice === EVERYONE
              ? "Any API key can read every row."
              : `Each request must name a customer and reads only the rows where ${choice} matches it. One that names no customer is refused.`
          }
        >
          <Select value={choice} onValueChange={setChoice} disabled={saving}>
            <SelectTrigger id={id}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={EVERYONE}>None: shared with every customer</SelectItem>
              {options.map((column) => (
                <SelectItem key={column} value={column}>
                  {column}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {scope.via && choice === EVERYONE ? (
          <p className="text-base text-muted-foreground">
            Its rows belong to {scope.via.dataset}, which is limited to each customer. To limit them
            too, the table needs a tenant key column of its own.
          </p>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
