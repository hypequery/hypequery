import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { headers } from "next/headers";
import { Toaster } from "@/components/ui/sonner";
import { NONCE_HEADER } from "../../security-headers.mjs";
import "./globals.css";

/** Inter: a plain UI face that stays readable at the 14px body size. */
const sans = Inter({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(
    process.env.NEXT_PUBLIC_APP_URL || process.env.BETTER_AUTH_URL || "http://localhost:3000",
  ),
  title: {
    default: "hypequery",
    template: "%s · hypequery",
  },
  description: "Customer-facing analytics on ClickHouse.",
  applicationName: "hypequery",
  icons: {
    // The logo mark in the primary colour, whatever the browser's theme. All
    // icons are square; Google Search wants multiples of 48px.
    icon: [
      { url: "/favicon.ico", sizes: "16x16 32x32 48x48" },
      { url: "/hypequery-mark.svg", type: "image/svg+xml" },
      { url: "/favicon-48x48.png", type: "image/png", sizes: "48x48" },
      { url: "/favicon-96x96.png", type: "image/png", sizes: "96x96" },
      { url: "/icon-192.png", type: "image/png", sizes: "192x192" },
    ],
    apple: "/apple-touch-icon.png",
  },
  openGraph: {
    type: "website",
    siteName: "hypequery",
    title: "hypequery",
    description: "Customer-facing analytics on ClickHouse.",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "hypequery",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "hypequery",
    description: "Customer-facing analytics on ClickHouse.",
    images: ["/og-image.png"],
  },
};

const THEME_STORAGE_KEY = "hypequery-theme";

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Scripts run only with the middleware's per-request nonce. Reading
  // it renders every page per request, which a nonce needs.
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning className={sans.variable}>
      <head>
        {/*
          A plain inline script, run while the HTML is parsed: the theme is set before
          the first paint, so streamed loading states are already in it. next/script
          runs later, after hydration starts.
        */}
        <script
          id="hypequery-theme-init"
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: `(() => {
  try {
    const key = ${JSON.stringify(THEME_STORAGE_KEY)};
    const stored = window.localStorage.getItem(key);
    const mode = stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system';
    const resolved = mode === 'system'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : mode;
    document.documentElement.classList.toggle('dark', resolved === 'dark');
    document.documentElement.dataset.theme = resolved;
  } catch {}
})();`,
          }}
        />
      </head>
      <body className="h-dvh overflow-hidden bg-bg text-text antialiased">
        {children}
        <Toaster />
      </body>
    </html>
  );
}
