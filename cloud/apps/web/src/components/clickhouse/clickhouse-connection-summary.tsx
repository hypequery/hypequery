import { Button } from "@/components/ui/button";
import {
  OnboardingActions,
  OnboardingBackButton,
} from "@/components/onboarding/onboarding-actions";
import { ONBOARDING_PRIMARY } from "@/components/onboarding/onboarding-styles";
import {
  readonlyLevelSummary,
  type ReadonlyAccessReport,
} from "@hypequery/onboard-engine/access-profile";
import { ConnectionCapabilityNotice } from "./connection-capability-notice";
import { ReadonlyRiskNotice } from "./readonly-risk-notice";

export type SavedConnection = {
  host: string;
  /** The default database: bare dataset sources read it. */
  database: string;
  /** Every database the app may read, the default first. */
  databases: string[];
  username: string;
  verifiedAt: string;
  /** Decision 0023: `upload` reads the hosted upload store; Settings shows its files instead. */
  origin?: "customer" | "upload";
  /** How long one query may run, in seconds; null or absent for the default (30). */
  maxQuerySeconds?: number | null;
};

export function ClickHouseConnectionSummary({
  connection,
  access,
  advancing = false,
  onReplace,
  onChangeDatabases,
  onContinue,
  onBack,
  className = "mt-9",
}: {
  connection: SavedConnection;
  /** The saved user re-checked; absent until the check returns, or if it fails. */
  access?: ReadonlyAccessReport | null;
  advancing?: boolean;
  onReplace?: () => void;
  /** Settings changes databases on their own, with the saved credential. */
  onChangeDatabases?: () => void;
  /** Onboarding moves on; Settings has nowhere to continue to. */
  onContinue?: () => void;
  /** Onboarding's shared back control, at the left of the footer. */
  onBack?: () => void;
  className?: string;
}) {
  const changeButtons = (
    <>
      {onChangeDatabases ? (
        <Button type="button" variant="outline" size="sm" onClick={onChangeDatabases}>
          Change databases
        </Button>
      ) : null}
      {onReplace ? (
        <Button type="button" variant="outline" size="sm" onClick={onReplace}>
          {onChangeDatabases ? "Change connection" : "Change connection or databases"}
        </Button>
      ) : null}
    </>
  );
  const continueButton = onContinue ? (
    <Button
      size="default"
      type="button"
      className={ONBOARDING_PRIMARY}
      loading={advancing}
      loadingText="Continuing…"
      onClick={onContinue}
    >
      Continue
    </Button>
  ) : null;
  const others = (connection.databases ?? []).filter((name) => name !== connection.database);
  return (
    <>
      <dl className={`${className} divide-y divide-border text-base`}>
        {[
          ["Host", connection.host],
          ["Default database", connection.database],
          ...(others.length ? [["Other databases", others.join(", ")]] : []),
          ["Username", connection.username],
        ].map(([label, value]) => (
          <div key={label} className="grid gap-1 py-3.5 sm:grid-cols-[120px_1fr]">
            <dt className="text-base font-medium text-text-dim">{label}</dt>
            <dd className="break-all font-mono text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      {access ? (
        <p className="mt-5 text-base text-muted-foreground">
          {readonlyLevelSummary(access.readonly)}
        </p>
      ) : null}
      {access?.capabilities ? (
        <div className="mt-5">
          <ConnectionCapabilityNotice capabilities={access.capabilities} />
        </div>
      ) : null}
      {access?.risks.length ? (
        <div className="mt-5">
          <ReadonlyRiskNotice access={access} />
        </div>
      ) : null}
      {onBack ? (
        <OnboardingActions className="mt-7" back={<OnboardingBackButton onClick={onBack} />}>
          {changeButtons}
          {continueButton}
        </OnboardingActions>
      ) : onReplace || onChangeDatabases || continueButton ? (
        <div className="mt-7 flex items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">{changeButtons}</div>
          {continueButton}
        </div>
      ) : null}
    </>
  );
}
