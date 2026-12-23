"use client";

import { useEffect, useState } from "react";
import { useAsyncAction } from "@/lib/client/use-async-action";

type CredentialIdentity = { id: string; revokedAt: string | null };

export function useCredentialManager<
  Metadata extends CredentialIdentity,
  Issued extends { id: string; token: string },
>({
  endpoint,
  resourceName,
  toMetadata,
}: {
  endpoint: string;
  resourceName: string;
  toMetadata: (credential: Issued) => Metadata;
}) {
  const [credentials, setCredentials] = useState<Metadata[]>([]);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Creating runs once at a time; each row revokes on its own, so one finishing
  // never clears another's spinner or lets it be clicked twice.
  const creating = useAsyncAction({ fallback: `Could not create the ${resourceName}.` });
  const revoking = useAsyncAction({ fallback: `Could not revoke the ${resourceName}.` });
  const error = revoking.error ?? creating.error ?? loadError;

  useEffect(() => {
    let active = true;
    void fetch(endpoint, { cache: "no-store" })
      .then(async (response) => {
        const result = (await response.json()) as { credentials?: Metadata[]; error?: string };
        if (!response.ok || !result.credentials) {
          throw new Error(result.error ?? `Could not load ${resourceName}.`);
        }
        if (active) setCredentials(result.credentials);
      })
      .catch((requestError: unknown) => {
        if (active) setLoadError(errorMessage(requestError, `Could not load ${resourceName}.`));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [endpoint, resourceName]);

  async function create(payload: unknown) {
    revoking.reset();
    const created = await creating.run(async () => {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = (await response.json()) as { credential?: Issued; error?: string };
      if (!response.ok || !result.credential) {
        throw new Error(result.error ?? `Could not create the ${resourceName}.`);
      }
      setIssued(result.credential);
      setCredentials((current) => [toMetadata(result.credential as Issued), ...current]);
      return true;
    });
    return created ?? false;
  }

  function revoke(credentialId: string) {
    creating.reset();
    return revoking.run(
      async () => {
        const response = await fetch(`${endpoint}/${encodeURIComponent(credentialId)}`, {
          method: "DELETE",
        });
        const result = (await response.json()) as { revoked?: boolean; error?: string };
        if (!response.ok || !result.revoked) {
          throw new Error(result.error ?? `Could not revoke the ${resourceName}.`);
        }
        const revokedAt = new Date().toISOString();
        setCredentials((current) =>
          current.map((credential) =>
            credential.id === credentialId ? { ...credential, revokedAt } : credential,
          ),
        );
        // The token shown may have changed since this revoke started.
        setIssued((current) => (current?.id === credentialId ? null : current));
      },
      { key: credentialId },
    );
  }

  return {
    credentials,
    issued,
    loading,
    /** The latest revoke still running; prefer `isRevoking` when several rows may be. */
    revokingId: revoking.runningKeys.at(-1) ?? null,
    isRevoking: revoking.isRunning,
    error,
    create,
    revoke,
  };
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}
