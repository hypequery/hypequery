import { NextResponse } from "next/server";

import {
  failureResponse,
  isUploadId,
  noStoreHeaders,
  uploadError,
  uploadRouteScope,
} from "@/lib/uploads/route-context";
import { retryUploadAsText } from "@/lib/uploads/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

/** Loads a failed file again with every column as text. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  if (!isUploadId(id)) return uploadError(404, "No such upload.");
  const resolved = await uploadRouteScope(request, { mutation: true });
  if ("response" in resolved) return resolved.response;
  try {
    const outcome = await retryUploadAsText(resolved.scope, id);
    if (outcome.status === "failed") return failureResponse(outcome);
    return NextResponse.json({ upload: outcome.upload }, { headers: noStoreHeaders });
  } catch (error) {
    console.error(error);
    return uploadError(500, "Could not retry the upload.");
  }
}
