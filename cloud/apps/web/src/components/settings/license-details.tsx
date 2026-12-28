import { Button } from "@/components/ui/button";
import { InlineNotice, PageContent, PageSection } from "@/components/ui/page-section";
import { ENTITLEMENT_LABELS, ENTITLEMENTS, hasEntitlement } from "@/lib/entitlements/entitlements";
import type { LicenseSummary } from "@/lib/entitlements/license";
import type { SelfHostedPlan } from "@/lib/entitlements/plans";
import { licenseDate } from "@/lib/text/license-date";

function statusText(license: LicenseSummary | null): string {
  if (!license) {
    return "This instance runs the open-source edition. It has no usage limits, and needs no licence.";
  }
  const lastDay = licenseDate(license.lastDay);
  const featuresLastDay = licenseDate(license.featuresLastDay);
  switch (license.status) {
    case "active":
      return `The enterprise licence is valid through ${lastDay}.`;
    case "ending":
      return `The enterprise licence is valid through ${lastDay}. Enterprise features stay on through ${featuresLastDay}, so there is time to renew.`;
    case "grace":
      return `The enterprise licence ended on ${lastDay}. Enterprise features turn off after ${featuresLastDay} unless it is renewed.`;
    case "expired":
      return `The enterprise licence ended on ${lastDay}, so enterprise features are off. Everything else keeps working.`;
  }
}

/** Settings › Licence: the licence's state, what it turns on, and how to set one. */
export function LicenseDetails({
  plan,
  license,
  contactUrl,
}: {
  plan: SelfHostedPlan;
  license: LicenseSummary | null;
  /** Where to ask for a licence, or to renew one. */
  contactUrl: string;
}) {
  return (
    <PageContent>
      <PageSection
        id="licence-heading"
        title="Licence"
        description="One licence covers this whole instance, and every organisation on it."
        actions={
          <Button asChild size="sm" variant="outline">
            <a href={contactUrl} target="_blank" rel="noreferrer">
              {license ? "Renew or change" : "Get a licence"}
            </a>
          </Button>
        }
      >
        <InlineNotice>{statusText(license)}</InlineNotice>
        {license ? (
          <p className="mt-3 text-base text-muted-foreground">
            Licence ID <code className="font-mono">{license.id}</code>. Quote it when you contact
            us.
          </p>
        ) : null}
      </PageSection>
      <PageSection id="licence-features-heading" title="Enterprise features" size="section">
        <ul className="divide-y divide-border text-base">
          {ENTITLEMENTS.map((entitlement) => {
            const { name, description } = ENTITLEMENT_LABELS[entitlement];
            return (
              <li key={entitlement} className="flex items-start justify-between gap-6 py-3">
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{name}</p>
                  <p className="text-muted-foreground">{description}</p>
                </div>
                <span className="shrink-0 text-muted-foreground">
                  {hasEntitlement(plan, entitlement) ? "On" : "Needs a licence"}
                </span>
              </li>
            );
          })}
        </ul>
      </PageSection>
      <PageSection
        id="licence-key-heading"
        title={license ? "Replace the key" : "Add a key"}
        size="section"
        description={
          <>
            Set <code className="font-mono">HYPEQUERY_EE_LICENSE_KEY</code> in{" "}
            <code className="font-mono">web.env</code>, then run{" "}
            <code className="font-mono">docker compose up -d</code>. The key is checked on this
            machine, without contacting us.
          </>
        }
      />
    </PageContent>
  );
}
