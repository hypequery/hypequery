import { targetForEndpointSlug } from "@/lib/endpoints/customer-target";
import { mayIssueCertificate } from "@/lib/self-hosted/certificate-ask";

export const dynamic = "force-dynamic";

/**
 * The bundled proxy's question before an on-demand certificate: is this
 * hostname a project's? 200 means yes. Nothing else is said either way.
 */
export async function GET(request: Request) {
  const hostname = new URL(request.url).searchParams.get("domain");
  const allowed = await mayIssueCertificate(hostname, {
    projectExists: async (slug) => (await targetForEndpointSlug(slug)) !== null,
  });
  return new Response(null, {
    status: allowed ? 200 : 404,
    headers: { "Cache-Control": "no-store" },
  });
}
