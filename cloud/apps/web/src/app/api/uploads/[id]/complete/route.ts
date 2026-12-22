import { NextResponse } from "next/server";

import {
  failureResponse,
  isUploadId,
  noStoreHeaders,
  uploadError,
  uploadRouteScope,
} from "@/lib/uploads/route-context";
import { completeUpload } from "@/lib/uploads/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

/** The browser's POST to S3 succeeded; queue the file for the ingest worker. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  if (!isUploadId(id)) return uploadError(404, "No such upload.");
  const resolved = await uploadRouteScope(request, { mutation: true });
  if ("response" in resolved) return resolved.response;
  try {
    const outcome = await completeUpload(resolved.scope, id);
    if (outcome.status === "failed") return failureResponse(outcome);
    return NextResponse.json({ upload: outcome.upload }, { headers: noStoreHeaders });
  } catch (error) {
    console.error(error);
    return uploadError(500, "Could not queue the upload.");
  }
}
