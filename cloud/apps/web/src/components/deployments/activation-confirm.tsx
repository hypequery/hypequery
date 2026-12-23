"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";

import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Form } from "@/components/ui/form";
import { ReleaseDashboardBreakage } from "./dashboard-breakage-report";

type ActivationValues = {
  releaseIdentity: string;
  expectedRevision: string | null;
};

export type DeploymentActivationRelease = {
  readonly label: string;
  readonly releaseIdentity: string;
  readonly wasActive: boolean;
};

export function DeploymentActivationConfirm({
  release,
  expectedRevision,
  endpoint = "/api/deployments/activate",
  onDone,
  onCancel,
}: {
  release: DeploymentActivationRelease;
  endpoint?: string;
  expectedRevision: string | null;
  onDone: () => void;
  onCancel: () => void;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<ActivationValues>({
    defaultValues: {
      releaseIdentity: release.releaseIdentity,
      expectedRevision,
    },
  });

  const [errorFor, setErrorFor] = useState(release.releaseIdentity);
  if (errorFor !== release.releaseIdentity) {
    setErrorFor(release.releaseIdentity);
    setError(null);
  }

  useEffect(() => {
    form.reset({
      releaseIdentity: release.releaseIdentity,
      expectedRevision,
    });
  }, [expectedRevision, form, release.releaseIdentity]);

  async function activate(values: ActivationValues) {
    setError(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) {
        if (response.status === 409) router.refresh();
        throw new Error(result.error ?? "Could not update the live deployment.");
      }
      onDone();
      router.refresh();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not update the live deployment.",
      );
    }
  }

  return (
    <div>
      <Form {...form}>
        <form
          onSubmit={form.handleSubmit(activate)}
          className="flex flex-col gap-4 bg-bg-alt px-4 py-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p className="text-base font-medium text-foreground">Make {release.label} live?</p>
            <p className="mt-1 text-base text-muted-foreground">
              Makes this release live
              {release.wasActive ? " again" : ""}. Newer releases stay available.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onCancel}
              disabled={form.formState.isSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              loading={form.formState.isSubmitting}
              loadingText="Making live…"
            >
              Make live
            </Button>
          </div>
        </form>
      </Form>

      {/* The dashboards this release would break, before it goes live. */}
      <div className="mt-3 empty:hidden">
        <ReleaseDashboardBreakage release={release.releaseIdentity} />
      </div>
      {error ? <ErrorNotice message={error} className="mt-3" /> : null}
    </div>
  );
}
