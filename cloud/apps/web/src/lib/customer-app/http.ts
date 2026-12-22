import { NextResponse } from "next/server";
import { z } from "zod";

import { readBoundedBody } from "@/lib/http/bounded-body";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { discoverCompanies, type DiscoveryDependencies } from "./discovery";
import { admitDiscoveryRequest, type DiscoveryStep } from "./discovery-limit";
import { startAppCustomerSignIn } from "./sign-in";

/**
 * The two steps a customer takes in the app before their company's
 * sign-in: find the company, then start its sign-in. Neither needs or reads
 * an app session, and both are rate limited per client address.
 */

const MAX_BODY_BYTES = 20 * 1024;

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return JSON.parse(await readBoundedBody(request, MAX_BODY_BYTES));
  } catch {
    return null;
  }
}

/**
 * Refuses cross-site posts and callers over their rate; null when the request
 * may go on. Each step counts against its own buckets.
 */
async function gate(
  request: Request,
  admit: typeof admitDiscoveryRequest,
  step: DiscoveryStep,
): Promise<Response | null> {
  if (!isSameOriginRequest(request)) return json({ error: "Invalid request origin." }, 403);
  const admission = await admit(request.headers, { step });
  if (!admission.allowed) {
    return json({ error: "Too many requests. Wait a moment and try again." }, 429, {
      "Retry-After": String(admission.retryAfterSeconds),
    });
  }
  return null;
}

const discoverySchema = z.union([
  z.object({ email: z.string().max(320) }).strict(),
  z.object({ name: z.string().max(200) }).strict(),
]);

/** POST /api/oauth/customer/discover: listed companies for a work email or a name. */
export async function handleCustomerDiscovery(
  request: Request,
  dependencies: DiscoveryDependencies & { readonly admit?: typeof admitDiscoveryRequest } = {},
) {
  const refused = await gate(request, dependencies.admit ?? admitDiscoveryRequest, "discover");
  if (refused) return refused;
  const parsed = discoverySchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Send an email or a company name." }, 400);
  return json(await discoverCompanies(parsed.data, dependencies));
}

const startSchema = z
  .object({ oauthQuery: z.string().min(1).max(16_384), company: z.string().max(64) })
  .strict();

/** POST /api/oauth/customer/start: where the browser goes to sign in with the chosen company. */
export async function handleCustomerSignInStart(
  request: Request,
  dependencies: {
    readonly admit?: typeof admitDiscoveryRequest;
    readonly start?: typeof startAppCustomerSignIn;
  } = {},
) {
  const refused = await gate(request, dependencies.admit ?? admitDiscoveryRequest, "start");
  if (refused) return refused;
  const parsed = startSchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Invalid sign-in request." }, 400);
  const started = await (dependencies.start ?? startAppCustomerSignIn)(parsed.data);
  if (started.ok) return json({ redirectTo: started.redirectTo });
  switch (started.reason) {
    case "invalid-request":
      return json(
        { error: "This connection request expired. Return to Claude and connect again." },
        400,
      );
    case "unavailable":
      return json(
        {
          error:
            "That company can't be connected from the hypequery app. Ask them for their hypequery connection URL.",
        },
        404,
      );
    case "busy":
      return json({ error: "Too many sign-ins are in progress. Try again in a few minutes." }, 503);
  }
}
