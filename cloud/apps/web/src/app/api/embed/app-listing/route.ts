import {
  customerAppListingFieldsSchema,
  domainIssueMessage,
  listingConflictIssues,
} from "@/lib/customer-app/listing";
import { readCustomerAppListing, saveCustomerAppListing } from "@/lib/customer-app/listing-store";
import { embedJson, embedRequestContext, readEmbedJson } from "@/lib/embed-access/route-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function view(listing: Awaited<ReturnType<typeof readCustomerAppListing>>) {
  return listing
    ? { ...listing, discoveryDomains: [...listing.discoveryDomains] }
    : { enabled: false, displayName: "", discoveryDomains: [], revision: 0, updatedAt: null };
}

/** Whether customers can find this company in the hypequery app. */
export async function GET(request: Request) {
  const context = await embedRequestContext(request, "view");
  if (context instanceof Response) return context;
  return embedJson({ listing: view(await readCustomerAppListing(context.projectId)) });
}

/** Lists or unlists the company (Admins). Unlisting keeps existing connections. */
export async function PUT(request: Request) {
  const context = await embedRequestContext(request, "manage");
  if (context instanceof Response) return context;
  const body = await readEmbedJson(request);
  if (body instanceof Response) return body;
  const parsed = customerAppListingFieldsSchema.safeParse(body);
  if (!parsed.success) {
    return embedJson(
      { error: "Enter a display name of 3 to 80 characters and at most 20 domains." },
      400,
    );
  }
  const saved = await saveCustomerAppListing(context.projectId, parsed.data, context.userId);
  switch (saved.status) {
    case "saved":
      return embedJson({ listing: view(saved.listing) });
    case "stale":
      return embedJson(
        { error: "Someone else changed this listing. Reload it and apply your edit again." },
        409,
      );
    case "invalid-domains":
      return embedJson({ error: saved.issues.map(domainIssueMessage).join(" ") }, 400);
    case "taken":
      return embedJson(
        {
          error: listingConflictIssues(saved)
            .map((issue) => issue.message)
            .join(" "),
        },
        409,
      );
    case "sign-in-required":
      return embedJson(
        { error: "Set up customer sign-in first: listed customers sign in with your login." },
        409,
      );
  }
}
