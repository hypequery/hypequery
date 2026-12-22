import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ctaEventName } from './cta-event';

test('links that leave the page count as cta_click', () => {
  assert.equal(ctaEventName('/docs/quick-start'), 'cta_click');
  assert.equal(ctaEventName('https://github.com/hypequery/hypequery'), 'cta_click');
  assert.equal(ctaEventName('/docs/quick-start#python'), 'cta_click');
});

test('in-page section links count as section_jump', () => {
  assert.equal(ctaEventName('#comparison'), 'section_jump');
});
