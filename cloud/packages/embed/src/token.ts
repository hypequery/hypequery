/** What the host's backend returns when it mints an end-user token. */
export type EmbedToken =
  string | { readonly token: string; readonly expiresAt?: string | number | Date };
