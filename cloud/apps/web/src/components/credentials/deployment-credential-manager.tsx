"use client";

import { useMemo } from "react";
import { CredentialList, CredentialSectionHeading } from "@/components/credentials/credential-list";
import { DeploymentCredentialForm } from "@/components/credentials/deployment-credential-form";
import { IssuedCredential } from "@/components/credentials/issued-credential";
import { useCredentialManager } from "@/components/credentials/use-credential-manager";
import { isCredentialActive } from "@/components/credentials/credential-status";
import { cn } from "@/lib/utils";
import { ErrorNotice } from "@/components/ui/error-notice";

type DeploymentCredentialMetadata = {
  id: string;
  label: string;
  scope: string;
  tokenPrefix: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

type IssuedDeploymentCredential = DeploymentCredentialMetadata & { token: string };

export function DeploymentCredentialManager({
  className,
  showList = true,
}: {
  className?: string;
  showList?: boolean;
}) {
  const manager = useCredentialManager<DeploymentCredentialMetadata, IssuedDeploymentCredential>({
    endpoint: "/api/deployment-credentials",
    resourceName: "deploy key",
    toMetadata: (credential) => ({ ...credential, lastUsedAt: null, revokedAt: null }),
  });
  const activeCount = useMemo(
    () => manager.credentials.filter((credential) => isCredentialActive(credential)).length,
    [manager.credentials],
  );

  return (
    <section className={cn("mt-10", className)} aria-labelledby="deployment-keys-heading">
      <CredentialSectionHeading
        id="deployment-keys-heading"
        title="Deploy keys"
        description="CLI and CI deployments to this project. Scope is fixed to deploy:submit."
        activeCount={activeCount}
      />
      {manager.issued ? (
        <div className="mt-5">
          <IssuedCredential token={manager.issued.token} secretName="HYPEQUERY_API_TOKEN" />
        </div>
      ) : (
        <DeploymentCredentialForm onCreate={manager.create} />
      )}
      {manager.error ? <ErrorNotice message={manager.error} className="mt-5" /> : null}
      {showList ? (
        <div className="mt-7">
          <CredentialList
            credentials={manager.credentials}
            loading={manager.loading}
            loadingLabel="Loading deploy keys…"
            emptyLabel="No deploy keys yet."
            isRevoking={manager.isRevoking}
            onRevoke={(credentialId) => void manager.revoke(credentialId)}
            renderDetails={(credential) => (
              <p>
                Scope: <span className="font-mono">{credential.scope}</span>
              </p>
            )}
          />
        </div>
      ) : null}
    </section>
  );
}
