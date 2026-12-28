import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderSelfHostingPage, websiteLink } from './self-hosting-docs-render.mjs';

test('links between the guide\'s pages stay on the website', () => {
  assert.equal(websiteLink('./configuration.md#headless-init'), '/docs/self-hosting/configuration#headless-init');
  assert.equal(websiteLink('./README.md'), '/docs/self-hosting');
});

test('links to other files go to GitHub', () => {
  assert.equal(websiteLink('../../ee/LICENSE'), 'https://github.com/hypequery/hypequery/blob/main/cloud/ee/LICENSE');
});

test('other links are left alone', () => {
  for (const href of ['https://example.com/a', '#releases', 'mailto:security@hypequery.com']) assert.equal(websiteLink(href), href);
});

test('a page loses its heading, and code is left alone', () => {
  const page = renderSelfHostingPage('telemetry.md', '# Telemetry\n\nSee [releases](./upgrades-and-backups.md).\n\n```md\n[a](./telemetry.md)\n```\n');
  assert.doesNotMatch(page, /^# /m);
  assert.match(page, /\[releases\]\(\/docs\/self-hosting\/upgrades-and-backups\)/);
  assert.match(page, /\[a\]\(\.\/telemetry\.md\)/);
});
