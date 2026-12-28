"use client";
import type { Control, FieldPath, FieldValues, RegisterOptions } from "react-hook-form";
import { Input } from "@/components/ui/input";
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type DraftFieldProps<T extends FieldValues> = {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  title?: string;
  disabled: boolean;
  className?: string;
  rules?: RegisterOptions<T, FieldPath<T>>;
  onValue: (value: string) => void;
};
const controlClass = "h-8 min-w-0 px-2 text-base aria-invalid:border-destructive";
export function DraftTextField<T extends FieldValues>({
  control,
  name,
  label,
  title,
  disabled,
  className,
  rules,
  onValue,
  hint,
  inputMode,
  placeholder,
}: DraftFieldProps<T> & {
  hint?: string;
  inputMode?: "numeric" | "decimal";
  placeholder?: string;
}) {
  return (
    <FormField
      control={control}
      name={name}
      rules={rules}
      render={({ field }) => (
        <FormItem className={`min-w-0 space-y-1 ${className ?? ""}`}>
          <FormLabel className="text-base">{title ?? label}</FormLabel>
          <FormControl>
            <Input
              {...field}
              value={typeof field.value === "string" ? field.value : ""}
              aria-label={label}
              disabled={disabled}
              inputMode={inputMode}
              placeholder={placeholder}
              className={controlClass}
              onChange={(event) => onValue(event.target.value)}
            />
          </FormControl>
          {hint ? <FormDescription>{hint}</FormDescription> : null}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}
export function DraftSelectField<T extends FieldValues>({
  control,
  name,
  label,
  title,
  disabled,
  className,
  rules,
  onValue,
  options,
}: DraftFieldProps<T> & { options: readonly { value: string; label: string }[] }) {
  return (
    <FormField
      control={control}
      name={name}
      rules={rules}
      render={({ field }) => (
        <FormItem className={`min-w-0 space-y-1 ${className ?? ""}`}>
          <FormLabel className="text-base">{title ?? label}</FormLabel>
          <Select
            value={typeof field.value === "boolean" ? String(field.value) : field.value || "__none"}
            disabled={disabled}
            onValueChange={(value) => onValue(value === "__none" ? "" : value)}
          >
            <FormControl>
              <SelectTrigger
                ref={field.ref}
                onBlur={field.onBlur}
                aria-label={label}
                className={`w-full ${controlClass}`}
              >
                <SelectValue />
              </SelectTrigger>
            </FormControl>
            <SelectContent>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value || "__none"}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

/**
 * Select options for a column: a blank choice, every column (with its type
 * when known), then the current value if it is no longer one of them.
 */
export function columnSelectOptions(
  columns: readonly { readonly name: string; readonly type?: string }[],
  current: string,
) {
  return [
    { value: "", label: "Choose a column" },
    ...[...new Set([...columns.map((column) => column.name), ...(current ? [current] : [])])].map(
      (name) => {
        const type = columns.find((column) => column.name === name)?.type;
        return { value: name, label: type === undefined ? name : `${name} · ${type}` };
      },
    ),
  ];
}
