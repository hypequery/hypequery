import { SignInForm } from "@/components/auth/sign-in-form";

export default function RecoverAccountPage() {
  return (
    <div className="mx-auto w-full max-w-[400px]">
      <SignInForm
        title="Recover your account"
        description="Enter your account email and we’ll send a fresh, short-lived sign-in link."
        cta="Send recovery link"
        callbackURL="/"
        newUserCallbackURL="/onboarding/organisation"
      />
    </div>
  );
}
