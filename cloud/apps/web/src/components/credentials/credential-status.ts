export type CredentialStatusInput = {
  expiresAt: string | null;
  revokedAt: string | null;
};

export function isCredentialActive(credential: CredentialStatusInput, now = Date.now()) {
  return (
    !credential.revokedAt &&
    (credential.expiresAt === null || new Date(credential.expiresAt).getTime() > now)
  );
}
