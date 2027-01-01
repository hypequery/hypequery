import { OnboardingPageHeading } from "@/components/onboarding/onboarding-page-heading";
import { ONBOARDING_STEP } from "@/components/onboarding/onboarding-styles";

/** In place of setup's first step, for someone with no organisation who may not create one. */
export function OrganizationCreationRefused({
  email,
  emailVerified,
}: {
  email: string;
  emailVerified: boolean;
}) {
  return (
    <div className={ONBOARDING_STEP}>
      <OnboardingPageHeading
        title="You're not in an organisation yet"
        description={
          <div className="space-y-3">
            <p>
              Ask an organisation owner or admin to invite{" "}
              <span className="font-medium text-foreground">{email}</span>, then open the link they
              send you.
            </p>
            <p>
              Only certain people can create an organisation on this instance. If you should be one
              of them, ask whoever runs it.
              {emailVerified
                ? null
                : " Tell them your email address isn't verified: creating an organisation needs a verified one."}
            </p>
          </div>
        }
      />
    </div>
  );
}
