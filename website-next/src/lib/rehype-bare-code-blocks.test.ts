import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BARE_CODE_BLOCK, rehypeBareCodeBlocks } from './rehype-bare-code-blocks';

const pre = () => ({ type: 'element', tagName: 'pre', children: [] });

test('names a fence on its own, at any depth, and leaves one inside CodeBlock', () => {
  const bare = pre();
  const inTab = pre();
  const wrapped = pre();
  rehypeBareCodeBlocks()({
    type: 'root',
    children: [
      bare,
      { type: 'mdxJsxFlowElement', name: 'Tab', children: [inTab] },
      { type: 'mdxJsxFlowElement', name: 'CodeBlock', children: [{ type: 'mdxJsxFlowElement', name: 'Pre', children: [wrapped] }] },
    ],
  });
  assert.deepEqual([bare.tagName, inTab.tagName, wrapped.tagName], [BARE_CODE_BLOCK, BARE_CODE_BLOCK, 'pre']);
});
