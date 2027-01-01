import type { Metadata } from 'next';
import Link from 'next/link';
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from 'fumadocs-ui/layouts/notebook/page';
import { Card, Cards } from 'fumadocs-ui/components/card';
import { AppWindow, Server } from 'lucide-react';
import { SiPython, SiTypescript } from 'react-icons/si';
import { absoluteUrl, ogImage } from '@/lib/site';

const title = 'hypequery documentation';
const description =
  'Open-source analytics for ClickHouse. Run the self-hosted app for dashboards, AI chat, embeds, an API and MCP, or build with the TypeScript and Python SDKs.';

export const metadata: Metadata = {
  // Absolute: the root "%s | hypequery" template would repeat the product name.
  title: { absolute: title },
  description,
  alternates: { canonical: absoluteUrl('/docs') },
  openGraph: { type: 'website', url: absoluteUrl('/docs'), title, description, images: ogImage(title) },
  twitter: { card: 'summary_large_image', title, description },
};

/** The language-neutral docs entry point: what hypequery is, then a choice of the app or the SDKs. */
export default function DocsHome() {
  // No breadcrumb: fumadocs would label the docs root with its first sidebar folder ("Getting started").
  return (
    <DocsPage breadcrumb={{ enabled: false }}>
      <DocsTitle>{title}</DocsTitle>
      <DocsDescription>{description}</DocsDescription>
      <DocsBody>
        <p>
          hypequery is open-source analytics for ClickHouse. You describe your data once: the fields people group by, the
          numbers they ask for, and the column that says which customer a row belongs to. Dashboards, AI chat, APIs and
          agents all use that one definition, so a number means the same thing everywhere and each customer sees only
          their own rows.
        </p>

        <h2>Run the app</h2>
        <p>
          A finished product you host yourself with Docker: chat and dashboards for your team, embeds for your customers,
          a REST API and an MCP server. It is free to use in production.
        </p>
        <Cards>
          <Card
            icon={<AppWindow className="text-fd-primary" />}
            title="Quick start"
            href="/docs/app/quick-start"
            description="Start the app on your machine with a sample ClickHouse, publish a model and query it."
          />
          <Card
            icon={<Server className="text-fd-primary" />}
            title="Self-hosting"
            href="/docs/self-hosting"
            description="Put it on your own domain: configuration, sign-in, upgrades and backups."
          />
          <Card title="How the app works" href="/docs/app" description="Datasets, customers, releases and endpoints on one page." />
          <Card title="Embed it in your product" href="/docs/app/embed" description="Chat and dashboards in your own pages, scoped to each customer." />
        </Cards>

        <h2>Or build with the SDKs</h2>
        <p>
          The same definitions as libraries inside your own backend, with nothing else to run. You can{' '}
          <Link href="/docs/app/deploy">deploy them to the app</Link> later.{' '}
          <Link href="/docs/app-or-sdks">App or SDKs?</Link> compares the two.
        </p>
        <Cards>
          <Card
            icon={<SiTypescript className="text-[#3178c6]" />}
            title="TypeScript"
            href="/docs/introduction"
            description="The full toolkit: datasets, a type-safe query builder, Serve APIs for Node, Next.js, Bun, Deno and Workers, typed React hooks, the MCP server, and the CLI."
          />
          <Card
            icon={<SiPython className="text-[#3776ab]" />}
            title="Python (beta)"
            href="/docs/python"
            description="Datasets and Serve for FastAPI, Django, Flask, or any ASGI or WSGI server, typed DataFrames, and the CLI. The same React hooks and MCP server work against it."
          />
        </Cards>

        <h2>How the SDKs fit together</h2>
        <ol>
          <li>
            <strong>Define datasets</strong> in code, next to your application, and review them in pull requests
            like any other change.
          </li>
          <li>
            <strong>Query them in-process</strong> from jobs, reports, notebooks, and your own routes, scoped to a
            tenant.
          </li>
          <li>
            <strong>Serve them over HTTP</strong> when another consumer needs them: authenticated endpoints with
            OpenAPI, mounted in the framework you already run.
          </li>
          <li>
            <strong>Connect clients</strong> to those endpoints: typed{' '}
            <Link href="/docs/react/getting-started">React hooks</Link> for dashboards and the{' '}
            <Link href="/docs/mcp/overview">MCP server</Link> for agents. Both work whether the backend is TypeScript or
            Python.
          </li>
        </ol>

        <h2>Learn more</h2>
        <Cards>
          <Card title="What is hypequery" href="/docs/what-is-hypequery" description="A precise definition, the packages, how it compares, and release status." />
          <Card title="Why hypequery" href="/docs/why-hypequery" description="The problem it solves, who it fits, and when to pick something else." />
          <Card title="Core concepts" href="/docs/core-concepts" description="Datasets, serving, and clients, and how they relate." />
        </Cards>
      </DocsBody>
    </DocsPage>
  );
}
