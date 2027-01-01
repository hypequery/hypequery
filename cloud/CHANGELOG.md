# hypequery-app

## 1.0.0-rc.1

### Minor Changes

- 27e4a2e: A dataset without a tenant key is only a warning now, which can be dismissed until the next release. "It's shared on purpose" is gone from Customer access, earlier confirmations are ignored, and onboarding can finish without settling it. `customerScope.confirmShared` is refused.
- 9a1f5e9: The Data Model page has a setting for each dataset's tenant key, so you can limit it to each customer without the assistant. The warning in Review & publish links to it. On an instance with no Anthropic key, chat now says so before you write a question.
- c2ba1b8: On wide screens, the dashboard tile editor and a chat answer's "Edit chart, fields or filters" pick the dataset, measures and groups from a list on the left, with search, in place of the "From", "Show" and "by" rows. Everything set on one measure opens from its row there: its own filter, its options, and ratios of two measures. A filtered measure stays in the list with its condition under its name. On narrow screens the editor's controls no longer overlap the preview. With the list there, the editor opens on Filters, then Data. A tile with nothing picked reads "Untitled tile", not the dataset's name.
- de2bc9c: Review & publish warns when a dataset holds customers' rows but isn't scoped to each customer, so any API key could read all of them. It also finds a customer column the dataset leaves out, from the scanned tables, and so does Customer access. It names the dataset and column, says how to scope it, and repeats the warning in the confirmation. It never blocks publishing.

### Patch Changes

- a6d2fd3: Customer access shows one dismissible warning, linked to how to set a tenant key, when any API key can read every customer's rows; otherwise a neutral note says it isn't set up. "Internal only, no customers" is gone, because it never restricted anything: leave customer access unset instead. Projects that chose it now read as not set up, and the API and CLI still accept `internal`. The list of datasets says which ones aren't scoped to each customer, without the code and CLI steps.
- 3207539: Connect says its MCP address is for your team, and Customer access says its MCP address is for your customers.
- 234bacb: Settings › Projects has a "New project" button beside the title, which opens a dialog to name it, instead of a form under the list.
- 3d11c3e: A tile's SQL and code in chat answers now have syntax colours and a monospace font, in the same code block as the rest of the app. SQL colours cover grouping, ordering, limits, joins, functions and quoted names.
- 4769ee2: The draft menu shows "Edit draft" only on pages where it leads somewhere, and says there's nothing to publish yet instead of asking for a save, which happens by itself. The empty Dashboards page shows just the "New dashboard" card.
- d319d29: Setup pages, prompts and the deploy workflow name the CLI by a shorter command, `npx @hypequery/cli@1`.

## 1.0.0-rc.0

### Major Changes

- 6eb2613: First release of the self-hosted hypequery app.
