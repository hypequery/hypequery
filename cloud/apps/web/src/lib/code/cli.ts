export const HYPEQUERY_CLI_VERSION = "1.35.0";

/**
 * How every page, prompt and snippet names the CLI. Never plain
 * `npx hypequery`: outside a repository that has the CLI installed, npm
 * resolves that name to another package.
 */
export const HYPEQUERY_CLI_COMMAND = `npx --yes --package=@hypequery/cli@${HYPEQUERY_CLI_VERSION} hypequery`;
