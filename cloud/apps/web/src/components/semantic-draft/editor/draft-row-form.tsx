"use client";
import { useEffect, type ReactNode } from "react";
import {
  useForm,
  type DefaultValues,
  type FieldPath,
  type FieldValues,
  type PathValue,
  type UseFormReturn,
} from "react-hook-form";
import { RiCloseLine } from "@remixicon/react";
import { InfoTip } from "@/components/ui/info-tip";
import { Button, IconButton } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import type { GateIssue } from "@/lib/semantic-draft/checks/gate-types";
import { focusDraftFormError, useDraftFormErrors } from "./use-draft-form-errors";

/**
 * A row editor's form, mounted once per opened row. Server validation updates
 * errors, never resets typed or recovered values.
 */
export const useRowForm = <T extends FieldValues>(initial: T) =>
  useForm<T>({ defaultValues: initial as DefaultValues<T>, mode: "onChange" });

/** Focuses `field` when the row opens; called after useRowIssues, as the editors always did. */
export function useRowFocus<T extends FieldValues>(form: UseFormReturn<T>, field: FieldPath<T>) {
  const { setFocus } = form;
  useEffect(() => {
    setFocus(field);
  }, [setFocus, field]);
}

/**
 * Places the server's issues beside their fields. `first` keeps a field's
 * first message; `merge` joins its distinct messages.
 */
export function useRowIssues<T extends FieldValues>(
  form: UseFormReturn<T>,
  issues: readonly GateIssue[],
  fieldOf: (issue: GateIssue) => FieldPath<T> | null,
  checking: boolean,
  combine: "first" | "merge",
) {
  const errors: Partial<Record<FieldPath<T>, string>> = {};
  for (const issue of issues) {
    const field = fieldOf(issue);
    if (!field) continue;
    if (combine === "merge")
      errors[field] = [...new Set([errors[field], issue.message].filter(Boolean))].join(" ");
    else if (!errors[field]) errors[field] = issue.message;
  }
  useDraftFormErrors(form, errors, checking);
}

/** Sets the patched fields (dirty, validated) and reports the patch to the editor. */
export function useRowChange<T extends FieldValues, R extends unknown[]>(
  form: UseFormReturn<T>,
  onChange: (patch: Partial<T>, ...rest: R) => void,
) {
  return (patch: Partial<T>, ...rest: R) => {
    for (const [field, next] of Object.entries(patch))
      form.setValue(field as FieldPath<T>, next as PathValue<T, FieldPath<T>>, {
        shouldDirty: true,
        shouldValidate: true,
      });
    onChange(patch, ...rest);
  };
}

/**
 * The shell every row editor shares: a guarded form (Enter or Apply while it
 * can't apply focuses the first error), a header with its close button, and a
 * Cancel/Apply footer. `status` puts a status line on the footer's left.
 */
export function DraftRowForm<T extends FieldValues>({
  form,
  label,
  title,
  note,
  closeLabel,
  canApply,
  checking,
  loadingText,
  submitting = false,
  status,
  onApply,
  onCancel,
  children,
}: {
  form: UseFormReturn<T>;
  /** The form's accessible name. */
  label: string;
  title: string;
  /** What the row is, behind an info icon beside the title. */
  note?: ReactNode;
  closeLabel: string;
  canApply: boolean;
  checking: boolean;
  loadingText: string;
  /** Also disables Apply while the submit runs. */
  submitting?: boolean;
  status?: ReactNode;
  onApply: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const buttons = (
    <>
      <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
      <Button
        type="submit"
        size="sm"
        loading={checking}
        loadingText={loadingText}
        disabled={!canApply || submitting}
      >
        Apply
      </Button>
    </>
  );
  return (
    <Form {...form}>
      <form
        noValidate
        aria-label={label}
        className="space-y-3"
        onSubmit={(event) => {
          if (!canApply) {
            event.preventDefault();
            focusDraftFormError(form);
            return;
          }
          void form.handleSubmit(() => onApply())(event);
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !canApply &&
            (event.target as HTMLElement).tagName === "INPUT"
          ) {
            event.preventDefault();
            focusDraftFormError(form);
          }
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <p className="text-base font-medium">{title}</p>
            {note ? <InfoTip about={title.toLowerCase()}>{note}</InfoTip> : null}
          </div>
          <IconButton
            type="button"
            variant="ghost"
            tooltip={closeLabel}
            onClick={onCancel}
            className="size-7"
          >
            <RiCloseLine />
          </IconButton>
        </div>
        {children}
        {status === undefined ? (
          <div className="flex items-center justify-end gap-2">{buttons}</div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            {status}
            <div className="flex gap-2">{buttons}</div>
          </div>
        )}
      </form>
    </Form>
  );
}
