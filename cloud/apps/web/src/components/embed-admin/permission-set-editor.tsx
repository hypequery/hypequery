"use client";

import { useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { RiAddLine as Plus, RiCloseLine as X } from "@remixicon/react";
import { InfoTip } from "@/components/ui/info-tip";
import { Button, IconButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { SectionHeading } from "@/components/ui/page-section";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { errorMessage } from "@/lib/client/error-message";
import { RequestError } from "@/lib/client/fetch";
import { permissionSetsApi } from "@/lib/embed-admin/api";
import type { CatalogDataset } from "@/lib/embed-admin/field-catalog";
import {
  permissionSetFormValues,
  permissionSetPayload,
  type DatasetSelection,
  type PermissionSetFormValues,
  type StoredPermissionSet,
} from "@/lib/embed-admin/permission-set-form";
import { AdminError } from "./admin-error";
import { DatasetAccess } from "./dataset-access";

const NAME = /^[a-z][a-z0-9-]{0,63}$/;
const MAX_STARTER_PROMPTS = 6;

/** How each dataset shows while "Every dataset" is ticked. */
const EVERY_FIELD: DatasetSelection = {
  included: true,
  dimensions: { all: true, selected: [] },
  measures: { all: true, selected: [] },
};

/** A permission set name from its label, until the admin edits the name themselves. */
export function nameFromLabel(label: string) {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-+$/, "");
  return slug.slice(0, 64).replace(/-+$/, "");
}

export function PermissionSetEditor({
  stored,
  catalog,
  canManage,
  onSaved,
  onCancel,
}: {
  /** Null for a new permission set. */
  stored: StoredPermissionSet | null;
  catalog: readonly CatalogDataset[];
  canManage: boolean;
  onSaved: (saved: StoredPermissionSet) => void;
  onCancel: () => void;
}) {
  const form = useForm<PermissionSetFormValues>({
    defaultValues: permissionSetFormValues(stored, catalog),
  });
  const [error, setError] = useState<{ message: string; stale: boolean } | null>(null);
  const [nameEdited, setNameEdited] = useState(stored !== null);
  const datasets = useWatch({ control: form.control, name: "datasets" });
  const allDatasets = useWatch({ control: form.control, name: "allDatasets" });
  const prompts = useWatch({ control: form.control, name: "starterPrompts" });
  const byName = new Map(catalog.map((dataset) => [dataset.name, dataset]));
  const readOnly = !canManage;

  async function submit(values: PermissionSetFormValues) {
    setError(null);
    const body = permissionSetPayload(values);
    if (body.datasets !== "*" && Object.keys(body.datasets).length === 0) {
      setError({ message: "Choose at least one dataset end users can see.", stale: false });
      return;
    }
    try {
      onSaved(
        stored
          ? await permissionSetsApi.update(stored, body)
          : await permissionSetsApi.create(values.name, body),
      );
    } catch (failure) {
      setError({
        message: errorMessage(failure, "Could not save the permission set."),
        stale: stored !== null && failure instanceof RequestError && failure.status === 409,
      });
    }
  }

  const datasetNames = [
    ...catalog.map((dataset) => dataset.name),
    ...Object.keys(datasets).filter((name) => !byName.has(name)),
  ];

  return (
    <Form {...form}>
      <form
        aria-label={stored ? `Edit ${stored.label}` : "New permission set"}
        className="space-y-6"
        onSubmit={form.handleSubmit(submit)}
      >
        <SectionHeading
          id="permission-set-editor-heading"
          title={stored ? stored.label : "New permission set"}
          info="What a group of end users can see and do. Tokens name a permission set; changes apply on their next request."
        />
        <AdminError
          message={error?.message ?? null}
          action={
            error?.stale ? (
              <Button type="button" variant="outline" size="sm" className="h-7" onClick={onCancel}>
                Back to the list
              </Button>
            ) : null
          }
        />
        <fieldset className="grid gap-4 sm:grid-cols-2" disabled={readOnly}>
          <FormField
            control={form.control}
            name="label"
            rules={{
              required: "Enter a name for the set.",
              maxLength: { value: 120, message: "Use 120 characters or fewer." },
            }}
            render={({ field }) => (
              <FormItem>
                <FormLabel>Name</FormLabel>
                <FormControl>
                  <Input
                    autoComplete="off"
                    placeholder="Shipping analysts"
                    {...field}
                    onChange={(event) => {
                      field.onChange(event);
                      if (!nameEdited) form.setValue("name", nameFromLabel(event.target.value));
                    }}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="name"
            rules={{
              validate: (value) =>
                NAME.test(value) ||
                "Start with a letter; use lowercase letters, digits and dashes (64 at most).",
            }}
            render={({ field }) => (
              <FormItem>
                <FormLabel>Token name</FormLabel>
                <FormControl>
                  <Input
                    autoComplete="off"
                    className="font-mono"
                    placeholder="shipping-analysts"
                    disabled={stored !== null || readOnly}
                    {...field}
                    onChange={(event) => {
                      setNameEdited(true);
                      field.onChange(event);
                    }}
                  />
                </FormControl>
                <FormDescription>
                  {stored
                    ? "Fixed: tokens refer to the set by this name."
                    : "What your backend puts in tokens. It can't change later."}
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
        </fieldset>

        <section aria-labelledby="permission-set-data-heading" className="space-y-1">
          <div className="flex items-center gap-1.5">
            <h3 id="permission-set-data-heading" className="text-lg font-semibold text-foreground">
              Data
            </h3>
            <InfoTip about="data access">
              Choose which datasets and fields end users can see. Rows are always limited to the end
              user&apos;s tenant where the dataset is tenant-scoped.
            </InfoTip>
          </div>
          <label className="flex items-start gap-2.5 py-2 text-base">
            <Checkbox {...form.register("allDatasets")} disabled={readOnly} className="mt-0.5" />
            <span>
              <span className="font-medium text-foreground">Every dataset</span>
              <span className="block text-text-dim">
                All fields of every published dataset, including ones you publish later.
              </span>
            </span>
          </label>
          {datasetNames.length === 0 ? (
            <p className="py-3 text-base text-text-dim">
              Nothing is published yet. Publish a data model, then choose what end users see.
            </p>
          ) : (
            <div className="divide-y divide-border border-y border-border">
              {datasetNames.map((name) => (
                <Controller
                  key={name}
                  control={form.control}
                  name={`datasets.${name}`}
                  render={({ field }) => (
                    <DatasetAccess
                      name={name}
                      dataset={byName.get(name)}
                      // "Every dataset" shows each one ticked and locked, keeping the choices under it.
                      value={allDatasets ? EVERY_FIELD : field.value}
                      disabled={readOnly || allDatasets}
                      onChange={field.onChange}
                    />
                  )}
                />
              ))}
            </div>
          )}
        </section>

        <section aria-labelledby="permission-set-prompts-heading" className="space-y-2">
          <h3 id="permission-set-prompts-heading" className="text-lg font-semibold text-foreground">
            Starter prompts
          </h3>
          <p className="text-base text-text-dim">
            Suggestions shown before the first question. Your app can override them.
          </p>
          <ul className="space-y-2">
            {prompts.map((_, index) => (
              <li key={index} className="flex items-center gap-2">
                <Input
                  aria-label={`Starter prompt ${index + 1}`}
                  maxLength={200}
                  disabled={readOnly}
                  placeholder="Which carriers are late most often this month?"
                  {...form.register(`starterPrompts.${index}`)}
                />
                {readOnly ? null : (
                  <IconButton
                    type="button"
                    variant="ghost"
                    tooltip="Remove prompt"
                    aria-label={`Remove starter prompt ${index + 1}`}
                    className="size-8"
                    onClick={() =>
                      form.setValue(
                        "starterPrompts",
                        prompts.filter((__, position) => position !== index),
                      )
                    }
                  >
                    <X />
                  </IconButton>
                )}
              </li>
            ))}
          </ul>
          {readOnly || prompts.length >= MAX_STARTER_PROMPTS ? null : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => form.setValue("starterPrompts", [...prompts, ""])}
            >
              <Plus /> Add a prompt
            </Button>
          )}
        </section>

        <fieldset className="grid gap-4 sm:grid-cols-2" disabled={readOnly}>
          <legend className="mb-3 text-lg font-semibold text-foreground">Options and limits</legend>
          <label className="flex items-start gap-2 text-base">
            <Checkbox {...form.register("showQuery")} />
            <span>
              Show the query behind an answer
              <span className="block text-text-dim">In business terms; never SQL.</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-base">
            <Checkbox {...form.register("allowExport")} />
            <span>
              Allow CSV and image export
              <span className="block text-text-dim">Exports contain only what the set shows.</span>
            </span>
          </label>
          <FormField
            control={form.control}
            name="modelTier"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Model</FormLabel>
                <Select value={field.value} onValueChange={field.onChange} disabled={readOnly}>
                  <FormControl>
                    <SelectTrigger aria-label="Model" ref={field.ref} onBlur={field.onBlur}>
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="standard">Standard</SelectItem>
                    <SelectItem value="premium">Premium (higher plans)</SelectItem>
                  </SelectContent>
                </Select>
              </FormItem>
            )}
          />
          <div className="hidden sm:block" />
          <FormField
            control={form.control}
            name="limits.messagesPerUserPerDay"
            rules={{
              required: "Enter a limit.",
              min: { value: 0, message: "Use 0 or more." },
              max: { value: 100_000, message: "Use 100,000 or fewer." },
            }}
            render={({ field }) => (
              <FormItem>
                <FormLabel>Messages per end user per day</FormLabel>
                <FormControl>
                  <Input
                    type="number"
                    min={0}
                    max={100_000}
                    {...field}
                    onChange={(event) => field.onChange(event.target.valueAsNumber)}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="limits.messagesPerTenantPerDay"
            rules={{
              required: "Enter a limit.",
              min: { value: 0, message: "Use 0 or more." },
              max: { value: 10_000_000, message: "Use 10,000,000 or fewer." },
            }}
            render={({ field }) => (
              <FormItem>
                <FormLabel>Messages per tenant per day</FormLabel>
                <FormControl>
                  <Input
                    type="number"
                    min={0}
                    max={10_000_000}
                    {...field}
                    onChange={(event) => field.onChange(event.target.valueAsNumber)}
                  />
                </FormControl>
                <FormDescription>Within your plan&apos;s allowance.</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
        </fieldset>

        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            {readOnly ? "Back" : "Cancel"}
          </Button>
          {readOnly ? null : (
            <Button type="submit" size="sm" disabled={form.formState.isSubmitting}>
              {stored ? "Save changes" : "Create permission set"}
            </Button>
          )}
        </div>
      </form>
    </Form>
  );
}
