/** What the host's backend returns when it mints an end-user token. */
export type EmbedToken =
  | string
  | {
      readonly token: string;
      readonly expiresAt?: string | number | Date;
      /**
       * Who the token is for, e.g. your user's ID. Optional, and not a
       * security boundary (the token is): recent results are kept while it
       * stays the same, so a refreshed token for the same person keeps them.
       * Without it, any new token value is treated as a new person.
       */
      readonly subject?: string;
    };
