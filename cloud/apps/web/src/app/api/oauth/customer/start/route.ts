import { handleCustomerSignInStart } from "@/lib/customer-app/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A customer starts their company's sign-in from the hypequery app. */
export function POST(request: Request) {
  return handleCustomerSignInStart(request);
}
