/** The exact release for what must not change on its own: CI workflows and installed dependencies. */
export const HYPEQUERY_CLI_VERSION = "1.35.0";

/**
 * How pages name the CLI. Never plain `npx hypequery`: outside a repository
 * that has the CLI installed, npm finds no command under that name. The newest
 * 1.x, so an instance that isn't upgraded still hands out the CLI's fixes.
 */
export const HYPEQUERY_CLI_COMMAND = "npx @hypequery/cli@1";

/**
 * The same where nobody answers npm's "Ok to proceed?" on a first run: coding
 * agents, CI, and several commands pasted at once (the question would take the
 * next line as its answer).
 */
export const HYPEQUERY_CLI_UNATTENDED_COMMAND = "npx --yes @hypequery/cli@1";
