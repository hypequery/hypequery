import { redirect } from "next/navigation";

/** The project is named on the first step now, with the organisation and its URL. */
export default function ProjectOnboardingPage() {
  redirect("/onboarding/organisation");
}
