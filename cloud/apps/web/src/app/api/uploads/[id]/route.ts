import { NextResponse } from "next/server";

import {
  failureResponse,
  isUploadId,
  noStoreHeaders,
  uploadError,
  uploadRouteScope,
} from "@/lib/uploads/route-context";
import { deleteUpload } from "@/lib/uploads/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

/** Deletes an uploaded file; the ingest worker drops its table. */
export async function DELETE(request: Request, { params }: Params) {
  const { id } = await params;
  if (!isUploadId(id)) return uploadError(404, "No such upload.");
  const resolved = await uploadRouteScope(request, { mutation: true });
  if ("response" in resolved) return resolved.response;
  try {
    const outcome = await deleteUpload(resolved.scope, id);
    if (outcome.status === "failed") return failureResponse(outcome);
    return NextResponse.json({ ok: true }, { headers: noStoreHeaders });
  } catch (error) {
    console.error(error);
    return uploadError(500, "Could not delete the upload.");
  }
}
