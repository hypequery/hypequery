/**
 * The two-week hosted MCP test (from 2026-12-19): /clickhouse-mcp leads with
 * "connect ClickHouse to Claude" on hypequery Cloud instead of the self-hosted
 * quickstart. Off unless NEXT_PUBLIC_MCP_CLOUD_TEST is "1", so the page is
 * unchanged until Cloud sign-up is open. Remove after the test.
 *
 * The UTM parameters reach Cloud's PostHog as event properties on the login
 * page view; Cloud's onboarding-funnel doc reads the test from them.
 */
export const CLOUD_MCP_TEST_ENABLED = process.env.NEXT_PUBLIC_MCP_CLOUD_TEST === '1';

export const CLOUD_MCP_SIGNUP_URL =
  'https://app.hypequery.com/login?utm_source=hypequery&utm_medium=website&utm_campaign=clickhouse-mcp-test';
