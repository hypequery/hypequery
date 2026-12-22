import { PYTHON_BUNDLE_PATH } from "./cli-instructions";

export type PublicationLanguage = "typescript" | "python";

/** The entrypoint `hypequery deploy analytics/cloud.ts` loads. */
export const TYPESCRIPT_CLOUD_PUBLICATION = `import { publishToCloud } from "@hypequery/datasets";
import { datasets } from "./datasets.js";

export const cloud = publishToCloud({
  datasets,
  // Empty roles and scopes still require authentication, but let any
  // authenticated caller read every dataset. A dataset without tenantKey shows
  // every customer's rows; review both in hypequery under Settings › Customer access › Setup.
  access: { roles: [], scopes: [] },
});`;

/**
 * The Python SDK has no \`publish_to_cloud\` yet, so this script builds the same
 * endpoint policy \`publishToCloud\` does and writes the bundle for the CLI to
 * submit. Checked against hypequery 0.1.0b6, @hypequery/datasets 0.32.0 and
 * @hypequery/cli 1.26.0: for the same model, tenanted or not and with or
 * without a result limit, it writes a bundle byte-identical to
 * \`hypequery deployment:build analytics/cloud.ts\`. Keep the two in step.
 */
export const PYTHON_CLOUD_PUBLICATION = `import shutil

from hypequery.datasets import create_dataset_registry, write_dataset_bundle

from analytics.datasets import orders

BUNDLE = "${PYTHON_BUNDLE_PATH}"

# Every dataset to publish. Datasets they join to must be registered too.
datasets = [orders]

# Empty roles and scopes still require authentication, but let any
# authenticated caller read every dataset. A dataset without tenant_key shows
# every customer's rows; review both in hypequery under Settings › Customer access › Setup.
access = {"kind": "authenticated", "roles": [], "scopes": []}


def endpoint(dataset):
    max_rows = dataset.limits.max_result_size if dataset.limits else None
    return {
        "access": access,
        "tenant": (
            {"kind": "required", "mode": "auto-inject", "column": dataset.tenant_key}
            if dataset.tenant_key
            else {"kind": "not-required"}
        ),
        "maxLimit": 1000 if max_rows is None else max_rows,
        "path": f"/api/analytics/datasets/{dataset.name}/query",
    }


shutil.rmtree(BUNDLE, ignore_errors=True)
write_dataset_bundle(
    BUNDLE,
    create_dataset_registry(*datasets),
    endpoints={dataset.name: endpoint(dataset) for dataset in datasets},
)
print(f"Wrote {BUNDLE}")`;
