import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The spec the app in `cloud/` generates. */
export const SPEC_PATH = path.resolve(here, '../../../specs/cloud-api/operations-v1.json');
/** The committed generated module. */
export const GENERATED_PATH = path.resolve(here, '../src/generated/operations.ts');
/**
 * The SHA-256 of the spec `spec:update` last generated the client from. A test
 * fails when the spec no longer matches it, so a hand edit doesn't go unnoticed.
 */
export const SPEC_SOURCE_PATH = path.resolve(here, '../../../specs/cloud-api/operations-v1.source.json');
