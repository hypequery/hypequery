const REPOSITORY = 'https://github.com/hypequery/hypequery/blob/main/';
const SOURCE_DIRECTORY = 'cloud/docs/self-hosting/';

/** Each file in cloud/docs/self-hosting, in sidebar order, with what the website adds to it. */
export const SELF_HOSTING_PAGES = {
  'README.md': {
    slug: 'index',
    title: 'Run hypequery yourself',
    description: 'Run the open-source hypequery app on your own machine with Docker Compose, from a demo on your laptop to a public instance.',
  },
  'configuration.md': {
    slug: 'configuration',
    title: 'Configuration',
    description: 'Every setting a self-hosted hypequery instance reads, what it does, and how long the instance keeps data.',
  },
  'proxy-and-dns.md': {
    slug: 'proxy-and-dns',
    title: 'DNS and the proxy',
    description: 'The two DNS names a public hypequery instance needs, the bundled Caddy proxy, and how to use your own.',
  },
  'sign-in-and-email.md': {
    slug: 'sign-in-and-email',
    title: 'Sign-in and email',
    description: 'Set up single sign-on, choose who may create an account, and send email from a self-hosted hypequery instance.',
  },
  'clickhouse.md': {
    slug: 'clickhouse',
    title: 'ClickHouse on a private network',
    description: 'Let a self-hosted hypequery instance reach a ClickHouse server on your own network, and the user to give it.',
  },
  'upgrades-and-backups.md': {
    slug: 'upgrades-and-backups',
    title: 'Upgrades and backups',
    description: 'Back up, restore and upgrade a self-hosted hypequery instance, and rotate its keys.',
  },
  'telemetry.md': {
    slug: 'telemetry',
    title: 'Telemetry',
    description: 'What a self-hosted hypequery instance reports, what it never sends, and how to turn it off.',
  },
  'licence.md': {
    slug: 'licence',
    title: 'Open source and enterprise',
    description: 'What the open-source hypequery app includes, what an enterprise licence adds, and how to add a licence key.',
  },
};

/** Where a link in the guide goes on the website: another page of the guide, or the file on GitHub. */
export function websiteLink(href) {
  if (/^(?:[a-z][a-z+.-]*:|#|\/)/i.test(href)) return href;
  const [path, hash] = href.split('#', 2);
  const anchor = hash ? `#${hash}` : '';
  const page = SELF_HOSTING_PAGES[path.replace(/^\.\//, '')];
  if (page) return `/docs/self-hosting${page.slug === 'index' ? '' : `/${page.slug}`}${anchor}`;
  return `${new URL(path, `${REPOSITORY}${SOURCE_DIRECTORY}`).href}${anchor}`;
}

/** One page of the guide as the website's Markdown: frontmatter for its title, and links that work here. */
export function renderSelfHostingPage(file, markdown) {
  const { title, description } = SELF_HOSTING_PAGES[file];
  // A link can wrap over two lines, so links are rewritten across each stretch outside a code fence.
  const text = markdown.replace(/^# .+\n+/, '').split(/(^\s*```[\s\S]*?^\s*```$)/m)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(/\]\(([^)\s]+)\)/g, (_, href) => `](${websiteLink(href)})`)))
    .join('');
  return `---
title: ${JSON.stringify(title)}
description: ${JSON.stringify(description)}
---

<!-- Written from ${SOURCE_DIRECTORY}${file} by scripts/self-hosting-docs.mjs. Don't edit it here. -->

${text}`;
}
