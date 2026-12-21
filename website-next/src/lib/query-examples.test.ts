import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasQueryExamples } from './query-examples';

test('posts with SQL, TypeScript or Python code blocks have query examples', () => {
  assert.equal(hasQueryExamples('Intro\n\n```sql\nSELECT 1\n```'), true);
  assert.equal(hasQueryExamples('```ts\nconst q = db.table("events");\n```'), true);
  assert.equal(hasQueryExamples('```Python\nclient.query()\n```'), true);
});

test('posts with only prose, shell or config blocks do not', () => {
  assert.equal(hasQueryExamples('A case study with no code.'), false);
  assert.equal(hasQueryExamples('```bash\nnpx @hypequery/mcp\n```\n\n```json\n{}\n```'), false);
  assert.equal(hasQueryExamples('Mentions ```sql inline but no block'), false);
});
