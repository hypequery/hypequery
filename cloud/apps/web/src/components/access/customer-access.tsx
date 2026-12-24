"use client";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { RiArrowDownSLine as Chevron, RiCheckboxCircleLine as Done } from "@remixicon/react";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { CustomerScopeReview } from "@/components/access/customer-scope-review";
import { Button } from "@/components/ui/button";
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
  customerAccessDone,
  type CustomerAccessMode,
} from "@/lib/customer-access/access-mode";
import {
  customerAccessApi,
  type CustomerAccessView,
  type EmbedSettingsView,
  type PermissionSetSummary,
} from "@/lib/customer-access/client";
import { errorMessage } from "@/lib/client/error-message";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { cn } from "@/lib/utils";
import { AllowedOriginsForm, TenantRegistrationForm } from "./allowed-origins-form";
import { IdentityProviderForm } from "./identity-provider-form";
import { ProveIt } from "./prove-it";
import { ServerKeySetup } from "./server-key-setup";
import { ErrorNotice } from "@/components/ui/error-notice";

/** A step's heading id, which the "not set up yet" notice links to. */
const stepId = (number: number) => `customer-access-step-${number}`;

/** The step a link opened this page on (e.g. Customers › Change registration), if any. */
function linkedStepId() {
  const match = /^#customer-access-step-([1-5])$/.exec(window.location.hash);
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
      <PageSection id={id} title={title} description={description} actions={tick} size="section">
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
  onDoneChange,
  layout = "steps",
}: {
  /** Admins change it; everyone else who can see it reads it. */
  canManage: boolean;
  onDoneChange?: (done: boolean) => void;
  /** Numbered steps (onboarding), or a section each (Settings). */
  layout?: "steps" | "sections";
}) {
  const [view, setView] = useState<CustomerAccessView | null>(null);
  const [settings, setSettings] = useState<EmbedSettingsView | null>(null);
  const [sets, setSets] = useState<readonly PermissionSetSummary[]>([]);
  const [choice, setChoice] = useState<CustomerAccessMode | null>(null);
  // Null until the scope review has answered, so the page never claims "not set up" too early.
  const [scopeAnswer, setScopeSettled] = useState<boolean | null>(null);
  // Whether setup was already complete when the page first knew; then the steps start folded away.
  const [arrivedDone, setArrivedDone] = useState<boolean | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const recording = useAsyncAction({ fallback: "Could not save customer access." });
  const error = recording.error ?? loadError;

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
      // Opened on one step: unfold setup, even if it was already complete.
      if (linkedStepId()) setReviewing(true);
    } catch (failure) {
      setLoadError(errorMessage(failure, "Could not load customer access."));
    }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const mode = view?.access.mode ?? null;
  const scopeKnown = view !== null && (view.release === null || scopeAnswer !== null);
  const scopeSettled = scopeAnswer === true;
  const done = customerAccessDone({ mode, scopeSettled });
  // The step the "not set up yet" notice points to: the scope comes first, then the sign-in choice.
  const firstIncomplete = scopeSettled ? 2 : 1;
  if (scopeKnown && arrivedDone === null) setArrivedDone(done);
  const folded = arrivedDone === true && !reviewing;
  useEffect(() => {
    onDoneChange?.(done);
  }, [done, onDoneChange]);
  // Called once, when the loaded steps first mount: the browser's own jump to the
  // hash happened before they existed.
  const scrollToLinkedStep = useCallback((node: HTMLDivElement | null) => {
    const id = node && linkedStepId();
    if (id) document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const recorded = async (access: CustomerAccessView["access"]) => {
    setView((current) => (current ? { ...current, access } : current));
    // Recording a mode may create the settings row, which moves its revision.
    setSettings(await customerAccessApi.settings().catch(() => settings));
  };
  const recordInternal = () =>
    recording.run(async () => {
      setLoadError(null);
      await recorded((await customerAccessApi.chooseMode("internal")).access);
    });

  if (!view || !settings) {
    return error ? (
      <div className="space-y-2">
        <ErrorNotice message={error} />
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
        {(layout === "sections" ? [1, 2, 3, 4] : [1, 2, 3, 4, 5]).map((step) => (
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

  const browser = mode === "jwt" || mode === "minted";
  // Settings tests isolation from a dialog beside the status; onboarding walks it as the last step.
  const testable = mode !== null && mode !== "internal";
  const testButton =
    layout === "sections" && testable ? (
      <Button type="button" size="sm" variant="outline" onClick={() => setTesting(true)}>
        Test isolation
      </Button>
    ) : null;
  return (
    <div ref={scrollToLinkedStep} className="space-y-4">
      {!scopeKnown ? (
        <Skeleton className="h-8 w-full" />
      ) : done ? (
        <div className="flex flex-wrap items-center gap-3">
          <Callout variant="success" className="min-w-0 flex-1">
            Customers are set up
            {mode === "internal"
              ? ": internal only, no customers."
              : mode
                ? `: ${CUSTOMER_ACCESS_MODE_LABELS[mode].title}.`
                : "."}
          </Callout>
          {testButton}
          {arrivedDone ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-expanded={reviewing}
              onClick={() => setReviewing((open) => !open)}
            >
              {reviewing ? "Hide setup" : "Review setup"}
              <Chevron
                aria-hidden
                className={cn("size-4 transition-transform", reviewing && "rotate-180")}
              />
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Callout variant="warning" className="min-w-0 flex-1">
            Customers aren&apos;t set up yet: settle which data is per customer, then choose how
            your app knows who&apos;s signed in.{" "}
            <a
              href={`#${stepId(firstIncomplete)}`}
              className="font-medium underline underline-offset-2"
              onClick={(event) => {
                // Unfold the steps first if they were folded away, then go to the one to do.
                event.preventDefault();
                setReviewing(true);
                window.setTimeout(() =>
                  document
                    .getElementById(stepId(firstIncomplete))
                    ?.scrollIntoView({ behavior: "smooth", block: "start" }),
                );
              }}
            >
              {firstIncomplete === 1
                ? "Go to which data is per customer"
                : "Go to how your app knows who's signed in"}
            </a>
          </Callout>
          {testButton}
        </div>
      )}
      {layout === "sections" && mode !== null && mode !== "internal" ? (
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

      {/* Folded, not unmounted: step 1 is what reports whether the scope is settled.
          Opened from "Review setup", the steps sit indented under it, one group. */}
      <Collapsible open={!folded}>
        <CollapsibleContent
          forceMount
          // Mounted while folded (see above), so hidden by hand: forceMount keeps it shown.
          hidden={folded}
          className={cn("space-y-4", arrivedDone && "ml-1 border-l-2 border-border pl-5 pt-1")}
        >
          <AccessStep
            number={1}
            layout={layout}
            title="Which data is per customer"
            description="Each dataset shows every customer only their own rows, or is the same for everyone."
            docs="which-data-is-per-customer"
            done={scopeSettled}
          >
            {view.release ? (
              <>
                {scopeKnown ? null : (
                  <div aria-hidden="true" className="space-y-2">
                    <Skeleton className="h-3 w-2/3" />
                    <Skeleton className="h-9 w-full" />
                  </div>
                )}
                <CustomerScopeReview
                  release={view.release}
                  onSettledChange={setScopeSettled}
                  className="space-y-3"
                  titled={false}
                />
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
            done={mode !== null}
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
            ) : choice === "minted" || choice === "backend" ? (
              <ServerKeySetup
                key={choice}
                mode={choice}
                layout={layout}
                view={view}
                sets={sets}
                onSetsChange={setSets}
                canManage={canManage}
                onSaved={(access) => void recorded(access)}
              />
            ) : choice === "internal" ? (
              mode === "internal" ? (
                <p className="text-base text-muted-foreground">
                  Recorded as internal only
                  {view.access.completedAt
                    ? ` on ${new Date(view.access.completedAt).toLocaleDateString()}`
                    : ""}
                  . Choose another option when customers need access.
                </p>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  loading={recording.running}
                  disabled={!canManage}
                  onClick={() => void recordInternal()}
                >
                  Confirm internal only
                </Button>
              )
            ) : null}
            {mode !== null && choice !== mode ? (
              <p className="text-base text-muted-foreground">
                Currently recorded: {CUSTOMER_ACCESS_MODE_LABELS[mode].title}. It changes once you
                save the new choice.
              </p>
            ) : null}
            {error ? <ErrorNotice message={error} /> : null}
          </AccessStep>

          <AccessStep number={3} layout={layout} title="How customers are registered" done={true}>
            <TenantRegistrationForm
              settings={settings}
              canManage={canManage}
              onSaved={setSettings}
            />
          </AccessStep>

          <AccessStep
            number={4}
            layout={layout}
            title="Where your app runs"
            description="Browsers on these origins may call hypequery with a signed-in user's token."
            docs="where-your-app-runs"
            done={settings.allowedOrigins.length > 0}
          >
            {browser || mode === null ? (
              <AllowedOriginsForm settings={settings} canManage={canManage} onSaved={setSettings} />
            ) : (
              <p className="text-base text-muted-foreground">
                {mode === "backend"
                  ? "Only your server calls hypequery, so no browser origin is needed."
                  : "Internal only: no customer's browser calls hypequery."}
              </p>
            )}
          </AccessStep>

          {layout === "steps" ? (
            <AccessStep number={5} layout={layout} title="Test tenant isolation" done={false}>
              {mode === null || mode === "internal" ? (
                <p className="text-base text-muted-foreground">
                  {mode === null
                    ? "Available once you've chosen how your app knows who's signed in."
                    : "Nothing to test: internal only has no customers."}
                </p>
              ) : (
                <ProveIt mode={mode} origins={settings.allowedOrigins} canManage={canManage} />
              )}
            </AccessStep>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
