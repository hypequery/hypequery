import { NextResponse } from "next/server";
import { z } from "zod";

import {
  failureResponse,
  noStoreHeaders,
  uploadError,
  uploadRouteScope,
} from "@/lib/uploads/route-context";
import { createUploads, listUploads } from "@/lib/uploads/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const createSchema = z
  .object({
    files: z
      .array(
        z
          .object({
            name: z.string().min(1).max(200),
            size: z.number().int(),
            mode: z.enum(["new", "append", "replace"]).optional(),
            target: z.string().uuid().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

/** The project's uploaded files; saves the upload connection once one has loaded. */
export async function GET(request: Request) {
  const resolved = await uploadRouteScope(request, { mutation: false });
  if ("response" in resolved) return resolved.response;
  try {
    return NextResponse.json(await listUploads(resolved.scope), { headers: noStoreHeaders });
  } catch (error) {
    console.error(error);
    return uploadError(500, "Could not read uploads.");
  }
}

/** One presigned S3 POST per file, after every limit is checked. */
export async function POST(request: Request) {
  const resolved = await uploadRouteScope(request, { mutation: true });
  if ("response" in resolved) return resolved.response;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return uploadError(400, "Invalid upload request.");
  }
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return uploadError(400, "Invalid upload request.");
  try {
    const outcome = await createUploads(resolved.scope, parsed.data.files);
    if (outcome.status === "failed") return failureResponse(outcome);
    return NextResponse.json(
      { uploads: outcome.uploads },
      { status: 201, headers: noStoreHeaders },
    );
  } catch (error) {
    console.error(error);
    return uploadError(500, "Could not start the upload.");
  }
}
