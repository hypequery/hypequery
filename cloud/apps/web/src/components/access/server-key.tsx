import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { CustomerAccessMode } from "@/lib/customer-access/access-mode";
import type { CustomerAccessView } from "@/lib/customer-access/client";

/**
 * The key the app's server calls hypequery with, for any customer. Keys are
 * created and managed on the Keys page only; this shows the one in use.
 */
export function ServerKey({
  mode,
  credential,
}: {
  /** The saved choice of how the app knows who's signed in. */
  mode: CustomerAccessMode | null;
  credential: CustomerAccessView["access"]["credential"];
}) {
  if (mode === "jwt")
    return (
      <p className="text-base text-muted-foreground">
        Not needed: your users&apos; own tokens are used.
      </p>
    );
  return (
    <>
      {credential ? (
        <p className="text-base text-muted-foreground">
          <span className="font-medium text-foreground">{credential.label}</span>{" "}
          <code className="font-mono">{credential.tokenPrefix}</code>
          {credential.active ? "" : " (revoked or expired)"}
        </p>
      ) : null}
      <Button asChild size="sm" variant="outline">
        <Link href="/settings/keys">{credential?.active ? "Manage keys" : "Create a key"}</Link>
      </Button>
    </>
  );
}
