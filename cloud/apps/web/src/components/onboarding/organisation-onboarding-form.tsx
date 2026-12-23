import { useCustomerDomain } from "@/components/onboarding/customer-domain";
import { useEffect, useState } from "react";
import { useWatch, type UseFormReturn } from "react-hook-form";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { ErrorNotice } from "@/components/ui/error-notice";
import { WORKSPACE_SLUG_TAKEN, workspaceSlugProblem } from "@/lib/onboarding/workspace-slug";
import { cn } from "@/lib/utils";
import { OnboardingActions } from "./onboarding-actions";
import { ONBOARDING_PRIMARY } from "./onboarding-styles";

export type WorkspaceFormValues = { organisationName: string; projectName: string; slug: string };

export type SlugAvailability =
  { status: "idle" | "checking" | "available" } | { status: "unavailable"; message: string };

export const SLUG_CHECK_DELAY_MS = 300;

/**
 * Asks the server whether a well-formed slug is free, once typing pauses.
 * `taken` marks a slug the create action refused, so it shows as taken
 * without another round trip.
 */
export function useSlugAvailability(slug: string, enabled: boolean, taken: string | null) {
  const [result, setResult] = useState<{ slug: string; availability: SlugAvailability } | null>(
    null,
  );

  useEffect(() => {
    if (!enabled || workspaceSlugProblem(slug) || slug === taken) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch(`/api/onboarding/slug?slug=${encodeURIComponent(slug)}`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then(async (response) => {
          const body = (await response.json()) as { available?: boolean; error?: string };
          if (!response.ok) throw new Error(body.error ?? "Could not check the URL.");
          setResult({
            slug,
            availability: body.available
              ? { status: "available" }
              : { status: "unavailable", message: body.error ?? WORKSPACE_SLUG_TAKEN },
          });
        })
        .catch(() => {
          // A failed check leaves the decision to the create action.
          if (!controller.signal.aborted) setResult({ slug, availability: { status: "idle" } });
        });
    }, SLUG_CHECK_DELAY_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [enabled, slug, taken]);

  if (!enabled || workspaceSlugProblem(slug)) return { status: "idle" } as SlugAvailability;
  if (slug === taken) return { status: "unavailable", message: WORKSPACE_SLUG_TAKEN } as const;
  return result?.slug === slug ? result.availability : ({ status: "checking" } as const);
}

export function OrganisationOnboardingForm({
  form,
  busy,
  error,
  slugLocked,
  takenSlug,
  currentSlug = null,
  onSlugEdit,
  onSubmit,
}: {
  form: UseFormReturn<WorkspaceFormValues>;
  busy: boolean;
  error: string | null;
  /** The URL is fixed once the project has a deployment. */
  slugLocked: boolean;
  /** A slug the create action found taken. */
  takenSlug: string | null;
  /** The project's own URL: it is this workspace's, so it shows no check. */
  currentSlug?: string | null;
  /** The member typed in the URL field, so it stops following the names. */
  onSlugEdit?: () => void;
  onSubmit: (values: WorkspaceFormValues) => Promise<void>;
}) {
  const address = useCustomerDomain();
  const slug = useWatch({ control: form.control, name: "slug" });
  const ownSlug = currentSlug !== null && slug === currentSlug;
  const availability = useSlugAvailability(slug, !slugLocked && !ownSlug, takenSlug);
  const slugReady = slugLocked || ownSlug || availability.status === "available";

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="mt-8 space-y-5">
        <FormField
          control={form.control}
          name="organisationName"
          rules={{
            required: "Enter an organisation name.",
            minLength: { value: 2, message: "Use at least two characters." },
            maxLength: { value: 80, message: "Use 80 characters or fewer." },
          }}
          render={({ field }) => (
            <FormItem>
              <FormLabel>Organisation</FormLabel>
              <FormControl>
                <Input placeholder="Acme Co" autoFocus disabled={busy} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="projectName"
          rules={{
            required: "Enter a project name.",
            maxLength: { value: 80, message: "Use 80 characters or fewer." },
          }}
          render={({ field }) => (
            <FormItem>
              <FormLabel>Project</FormLabel>
              <FormControl>
                <Input disabled={busy} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="slug"
          rules={{ validate: (value) => workspaceSlugProblem(value) ?? true }}
          render={({ field }) => (
            <FormItem>
              <FormLabel>URL</FormLabel>
              <div
                className={cn(
                  "flex h-9 items-center rounded-md border border-input bg-transparent px-3 font-mono text-base focus-within:ring-1 focus-within:ring-ring",
                  (busy || slugLocked) && "opacity-60",
                )}
              >
                <span aria-hidden className="text-muted-foreground">
                  {address.scheme}
                </span>
                <FormControl>
                  <Input
                    aria-label="URL"
                    spellCheck={false}
                    autoCapitalize="none"
                    autoComplete="off"
                    disabled={busy || slugLocked}
                    className="h-auto min-w-0 flex-1 border-0 bg-transparent px-0 py-0 font-mono text-base shadow-none focus-visible:ring-0 disabled:opacity-100"
                    {...field}
                    onChange={(event) => {
                      onSlugEdit?.();
                      field.onChange(event.target.value.toLowerCase());
                    }}
                  />
                </FormControl>
                <span aria-hidden className="text-muted-foreground">
                  .{address.domain}
                </span>
              </div>
              <FormMessage />
              {!form.getFieldState("slug").error ? (
                <SlugStatus availability={availability} locked={slugLocked} />
              ) : null}
            </FormItem>
          )}
        />
        {error ? <ErrorNotice message={error} className="mt-7" /> : null}
        <OnboardingActions>
          <Button
            type="submit"
            className={ONBOARDING_PRIMARY}
            loading={busy}
            loadingText="Continuing…"
            disabled={busy || !form.formState.isValid || !slugReady}
          >
            Continue
          </Button>
        </OnboardingActions>
      </form>
    </Form>
  );
}

function SlugStatus({ availability, locked }: { availability: SlugAvailability; locked: boolean }) {
  const text = locked
    ? "Fixed after the first deployment."
    : availability.status === "checking"
      ? "Checking…"
      : availability.status === "available"
        ? "Available"
        : availability.status === "unavailable"
          ? availability.message
          : null;
  if (!text) return null;
  return (
    <p
      aria-live="polite"
      className={cn(
        "text-sm",
        availability.status === "unavailable" && !locked
          ? "text-destructive"
          : "text-muted-foreground",
      )}
    >
      {text}
    </p>
  );
}
