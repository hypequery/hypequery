/** The exact release for what must not change on its own: CI workflows and installed dependencies. */
export const HYPEQUERY_CLI_VERSION = "1.35.0";

/**
 * How every page, prompt and snippet names the CLI. Never plain
 * `npx hypequery`: outside a repository that has the CLI installed, npm
 * resolves that name to another package. The newest 1.x, so an instance that
 * isn't upgraded still hands out the CLI's fixes.
 */
export const HYPEQUERY_CLI_COMMAND = "npx --yes --package=@hypequery/cli@1 hypequery";
