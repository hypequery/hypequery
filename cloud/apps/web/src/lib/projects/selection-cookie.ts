import type { NextResponse } from "next/server";

import { publicOrigin } from "@/lib/config/public-origin";
import { DEPLOYMENT_TARGET_COOKIE } from "@/lib/projects/provisioning";

/**
 * Remembers the project a member selected in this browser.
 *
 * The cookie is Secure whenever the app is served over https. An instance on
 * `http://localhost` is a production build too, and Safari drops a Secure
 * cookie there, so its members would keep losing their selection.
 */
export function rememberSelectedProject(response: NextResponse, projectId: string) {
  const origin = publicOrigin();
  response.cookies.set(DEPLOYMENT_TARGET_COOKIE, projectId, {
    httpOnly: true,
    sameSite: "lax",
    secure: origin ? origin.startsWith("https:") : process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
}
