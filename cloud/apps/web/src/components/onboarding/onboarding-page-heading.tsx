import { PAGE_DESCRIPTION, PAGE_TITLE } from "@/components/app/page-heading";
import { OnboardingProgress } from "./onboarding-shell";

/** Every onboarding step's heading: progress, the app's page title and an optional line. */
export function OnboardingPageHeading({
  step,
  title,
  description,
}: {
  /** 1-based form step; omitted on pages outside the step sequence. */
  step?: number;
  title: string;
  description?: React.ReactNode;
}) {
  return (
    <div>
      {step ? <OnboardingProgress step={step} /> : null}
      <h1 className={PAGE_TITLE}>{title}</h1>
      {description ? <div className={`mt-1 ${PAGE_DESCRIPTION}`}>{description}</div> : null}
    </div>
  );
}
