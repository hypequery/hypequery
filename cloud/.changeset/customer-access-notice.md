---
"hypequery-app": patch
---

Customer access shows one dismissible warning, linked to how to set a tenant key, when any API key can read every customer's rows; otherwise a neutral note says it isn't set up. "Internal only, no customers" is gone, because it never restricted anything: leave customer access unset instead. Projects that chose it now read as not set up, and the API and CLI still accept `internal`. A dataset to scope now offers "Fix this in chat" when the model was built in the app, which opens a draft with the request written; the code and CLI steps show only for models managed in code, and expand and fold.
