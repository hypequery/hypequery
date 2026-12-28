"use client";
import { useEffect } from "react";
import type { FieldPath, FieldValues, UseFormReturn } from "react-hook-form";

/** Validation replies replace errors only; typed/recovered values and dirty fields survive. */
export function useDraftFormErrors<T extends FieldValues>(
  form: UseFormReturn<T>,
  errors: Partial<Record<FieldPath<T>, string>>,
  checking: boolean,
) {
  const key = JSON.stringify(errors);
  const { clearErrors, setError, trigger } = form;
  useEffect(() => {
    clearErrors();
    const next = JSON.parse(key) as Record<FieldPath<T>, string>;
    for (const [name, message] of Object.entries(next))
      setError(name as FieldPath<T>, { type: "server", message: String(message) });
    if (!Object.keys(next).length && !checking) void trigger();
  }, [key, checking, clearErrors, setError, trigger]);
}
export function focusDraftFormError<T extends FieldValues>(form: UseFormReturn<T>) {
  const first = (value: unknown, path = ""): string | undefined => {
    if (!value || typeof value !== "object") return;
    if ("type" in value && typeof value.type === "string") return path;
    for (const [key, child] of Object.entries(value)) {
      if (key === "ref") continue;
      const found = first(child, path ? `${path}.${key}` : key);
      if (found) return found;
    }
  };
  const name = first(form.formState.errors);
  if (name) form.setFocus(name as FieldPath<T>);
}
