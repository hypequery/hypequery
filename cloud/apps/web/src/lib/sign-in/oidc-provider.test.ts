import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { genericOAuth } from "better-auth/plugins";
import { expect, it } from "vitest";
import { OIDC_PROVIDER_ID } from "./config";

// The sign-in button calls signIn.social for every provider, the OpenID Connect
// one included. That relies on Better Auth listing generic providers as social.
it("starts OpenID Connect sign-in through the social endpoint", async () => {
  const auth = betterAuth({
    baseURL: "http://localhost:3000",
    secret: "test-secret-that-is-long-enough-to-use",
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: OIDC_PROVIDER_ID,
            clientId: "client",
            clientSecret: "secret",
            authorizationUrl: "https://id.example.com/authorize",
            tokenUrl: "https://id.example.com/token",
          },
        ],
      }),
    ],
  });

  const response = await auth.handler(
    new Request("http://localhost:3000/api/auth/sign-in/social", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ provider: OIDC_PROVIDER_ID, callbackURL: "/" }),
    }),
  );

  expect(response.status).toBe(200);
  const { url } = (await response.json()) as { url: string };
  expect(url).toMatch(/^https:\/\/id\.example\.com\/authorize\?/);
});
