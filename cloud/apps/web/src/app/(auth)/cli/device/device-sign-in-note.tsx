"use client";

import { useSignInMethods } from "@/components/auth/sign-in-methods";

/** Under the sign-in form when a terminal is waiting for this approval. */
export function DeviceSignInNote() {
  const { magicLink } = useSignInMethods();
  return (
    <p className="mt-4 bg-accent-soft px-3.5 py-3 text-base leading-relaxed text-muted-foreground">
      {magicLink ? "You can open the sign-in email on any device. " : null}
      Only continue if you started this sign-in from your own terminal.
    </p>
  );
}
