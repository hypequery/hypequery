---
"hypequery-app": patch
---

Customer access shows one dismissible warning, linked to how to set a tenant key, when any API key can read every customer's rows; otherwise a neutral note says it isn't set up. "Internal only, no customers" is gone, because it never restricted anything: leave customer access unset instead. Projects that chose it now read as not set up, and the API and CLI still accept `internal`. The list of datasets says which ones aren't scoped to each customer, without the code and CLI steps.
