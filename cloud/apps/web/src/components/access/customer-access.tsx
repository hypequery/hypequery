"use client";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  RiArrowDownSLine as Chevron,
  RiCheckboxCircleLine as Done,
  RiCloseLine as Close,
} from "@remixicon/react";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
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
import { errorMessage } from "@/lib/client/error-message";
import { plural } from "@/lib/text/format";
import { cn } from "@/lib/utils";
import { AllowedOriginsForm, TenantRegistrationForm } from "./allowed-origins-form";
import { IdentityProviderForm } from "./identity-provider-form";
import { ProveIt } from "./prove-it";
import { ServerKeySetup } from "./server-key-setup";
import { ErrorNotice } from "@/components/ui/error-notice";
import { ExternalLink } from "@/components/ui/external-link";

const dismissedKey = (release: string) => `hq:unscoped-data-dismissed:${release}`;

/** Whether this browser dismissed the warning for this release; a new release warns again. */
function warningDismissed(release: string | null) {
  if (release === null) return false;
  try {
    return window.localStorage.getItem(dismissedKey(release)) === "1";
  } catch {
    return false;
  }
}

function dismissWarning(release: string | null) {
  if (release === null) return;
  try {
    window.localStorage.setItem(dismissedKey(release), "1");
  } catch {
    /* Without storage it stays dismissed for this visit. */
  }
}

/** A step's heading id, which the "Not set up" note links to. */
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
  const [dismissedNow, setDismissedNow] = useState(false);
  // Whether setup was already complete when the page first knew; then the steps start folded away.
  const [arrivedDone, setArrivedDone] = useState<boolean | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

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
  const scopeKnown = view !== null && (view.release === null || unscoped !== undefined);
  const release = view?.release ?? null;
  const warned = Boolean(unscoped) && !dismissedNow && !warningDismissed(release);
  const done = mode !== null;
  if (scopeKnown && arrivedDone === null) setArrivedDone(done && !warned);
  // Only finished setup folds away, so a step left to do is always on the page.
  const folded = arrivedDone === true && done && !reviewing;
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

  // Settings tests isolation from a dialog beside the status; onboarding walks it as the last step.
  const testable = mode !== null;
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
      ) : warned ? (
        <div className="flex flex-wrap items-center gap-3">
          <Callout variant="warning" className="min-w-0 flex-1 items-center">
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
                onClick={() => {
                  dismissWarning(release);
                  setDismissedNow(true);
                }}
              >
                <Close aria-hidden className="size-4" />
              </IconButton>
            </span>
          </Callout>
          {testButton}
        </div>
      ) : done ? (
        <div className="flex flex-wrap items-center gap-3">
          <Callout variant="success" className="min-w-0 flex-1">
            Customers are set up
            {mode ? `: ${CUSTOMER_ACCESS_MODE_LABELS[mode].title}.` : "."}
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
        <Callout className="min-w-0 flex-1">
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

      {/* Folded, not unmounted: step 1 is what reports the datasets without a tenant key.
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
            done={release !== null && unscoped === 0}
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
                  onLoaded={setUnscoped}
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
            ) : null}
            {mode !== null && choice !== mode ? (
              <p className="text-base text-muted-foreground">
                Currently recorded: {CUSTOMER_ACCESS_MODE_LABELS[mode].title}. It changes once you
                save the new choice.
              </p>
            ) : null}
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
            {mode !== "backend" ? (
              <AllowedOriginsForm settings={settings} canManage={canManage} onSaved={setSettings} />
            ) : (
              <p className="text-base text-muted-foreground">
                Only your server calls hypequery, so no browser origin is needed.
              </p>
            )}
          </AccessStep>

          {layout === "steps" ? (
            <AccessStep number={5} layout={layout} title="Test tenant isolation" done={false}>
              {mode === null ? (
                <p className="text-base text-muted-foreground">
                  Available once you&apos;ve chosen how your app knows who&apos;s signed in.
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
