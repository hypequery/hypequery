---
"@hypequery/datasets": major
"@hypequery/mcp": patch
---

The root entry no longer exports Zod-backed schema builders and agent tools, so defining and querying datasets never loads Zod. Import `generateDatasetTools()`, `toOpenAITools()`, `toAISDKTools()`, `toMcpTools()`, `buildDatasetInputSchema()`, `buildCanonicalSemanticQuerySchemas()`, `buildClientContractQuerySchemas()`, `zodToProtocolSchema()` and the rest from `@hypequery/datasets/schemas`. `GRAIN_FUNCTIONS` is removed: grain SQL depends on the engine, so list grains with `SUPPORTED_TIME_GRAINS`. `npx hypequery upgrade` finds these imports.

Consumer-breaking: the names above are no longer exported from `@hypequery/datasets`, and `GRAIN_FUNCTIONS` is gone from it and from `@hypequery/datasets/internal`. Migration: change the import path to `@hypequery/datasets/schemas`, and replace `Object.keys(GRAIN_FUNCTIONS)` with `SUPPORTED_TIME_GRAINS`.
