import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";

/**
 * Where the hosted embed's SDK calls the end-user API: the project's customer
 * domain. `HYPEQUERY_EMBED_API_ORIGIN` overrides it where customer domains
 * don't resolve (local development); `{slug}` in it is replaced.
 */
export function embedApiOrigin(
  endpointSlug: string,
  override: string | undefined = process.env.HYPEQUERY_EMBED_API_ORIGIN,
): string {
  if (!override) return customerEndpointOrigin(endpointSlug);
  return new URL(override.replaceAll("{slug}", endpointSlug)).origin;
}
