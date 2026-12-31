"use client";
import { toast } from "sonner";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { RiCheckboxCircleLine as Done, RiCloseLine as Close } from "@remixicon/react";
import { CustomerScopeReview } from "@/components/access/customer-scope-review";
import { Button, IconButton } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RadioCard } from "@/components/ui/radio-card";
import { RadioGroup } from "@/components/ui/radio-group";
import { PageSection } from "@/components/ui/page-section";
import { Skeleton } from "@/components/ui/skeleton";
import {
  CUSTOMER_ACCESS_MODE_LABELS,
  CUSTOMER_ACCESS_MODE_ORDER,
  CUSTOMER_ACCESS_DOCS,
  RECOMMENDED_ACCESS_MODE,
  TENANT_KEY_DOCS,
  type CustomerAccessMode,
} from "@/lib/customer-access/access-mode";
import {
  customerAccessApi,
  type CustomerAccessView,
  type EmbedSettingsView,
  type PermissionSetSummary,
} from "@/lib/customer-access/client";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { errorMessage } from "@/lib/client/error-message";
import { plural } from "@/lib/text/format";
import { AppCode } from "./app-code";
import { AllowedOriginsForm, TenantRegistrationForm } from "./allowed-origins-form";
import { IdentityProviderForm } from "./identity-provider-form";
import { ProveIt } from "./prove-it";
import { ServerKey } from "./server-key";
import { useDismissedWarning } from "./use-dismissed-warning";
import { ErrorNotice } from "@/components/ui/error-notice";
import { ExternalLink } from "@/components/ui/external-link";

/** A step's heading id, which the "Not set up" note links to. */
const stepId = (number: number) => `customer-access-step-${number}`;

/** The step a link opened this page on (e.g. Customers › Change registration), if any. */
function linkedStepId() {
  const match = /^#customer-access-step-([1-7])$/.exec(window.location.hash);
  return match ? stepId(Number(match[1])) : null;
}

/**
 * One part of customer access. Onboarding walks through them as numbered
 * steps; Settings shows each as its own section, like every settings page.
 */
