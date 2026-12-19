---
'@hypequery/cli': patch
---

Rerunning `hypequery init` with real connection settings now replaces a placeholder `.env` section in full. Before, the placeholder note stopped the replacement and the old placeholder values stayed last in the file, so they won.
