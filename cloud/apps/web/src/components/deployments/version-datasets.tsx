import { datasetAllowedFilters, type AnyContract } from "@/lib/contracts";
import { datasetFeatureLabels, datasetTimeSummary } from "@/lib/datasets/contract-features";
import { plural } from "@/lib/text/format";

/** What a release holds: each dataset, how much is in it and its time settings. */
export function VersionDatasets({ contract }: { contract: AnyContract }) {
  return (
    <section aria-label="Version datasets" className="space-y-2 text-base">
      {contract.datasets.length ? (
        contract.datasets.map((dataset) => (
          <div key={dataset.name} className="break-words border-b border-border py-2">
            <p className="font-medium">{dataset.name}</p>
            <p className="text-text-dim">
              {[
                plural(dataset.dimensions.length, "dimension"),
                plural(dataset.measures.length, "measure"),
                plural(datasetAllowedFilters(dataset).length, "filter"),
                plural(dataset.relationships?.length ?? 0, "relationship"),
                ...datasetFeatureLabels(dataset),
              ].join(" · ")}
            </p>
            {datasetTimeSummary(dataset) ? (
              <p className="text-text-dim">{datasetTimeSummary(dataset)}</p>
            ) : null}
          </div>
        ))
      ) : (
        <p>No datasets.</p>
      )}
    </section>
  );
}
