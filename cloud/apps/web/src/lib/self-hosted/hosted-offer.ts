import { isHostedCloud } from "@/lib/entitlements/instance";

type Environment = Readonly<Record<string, string | undefined>>;

/** Where a self-hosted instance's members ask us to run it for them (decision 0034 §13). */
export const HOSTED_OFFER_URL = "https://hypequery.com/contact-us?topic=hosting";

/** Where an Admin asks for an enterprise licence, or to renew one. */
export const ENTERPRISE_CONTACT_URL = "https://hypequery.com/contact-us?topic=enterprise";

/** Null in our hosted deployment, which is the thing on offer. */
export function hostedOfferUrl(environment: Environment = process.env): string | null {
  return isHostedCloud(environment) ? null : HOSTED_OFFER_URL;
}
