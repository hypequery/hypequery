import type { ReactNode } from "react";

import { BrandLogo } from "@/components/app/brand-logo";
import { ThemeToggle } from "@/components/app/theme-toggle";
import { SignInMethodsProvider } from "@/components/auth/sign-in-methods";
import { serverEnvironment } from "@/lib/config/server-environment";
import { appLegalLinks } from "@/lib/endpoints/app-listing";
import { signInMethods } from "@/lib/sign-in/config";

// Sign-in methods and legal links are read per request, so one image serves
// any operator's configuration (decision 0034).
export const dynamic = "force-dynamic";

/** Published on the marketing site; the app has no pages of its own for them. */
const DEFAULT_TERMS_URL = "https://hypequery.com/terms";
const DEFAULT_PRIVACY_URL = "https://hypequery.com/privacy";

export default function AuthLayout({ children }: { children: ReactNode }) {
  const methods = signInMethods(serverEnvironment().signIn);
  const links = appLegalLinks();
  // Our terms cover our hosted service. A self-hosted instance links its own
  // (HYPEQUERY_TERMS_URL, HYPEQUERY_PRIVACY_POLICY_URL), or none.
  const termsOfServiceUrl = links.termsOfServiceUrl ?? (methods.hosted ? DEFAULT_TERMS_URL : null);
  const privacyPolicyUrl = links.privacyPolicyUrl ?? (methods.hosted ? DEFAULT_PRIVACY_URL : null);
  return (
    <div className="fixed inset-0 overflow-y-auto overscroll-none bg-bg">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-[0.045]"
        style={{
          backgroundImage:
            "linear-gradient(var(--text) 1px, transparent 1px), linear-gradient(90deg, var(--text) 1px, transparent 1px)",
          backgroundSize: "56px 56px",
          maskImage: "radial-gradient(ellipse 85% 85% at 50% 45%, black 30%, transparent 85%)",
        }}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          background: "radial-gradient(circle at 50% 42%, var(--accent-soft), transparent 34%)",
        }}
      />

      {/* A column, so the footer follows the content: on a short phone (or with
          the keyboard open) it sits below the form instead of over it. */}
      <div className="relative z-10 flex min-h-full flex-col">
        <header className="flex h-16 shrink-0 items-center px-6 sm:px-10">
          <BrandLogo />
        </header>

        <main className="flex flex-1 items-center justify-center px-5 py-8 sm:px-8 sm:py-12">
          <div className="w-full">
            <SignInMethodsProvider methods={methods}>{children}</SignInMethodsProvider>
          </div>
        </main>

        <footer className="relative flex flex-col items-center gap-4 px-6 pb-6 pt-2 text-center text-base text-text-dim sm:px-36">
          {termsOfServiceUrl && privacyPolicyUrl ? (
            <p>
              By signing in, you agree to our{" "}
              <a
                href={termsOfServiceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-muted-foreground underline decoration-border-strong underline-offset-4 transition hover:text-foreground hover:decoration-foreground"
              >
                Terms of Service
              </a>{" "}
              and{" "}
              <a
                href={privacyPolicyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-muted-foreground underline decoration-border-strong underline-offset-4 transition hover:text-foreground hover:decoration-foreground"
              >
                Privacy Policy
              </a>
              .
            </p>
          ) : null}
          {/* Under the text on phones; in the corner from sm up, as before. */}
          <div className="sm:absolute sm:bottom-5 sm:right-5">
            <ThemeToggle />
          </div>
        </footer>
      </div>
    </div>
  );
}
