---
'@hypequery/deployment': minor
'@hypequery/protocol': minor
'@hypequery/datasets': minor
---

The deployment data plane accepts one-hop relationship measures (RFC 0015), such as `measures: ["customer.segments"]`, exactly where the datasets planner can plan them. Before, it built the allowed measures from the queried dataset's own measures only, so every `<relationship>.<measure>` was refused as `Unknown measure`, even though `@hypequery/datasets` runs them.

A qualified measure is accepted when the relationship is `queryable` and the target measure is a base aggregate that the join cannot inflate: any aggregation through `hasOne`, and only `countDistinct`, `approxCountDistinct`, `min`, `max`, `argMax` or `argMin` through `belongsTo`. Derived, window, shift, `merge` and SQL-backed target measures, ones whose field or fixed filter reads a further relationship, and anything through `hasMany` are refused with the reason at `$.operation.measures[i]`. Qualified measures can be ordered by and used in `having`. They are not calculation inputs.

Under a field-visibility policy (RFC 0019), `relationship.measure` is visible when the relationship is visible and the target's own entry lists the measure. `resolveProtocolVisibleDatasetFields` returns these names in a new `relationshipMeasures` set. A record without it shows none. A hidden measure is refused as `Unknown measure`, even when the rule would also refuse it. `projectAuthorizedDeploymentContract` now keeps, on a dataset retained only to support a join, the base measures that a published dataset may select through a join. Before, it dropped them all.

The rule is now exported from `@hypequery/protocol`: `datasetRelationshipMeasures(dataset, datasets)` lists what a dataset offers, and `relationshipMeasureRefusal(relationship, target, measure)` says why one is refused. The data plane uses it. So does the agent-safe catalog that `@hypequery/datasets` builds from a deployment contract (`projectAgentSafeCatalog`), which now lists these measures under their qualified names, as the catalog built from dataset definitions already did. That changes the catalog, and so its hash, for a dataset with a to-one relationship whose target has a selectable measure.

Consumer-breaking: no. `ProtocolVisibleDatasetFields` gains an optional `relationshipMeasures` field, and `@hypequery/protocol` gains the two exports above and the `ProtocolRelationshipMeasure` type.
