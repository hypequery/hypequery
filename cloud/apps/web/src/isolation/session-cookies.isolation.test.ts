import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hostOnlyCookieProblems } from "@/lib/http/host-only-cookie";

/**
 * A real magic-link sign-in and sign-out through the app's Better Auth
 * route, configured as production, sets only host-only cookies. Customer
 * gateways live on *.hypequery.app subdomains (decision 0007), so a Domain
 * attribute would hand an app session to hosts the app does not control.
 */

const sent = vi.hoisted(() => ({ links: [] as string[] }));
vi.mock("resend", () => ({
  Resend: class {
    emails = {
      send: async ({ text }: { text: string }) => {
        sent.links.push(text.match(/https:\/\/\S+/)![0]);
        return { data: { id: "isolation" }, error: null };
      },
    };
  },
}));

const origin = "https://app.hypequery.com";
const email = `iso-session-cookie-${crypto.randomUUID()}@example.test`;

describe("the app's session cookies", () => {
  let route: typeof import("@/app/api/auth/[...all]/route");
  let db: typeof import("@/db").db;
  let user: typeof import("@/db/schema").user;

  beforeAll(async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BETTER_AUTH_URL", origin);
    vi.stubEnv("AWS_REGION", "eu-west-1");
    vi.stubEnv("CLICKHOUSE_KMS_KEY_ID", "alias/isolation");
    route = await import("@/app/api/auth/[...all]/route");
    ({ db } = await import("@/db"));
    ({ user } = await import("@/db/schema"));
  });

  afterAll(async () => {
    await db?.delete(user).where(eq(user.email, email));
    vi.unstubAllEnvs();
  });

  it("signs in and out with Secure, HttpOnly, Lax cookies that carry no Domain", async () => {
    const setCookies: string[] = [];

    const request = await route.POST(
      new Request(`${origin}/api/auth/sign-in/magic-link`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ email, callbackURL: "/datasets" }),
      }),
    );
    expect(request.status, await request.clone().text()).toBe(200);
    setCookies.push(...request.headers.getSetCookie());
    expect(sent.links).toHaveLength(1);

    const verify = await route.GET(new Request(sent.links[0]!));
    expect(verify.status).toBe(302);
    const signedIn = verify.headers.getSetCookie();
    setCookies.push(...signedIn);
    const session = signedIn.find((cookie) =>
      cookie.startsWith("__Secure-better-auth.session_token="),
    );
    expect(session).toBeDefined();

    const signOut = await route.POST(
      new Request(`${origin}/api/auth/sign-out`, {
        method: "POST",
        headers: { origin, cookie: session!.split(";")[0]! },
      }),
    );
    expect(signOut.status, await signOut.clone().text()).toBe(200);
    setCookies.push(...signOut.headers.getSetCookie());

    expect(setCookies.length).toBeGreaterThan(1);
    expect(
      setCookies.flatMap((cookie) => hostOnlyCookieProblems(cookie, { secure: true })),
    ).toEqual([]);
  });
});
