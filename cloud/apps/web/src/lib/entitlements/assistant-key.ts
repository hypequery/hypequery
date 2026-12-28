import { isHostedCloud } from "./instance";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * What a member is told when the assistant has no Anthropic API key. On a
 * self-hosted instance the reader may be the operator, who can fix it, so the
 * setting is named.
 */
export function assistantNotConfiguredMessage(environment: Environment = process.env): string {
  return isHostedCloud(environment)
    ? "The AI assistant is not configured."
    : "The AI assistant needs an Anthropic API key: set ANTHROPIC_API_KEY for the web service.";
}

/** What setup says before the first question, or null when the assistant can answer. */
export function assistantUnavailable(environment: Environment = process.env): string | null {
  return environment.ANTHROPIC_API_KEY?.trim() ? null : assistantNotConfiguredMessage(environment);
}
