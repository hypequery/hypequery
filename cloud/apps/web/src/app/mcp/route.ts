import { handleConnectorRequest } from "@/lib/connector/route";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = handleConnectorRequest;
export const GET = handleConnectorRequest;
export const DELETE = handleConnectorRequest;
export const OPTIONS = handleConnectorRequest;
