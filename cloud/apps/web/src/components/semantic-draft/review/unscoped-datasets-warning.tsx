import Link from "next/link";
import { Callout } from "@/components/ui/callout";
import type { DraftReview } from "@/lib/deployments/draft-review";
import type { UnscopedDataset } from "@/lib/customer-access/unscoped-datasets";

const LINK = "font-medium underline underline-offset-2";

/** Why one dataset is listed: its own customer column, or what it belongs to. */
function Reason({ item, href }: { item: UnscopedDataset; href: string | null }) {
  return (
    <>
      <code className="font-mono">{item.dataset}</code>
      {item.via ? (
        <>
          {" "}
          belongs to <code className="font-mono">{item.via}</code> by{" "}
          <code className="font-mono">{item.column}</code>
        </>
      ) : (
        <>
          {" "}
          has a <code className="font-mono">{item.column}</code> column
          {href ? (
            <>
              {" · "}
              <Link href={href} className={LINK} aria-label={`Limit ${item.dataset} per customer`}>
                Limit it per customer
              </Link>
            </>
          ) : null}
        </>
      )}
    </>
  );
}

/**
 * Before publishing: the datasets that hold customers' rows but aren't scoped to
 * a customer. It warns and never blocks, since a dataset can be shared on purpose.
 */
export function UnscopedDatasetsWarning({ review }: { review: DraftReview }) {
  const items = review.unscopedDatasets;
  if (!items?.length || review.archived) return null;
  const one = items.length === 1;
  return (
    <Callout variant="warning" className="mx-4 mb-2" aria-label="Customer data isn't scoped">
      <p className="font-medium">
        {one
          ? "This dataset isn't scoped to each customer"
          : `${items.length} datasets aren't scoped to each customer`}
      </p>
      <ul className="my-1 space-y-1">
        {items.map((item) => (
          <li key={item.dataset}>
            <Reason
              item={item}
              // Code is changed in its repository.
              href={
                review.source === "code"
                  ? null
                  : `/datasets?${new URLSearchParams({ draft: review.draftId, dataset: item.dataset, tab: "measures" })}`
              }
            />
          </li>
        ))}
      </ul>
      <p>
        Any API key can read every customer&apos;s rows. To limit each customer to their own,{" "}
        {review.source === "code" ? (
          <>
            set <code className="font-mono">tenantKey</code> in your code and deploy again.
          </>
        ) : (
          <>
            choose {one ? "its" : "each one's"} customer column in the Data Model before you
            publish.
          </>
        )}{" "}
        If {one ? "it's" : "they're"} shared on purpose, publish, then confirm that in{" "}
        <Link href="/settings/customers/setup" className={LINK}>
          Customer access
        </Link>
        .
      </p>
    </Callout>
  );
}

/** The same warning in one line, for the confirmation. */
export function UnscopedDatasetsLine({ items }: { items: readonly UnscopedDataset[] | undefined }) {
  if (!items?.length) return null;
  return (
    <span className="mt-2 block font-medium text-draft">
      Any API key will be able to read every customer&apos;s rows in{" "}
      {items.length === 1 ? items[0]!.dataset : `${items.length} datasets`}.
    </span>
  );
}