function AccessStep({
  number,
  title,
  description: text,
  docs,
  done,
  layout,
  actions,
  children,
}: {
  number: number;
  title: string;
  /** One sentence, if any; the docs say the rest. */
  description?: string;
  /** The section's anchor on the Customer access docs page. */
  docs?: string;
  done: boolean;
  layout: "steps" | "sections";
  /** Beside the title, in the sections layout. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const id = stepId(number);
  const description = docs ? (
    <>
      {text} <LearnMore anchor={docs} />
    </>
  ) : (
    text
  );
  const tick = done ? <Done aria-label="done" className="size-4 text-success" /> : null;
  if (layout === "sections")
    return (
      <PageSection
        id={id}
        title={title}
        description={description}
        actions={
          <div className="flex items-center gap-3">
            {tick}
            {actions}
          </div>
        }
        size="section"
      >
        <div className="space-y-3">{children}</div>
      </PageSection>
    );
  return (
    <section aria-labelledby={id} className="space-y-3 rounded-lg border border-border p-4">
      <div className="space-y-1">
        <h2 id={id} className="flex items-center gap-2 text-lg font-medium">
          <span className="font-mono text-base text-text-dim">{number}</span>
          {title}
          {tick}
        </h2>
        {description ? <p className="text-base text-muted-foreground">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** "Learn more" after a section's one-line description: its part of the Customer access docs. */
function LearnMore({ anchor }: { anchor: string }) {
  return (
    <a
      href={`${CUSTOMER_ACCESS_DOCS}#${anchor}`}
      target="_blank"
      rel="noreferrer"
      className="text-foreground underline underline-offset-2"
    >
      Learn more
    </a>
  );
}

/**
 * Customer access: which data is per customer, how the member's app
 * tells hypequery who is signed in, where it runs, and proof that a user sees
 * only their customer's rows. One component for the onboarding step,
 * Settings › Customer access, and the You're live entry.
 */
export function CustomerAccess({
  canManage,
  layout = "steps",
}: {
  /** Admins change it; everyone else who can see it reads it. */
  canManage: boolean;
  /** Numbered steps (onboarding), or a section each (Settings). */
  layout?: "steps" | "sections";
}) {
  const [view, setView] = useState<CustomerAccessView | null>(null);
  const [settings, setSettings] = useState<EmbedSettingsView | null>(null);
  const [sets, setSets] = useState<readonly PermissionSetSummary[]>([]);
  const [choice, setChoice] = useState<CustomerAccessMode | null>(null);
  // Undefined until the scope review has answered, so the page never claims "not set up" too
  // early; null when it couldn't read the datasets.
  const [unscoped, setUnscoped] = useState<number | null>();
  const [testing, setTesting] = useState(false);
  const savingMode = useAsyncAction({ fallback: "Could not save customer access." });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savedCount, setSavedCount] = useState(0);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [loaded, loadedSettings, loadedSets] = await Promise.all([
        customerAccessApi.read(),
        customerAccessApi.settings(),
        customerAccessApi.permissionSets(),
      ]);
      setView(loaded);
      setSettings(loadedSettings);
      setSets(loadedSets);
      setChoice((current) => current ?? loaded.access.mode);
    } catch (failure) {
      setLoadError(errorMessage(failure, "Could not load customer access."));
    }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const mode = view?.access.mode ?? null;
  const done = mode !== null;
  // The code always shows: for what is saved, else the choice made so far.
  const codeMode = mode ?? choice ?? RECOMMENDED_ACCESS_MODE;
  const release = view?.release ?? null;
  const scopeKnown = view !== null && (release === null || unscoped !== undefined);
  const { dismissed, dismiss } = useDismissedWarning(release);
  const warned = Boolean(unscoped) && !dismissed;
  // Called once, when the loaded steps first mount: the browser's own jump to the
  // hash happened before they existed.
  const scrollToLinkedStep = useCallback((node: HTMLDivElement | null) => {
    const id = node && linkedStepId();
    if (id) document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const recorded = async (access: CustomerAccessView["access"]) => {
    setView((current) => (current ? { ...current, access } : current));
    setSavedCount((count) => count + 1);
    // Recording a mode may create the settings row, which moves its revision.
    setSettings(await customerAccessApi.settings().catch(() => settings));
  };

  /** Records a choice that needs nothing more; a sign-in provider saves with its own form. */
  const saveChoice = () =>
    savingMode.run(async () => {
      if (!choice) return;
      const { access } = await customerAccessApi.chooseMode(choice);
      await recorded(access);
      toast.success("Customer access saved");
    });

  if (!view || !settings) {
    return loadError ? (
      <div className="space-y-2">
        <ErrorNotice message={loadError} />
        <Button type="button" size="sm" variant="outline" onClick={() => void load()}>
          Try again
        </Button>
      </div>
    ) : (
      <div
        role="status"
        aria-label="Loading customer access"
        aria-busy="true"
        className="space-y-4"
      >
        <span className="sr-only">Loading customer access…</span>
        <Skeleton className="h-8 w-full" />
        {(layout === "sections" ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6, 7]).map((step) => (
          <div
            key={step}
            aria-hidden="true"
            className={
              layout === "sections"
                ? "space-y-2 border-t border-border pt-4"
                : "space-y-2 rounded-lg border border-border p-4"
            }
          >
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        ))}
      </div>
    );
  }

  // Settings tests isolation from a dialog, beside which data is per customer; onboarding walks it as the last step.
  const testButton =
    layout === "sections" && done ? (
      <Button type="button" size="sm" variant="outline" onClick={() => setTesting(true)}>
        Test isolation
      </Button>
    ) : null;
  return (
    <div ref={scrollToLinkedStep} className="space-y-4">
      {!scopeKnown ? null : warned ? (
        <Callout variant="warning" className="items-center">
          <span className="flex items-center justify-between gap-3">
            <span>
              {plural(unscoped ?? 0, "dataset")} with customers&apos; rows{" "}
              {unscoped === 1 ? "has" : "have"} no tenant key, so any API key can read every
              customer&apos;s rows.{" "}
              <ExternalLink
                href={TENANT_KEY_DOCS}
                className="font-medium text-inherit underline hover:text-inherit"
              >
                How to set a tenant key
              </ExternalLink>
            </span>
            <IconButton
              type="button"
              variant="ghost"
              tooltip="Dismiss"
              aria-label="Dismiss"
              className="-my-1.5 size-7 shrink-0"
              onClick={dismiss}
            >
              <Close aria-hidden className="size-4" />
            </IconButton>
          </span>
        </Callout>
      ) : done ? null : (
        <Callout>
          Not set up. When your customers need access, choose{" "}
          <a
            href={`#${stepId(2)}`}
            className="font-medium underline underline-offset-2"
            onClick={(event) => {
              event.preventDefault();
              document
                .getElementById(stepId(2))
                ?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
          >
            how your app knows who&apos;s signed in
          </a>
          .
        </Callout>
      )}
      {layout === "sections" && mode !== null ? (
        <Dialog open={testing} onOpenChange={setTesting}>
          <DialogContent className="max-h-[calc(100vh-2rem)] max-w-xl overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="text-lg">Test tenant isolation</DialogTitle>
              <DialogDescription className="sr-only">
                Query as one of your customers: only that customer&apos;s rows come back, and a
                request that names no customer is refused.
              </DialogDescription>
            </DialogHeader>
            <ProveIt mode={mode} origins={settings.allowedOrigins} canManage={canManage} />
          </DialogContent>
        </Dialog>
      ) : null}
      {canManage ? null : (
        <p className="text-base text-muted-foreground">
          Ask an organisation owner or admin to change customer access.
        </p>
      )}

      <div className="space-y-4">
        <AccessStep
          number={1}
          actions={testButton}
          layout={layout}
          title="Which data is per customer"
          description="Each dataset shows every customer only their own rows, or is the same for everyone."
          docs="which-data-is-per-customer"
          done={unscoped === 0}
        >
          {release ? (
            <>
              {scopeKnown ? null : (
                <div aria-hidden="true" className="space-y-2">
                  <Skeleton className="h-3 w-2/3" />
                  <Skeleton className="h-9 w-full" />
                </div>
              )}
              <CustomerScopeReview release={release} onLoaded={setUnscoped} />
            </>
          ) : (
            <p className="text-base text-muted-foreground">
              Publish your first release; each dataset&apos;s customer scope shows here.
            </p>
          )}
        </AccessStep>

        <AccessStep
          number={2}
          layout={layout}
          title="How your app knows who's signed in"
          description="Each request has to say which of your customers it's for."
          docs="choose-how-your-app-identifies-users"
          done={done}
        >
          <RadioGroup
            value={choice ?? ""}
            onValueChange={(next) => {
              const picked = CUSTOMER_ACCESS_MODE_ORDER.find((item) => item === next);
              if (picked) setChoice(picked);
            }}
            disabled={!canManage}
            aria-label="How your app knows who's signed in"
            className="grid gap-2 sm:grid-cols-2"
          >
            {CUSTOMER_ACCESS_MODE_ORDER.map((item) => (
              <RadioCard
                key={item}
                id={`customer-access-${item}`}
                value={item}
                title={CUSTOMER_ACCESS_MODE_LABELS[item].title}
                description={CUSTOMER_ACCESS_MODE_LABELS[item].description}
                {...(item === RECOMMENDED_ACCESS_MODE ? { badge: "Recommended" } : {})}
                selected={choice === item}
              />
            ))}
          </RadioGroup>
          {choice === "jwt" ? (
            <IdentityProviderForm
              view={view}
              sets={sets}
              onSetsChange={setSets}
              canManage={canManage}
              onSaved={(access) => void recorded(access)}
            />
          ) : (
            <Button
              type="button"
              size="sm"
              loading={savingMode.running}
              disabled={!canManage || choice === null || choice === mode}
              onClick={() => void saveChoice()}
            >
              Save
            </Button>
          )}
          {savingMode.error ? <ErrorNotice message={savingMode.error} /> : null}
        </AccessStep>

        <AccessStep
          number={3}
          layout={layout}
          title="Server key"
          description="Your server calls hypequery with it."
          done={mode === "jwt" || Boolean(view.access.credential?.active)}
        >
          <ServerKey
            mode={mode}
            view={view}
            canManage={canManage}
            onSaved={(access) => void recorded(access)}
          />
        </AccessStep>

        <AccessStep number={4} layout={layout} title="How customers are registered" done={true}>
          <TenantRegistrationForm settings={settings} canManage={canManage} onSaved={setSettings} />
        </AccessStep>

        <AccessStep
          number={5}
          layout={layout}
          title="Where your app runs"
          description="Browsers on these origins may call hypequery with a signed-in user's token."
          docs="where-your-app-runs"
          done={settings.allowedOrigins.length > 0}
        >
          {mode !== "backend" ? (
            <AllowedOriginsForm settings={settings} canManage={canManage} onSaved={setSettings} />
          ) : (
            <p className="text-base text-muted-foreground">
              Only your server calls hypequery, so no browser origin is needed.
            </p>
          )}
        </AccessStep>

        <AccessStep
          number={6}
          layout={layout}
          title="Code for your app"
          description={`For “${CUSTOMER_ACCESS_MODE_LABELS[codeMode].title}”, with this project's values filled in.`}
          done={false}
        >
          <AppCode
            // A saved provider's code reads that save.
            key={`${codeMode}-${savedCount}`}
            mode={codeMode}
            view={view}
            sets={sets}
            onSetsChange={setSets}
            canManage={canManage}
          />
        </AccessStep>

        {layout === "steps" ? (
          <AccessStep number={7} layout={layout} title="Test tenant isolation" done={false}>
            {mode === null ? (
              <p className="text-base text-muted-foreground">
                Available once you&apos;ve chosen how your app knows who&apos;s signed in.
              </p>
            ) : (
              <ProveIt mode={mode} origins={settings.allowedOrigins} canManage={canManage} />
            )}
          </AccessStep>
        ) : null}
      </div>
    </div>
  );
}
