import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReactElement } from 'react';
import {
  DeployWaitlist,
  TryWithCsv,
  waitlistCopy,
  waitlistOpened,
  waitlistSubmitted,
  type WaitlistOpenDetail,
} from './DeployWaitlist';

type ButtonProps = { onClick: () => void; children: unknown };

/** Resolves a button component to its <button> element (these components use no hooks). */
function button(element: ReactElement): ReactElement<ButtonProps> {
  let current = element as ReactElement<Record<string, unknown>>;
  while (typeof current.type === 'function') {
    current = (current.type as (props: unknown) => ReactElement<Record<string, unknown>>)(current.props);
  }
  assert.equal(current.type, 'button');
  return current as unknown as ReactElement<ButtonProps>;
}

/** Clicks a button and returns the detail of the open-waitlist event it dispatched. */
function click(element: ReactElement): WaitlistOpenDetail {
  const events: Event[] = [];
  const original = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { dispatchEvent: (event: Event) => { events.push(event); return true; } };
  try {
    button(element).props.onClick();
  } finally {
    (globalThis as { window?: unknown }).window = original;
  }
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'hypequery:open-waitlist');
  return (events[0] as CustomEvent<WaitlistOpenDetail>).detail;
}

test('the waitlist button opens with the deploy intent and the CSV button with the csv intent', () => {
  assert.deepEqual(click(<DeployWaitlist location="hero" />), { location: 'hero', intent: 'deploy' });
  assert.deepEqual(click(<TryWithCsv location="hero" />), { location: 'hero', intent: 'csv' });
  assert.deepEqual(click(<TryWithCsv location="final" />), { location: 'final', intent: 'csv' });
  assert.equal(button(<DeployWaitlist location="hero" />).props.children, 'Join the cloud waitlist');
  assert.equal(button(<TryWithCsv location="hero" />).props.children, 'Try it with a CSV');
});

test('opening records the page, intent and button, keeping existing deploy sources', () => {
  assert.deepEqual(waitlistOpened('/', { location: 'hero', intent: 'deploy' }), { source: 'homepage-deploy-hero', page: '/', intent: 'deploy' });
  assert.deepEqual(waitlistOpened('/docs/cloud/overview', { location: 'cloud-notice', intent: 'deploy' }), {
    source: 'docs-deploy-cloud-notice',
    page: '/docs/cloud/overview',
    intent: 'deploy',
  });
  assert.deepEqual(waitlistOpened('/', { location: 'hero', intent: 'csv' }), { source: 'homepage-csv-hero', page: '/', intent: 'csv' });
});

test('reopening with the other intent switches the source, copy and submitted fields', () => {
  const data = new FormData();
  data.set('email', 'someone@example.com');
  data.set('design_partner', 'yes');
  data.set('additional_context', 'free text');

  const csv = waitlistOpened('/', { location: 'final', intent: 'csv' });
  assert.equal(waitlistCopy(csv.intent).title, 'Try hypequery with a CSV.');
  assert.equal(waitlistCopy(csv.intent).submit, 'Request access →');
  assert.deepEqual(waitlistSubmitted(csv, '/', data), { source: 'homepage-csv-final', intent: 'csv', page: '/', design_partner: true });

  const deploy = waitlistOpened('/', { location: 'final', intent: 'deploy' });
  assert.equal(waitlistCopy(deploy.intent).title, 'Get early access to hypequery cloud.');
  assert.equal(waitlistCopy(deploy.intent).submit, 'Join the cloud waitlist →');
  assert.deepEqual(waitlistSubmitted(deploy, '/', new FormData()), { source: 'homepage-deploy-final', intent: 'deploy', page: '/', design_partner: false });
});

test('submission analytics never include the email or free text', () => {
  const data = new FormData();
  data.set('email', 'someone@example.com');
  data.set('additional_context', 'free text');
  const details = waitlistSubmitted({ source: 'homepage-csv-hero', intent: 'csv' }, '/', data);
  assert.deepEqual(Object.keys(details).sort(), ['design_partner', 'intent', 'page', 'source']);
  assert.ok(!JSON.stringify(details).includes('someone@example.com'));
});
