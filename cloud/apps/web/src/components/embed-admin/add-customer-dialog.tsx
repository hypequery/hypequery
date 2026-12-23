"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorNotice } from "@/components/ui/error-notice";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { customerAccessApi, type CustomerView } from "@/lib/customer-access/client";

const TENANT_KEY = /^[A-Za-z0-9._:-]{1,128}$/;

/** The customer-domain snippet for syncing customers from your backend. */
export function tenantSyncSnippet(apiOrigin: string) {
  return `curl -X POST ${apiOrigin}/embed/tenants \\
  -H "Authorization: Bearer $HYPEQUERY_SERVER_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"tenants": [{"id": "acme", "name": "Acme Corp"}]}'`;
}

/**
 * Add one customer by the ID your data uses, or copy the call that keeps
 * them in sync from your backend.
 */
export function AddCustomerDialog({
  open,
  purpose,
  onOpenChange,
  apiOrigin,
  onAdded,
}: {
  open: boolean;
  purpose: "manual" | "sync";
  onOpenChange: (open: boolean) => void;
  apiOrigin: string | null;
  onAdded: (customer: CustomerView) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const form = useForm<{ tenantKey: string; displayName: string }>({
    defaultValues: { tenantKey: "", displayName: "" },
  });

  function close(next: boolean) {
    if (!next) {
      form.reset();
      setError(null);
    }
    onOpenChange(next);
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {purpose === "sync" ? "Sync customers" : "Add customer manually"}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {purpose === "sync"
              ? "Keep hypequery's customer registry aligned with the customer IDs in your application."
              : "Add one customer by the customer ID stored in your data."}
          </DialogDescription>
        </DialogHeader>
        {purpose === "manual" ? (
          <Form {...form}>
            <form
              aria-label="Add a customer manually"
              className="space-y-4"
              onSubmit={form.handleSubmit(async (values) => {
                setError(null);
                try {
                  const customer = await customerAccessApi.addCustomer({
                    tenantKey: values.tenantKey.trim(),
                    displayName: values.displayName.trim(),
                  });
                  onAdded(customer);
                  close(false);
                } catch (failure) {
                  setError(
                    failure instanceof Error ? failure.message : "Could not add the customer.",
                  );
                }
              })}
            >
              <FormField
                control={form.control}
                name="tenantKey"
                rules={{
                  required: "Enter the customer ID your data uses.",
                  validate: (value) =>
                    TENANT_KEY.test(value.trim()) ||
                    "Use up to 128 letters, digits, dots, dashes, colons or underscores.",
                }}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Customer ID</FormLabel>
                    <FormControl>
                      <Input
                        autoComplete="off"
                        placeholder="acme"
                        className="font-mono"
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="displayName"
                rules={{
                  required: "Enter a name.",
                  maxLength: { value: 120, message: "Use 120 characters or fewer." },
                }}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Name</FormLabel>
                    <FormControl>
                      <Input autoComplete="off" placeholder="Acme Corp" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              {error ? <ErrorNotice message={error} /> : null}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => close(false)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" loading={form.formState.isSubmitting}>
                  Add customer
                </Button>
              </div>
            </form>
          </Form>
        ) : apiOrigin ? (
          <CopyableCodeBlock label="Backend sync request" code={tenantSyncSnippet(apiOrigin)} />
        ) : (
          <p className="text-base text-muted-foreground">
            Publish the project before copying its customer sync endpoint.
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
