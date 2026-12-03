---
'@hypequery/cli': patch
'@hypequery/cloud-client': patch
---

The default Cloud URL is now `https://app.hypequery.com`, the host production Cloud runs on. The previous default, `https://cloud.hypequery.com`, has no DNS record, so `hypequery login`, `deploy` and the other Cloud commands, and `createCloudClient` without a `baseUrl`, failed unless `HYPEQUERY_CLOUD_URL` or `baseUrl` was set. `DEFAULT_CLOUD_URL` changes value; nothing is removed.
