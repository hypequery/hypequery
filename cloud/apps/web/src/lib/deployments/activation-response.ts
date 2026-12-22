import type { DeploymentActivationError } from "@hypequery/deployment";
import { NextResponse } from "next/server";

export function noStoreJson(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export function activationErrorResponse(error: DeploymentActivationError) {
  switch (error.code) {
    case "HQ_DEPLOYMENT_ACTIVATION_INVALID_REQUEST":
    case "HQ_DEPLOYMENT_ACTIVATION_TARGET_MISMATCH":
      return noStoreJson({ error: "The activation request is invalid." }, 400);
    case "HQ_DEPLOYMENT_ACTIVATION_RELEASE_NOT_FOUND":
      return noStoreJson({ error: "The deployment release was not found." }, 404);
    case "HQ_DEPLOYMENT_ACTIVATION_RELEASE_UNAVAILABLE":
      return noStoreJson({ error: "The deployment release is temporarily unavailable." }, 503);
    default:
      return noStoreJson({ error: "Could not update the active deployment." }, 500);
  }
}
