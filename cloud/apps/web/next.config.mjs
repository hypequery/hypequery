import { fileURLToPath } from "node:url";

import { securityHeaderRules } from "./security-headers.mjs";

// The container image (apps/web/Dockerfile, decision 0027) runs Next's
// standalone server; Vercel builds without it. The trace root is the
// monorepo, so workspace packages are copied into the output.
const standalone =
  process.env.NEXT_OUTPUT === "standalone"
    ? {
        output: "standalone",
        outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
      }
    : {};

/** @type {import('next').NextConfig} */
const nextConfig = {
  ...standalone,
  // `@hypequery/mcp` resolves its own version by reading its package.json off
  // `import.meta.url` at import time. Bundling rewrites that URL, and Node's
  // fs then rejects the cross-realm URL instance, so the route fails while
  // Next collects page data. It is a Node-only package either way, so leave it
  // to the runtime resolver rather than webpack.
  serverExternalPackages: ["@hypequery/mcp", "@modelcontextprotocol/sdk"],
  async headers() {
    return securityHeaderRules();
  },
  // Pages that moved. Query strings (?draft=, ?thread=) carry over.
  async redirects() {
    return [
      {
        source: "/datasets/model/dashboards/:path*",
        destination: "/dashboards/:path*",
        permanent: true,
      },
      { source: "/datasets/model", destination: "/chat", permanent: true },
      { source: "/dashboard", destination: "/", permanent: false },
      { source: "/keys", destination: "/settings/keys", permanent: true },
      { source: "/usage", destination: "/settings/usage", permanent: true },
      { source: "/settings/deployments", destination: "/deployments", permanent: true },
      // One request opens in Logs' side panel now, so old links still land on it.
      { source: "/logs/:requestId", destination: "/logs?request=:requestId", permanent: true },
      // The set-up guides moved to the docs on hypequery.com.
      {
        source: "/apis/connect/react",
        destination: "https://hypequery.com/docs/cloud/react",
        permanent: false,
      },
      {
        source: "/apis/connect/mcp",
        destination: "https://hypequery.com/docs/cloud/mcp",
        permanent: false,
      },
      {
        source: "/apis/connect/rest",
        destination: "https://hypequery.com/docs/cloud/rest-api",
        permanent: false,
      },
      {
        source: "/apis/connect/python",
        destination: "https://hypequery.com/docs/cloud/python",
        permanent: false,
      },
      {
        source: "/apis/connect/ai-sdk",
        destination: "https://hypequery.com/docs/cloud/ai-sdk",
        permanent: false,
      },
      {
        source: "/apis/connect/chat",
        destination: "https://hypequery.com/docs/cloud/chat-embed",
        permanent: false,
      },
      { source: "/apis/connect/:path*", destination: "/apis", permanent: false },
    ];
  },
};
export default nextConfig;
