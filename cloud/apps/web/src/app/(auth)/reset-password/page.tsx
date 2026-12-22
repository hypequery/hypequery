import { notFound } from "next/navigation";

import { ResetPassword } from "@/components/auth/reset-password";
import { serverEnvironment } from "@/lib/config/server-environment";
import { signInMethods } from "@/lib/sign-in/config";

export const dynamic = "force-dynamic";

/**
 * Password reset by mail, on an instance with passwords and mail (decision
 * 0034 §9). Without `token` it asks for the address; the emailed link comes
 * back here with one.
 */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  if (!signInMethods(serverEnvironment().signIn).passwordReset) notFound();
  const { token } = await searchParams;
  return (
    <div className="mx-auto w-full max-w-[400px]">
      <ResetPassword token={typeof token === "string" && token ? token : null} />
    </div>
  );
}
