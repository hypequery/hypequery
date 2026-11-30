# Relationship measures at the data plane

Draft vectors for RFC 0015's relationship-measure rule ("Relationship
measures", including its data-plane paragraph) and the RFC 0019 resolution of
`relationship.measure` names. Both RFCs are Proposed, so these cases are review
evidence, not accepted conformance fixtures. They are not registered in the
conformance manifest.

`cases.json` holds one deployment contract (`orders` with a `belongsTo`, a
`hasOne` and a `hasMany` relationship), named visibility
`policies`, and two lists of dataset operations on `orders`. Each is invoked as
a semantic invocation 2:

- `accepted`: the data plane passes the operation to the executor unchanged.
- `rejected`: the data plane refuses it as `input-invalid` at `path`, with a
  message containing `message`. A measure the caller may not see is refused as
  `Unknown measure`, even when the rule would also refuse it.

`packages/protocol/src/deployments/relationship-measures.test.ts` checks the
rule on the contract directly.
`packages/deployment/src/relationship-measures.test.ts` runs every case through
`createDeploymentSemanticDataPlane`, and runs every accepted case again on the
portable executor. Python has no deployment data plane yet, so it runs none.
