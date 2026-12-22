import { NextResponse } from "next/server";

import {
  BILLING_RETURN_PATH,
  NO_STORE,
  answeringStripeErrors,
  appOrigin,
  authorizeBillingRequest,
  billingError,
} from "@/ee/billing/billing-request";
import { readOrganizationSubscription } from "@/ee/billing/subscription-store";

/**
 * Opens the Stripe Customer Portal for the organisation's customer:
 * upgrade, downgrade, switch interval, cancel, payment method and invoices.
 * Admins only. Which of those the portal offers is set in Stripe.
 */
export async function POST(request: Request): Promise<Response> {
  const authorized = await authorizeBillingRequest(request);
  if (!authorized.ok) return authorized.response;
  const { context, billing } = authorized;

  const stored = await readOrganizationSubscription(context.organization.id);
  const customer = stored?.stripeCustomerId;
  if (!customer) {
    return billingError("This organisation has no billing account yet. Choose a plan first.", 409);
  }
  return answeringStripeErrors(async () => {
    const session = await billing.stripe.billingPortal.sessions.create({
      customer,
      return_url: `${appOrigin()}${BILLING_RETURN_PATH}`,
    });
    return NextResponse.json({ url: session.url }, { headers: NO_STORE });
  });
}
