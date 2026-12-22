import { handleCustomerDiscovery } from "@/lib/customer-app/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A customer finds the company whose data they want, in the hypequery app. */
export function POST(request: Request) {
  return handleCustomerDiscovery(request);
}
