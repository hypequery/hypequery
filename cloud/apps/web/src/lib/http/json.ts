import { NextResponse } from "next/server";

const noStoreHeaders = { "Cache-Control": "no-store" };

/** A JSON response no cache keeps: for member routes, whose bodies are per member and change. */
export function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStoreHeaders });
}
