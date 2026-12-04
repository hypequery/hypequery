"""RFC 0033 dataset-level check: field SQL qualifies only its own source.

The SQL-expression envelope can't see the dataset, so this rule is checked
here, where the source is known. Mirrors TypeScript's
``packages/protocol/src/deployments/row-scope.ts``. Python has no RFC 0028 SQL
sources yet, so the scoped-SQL-source rules don't apply.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import cast

from .errors import deployment_error
from .field_sql_analysis import analyze_protocol_field_sql, protocol_field_sql_qualifiers


def validate_dataset_row_scope(
    dataset: dict[str, object], path: str, measure_indices: Sequence[int] | None = None
) -> None:
    """Refuse field SQL in a validated dataset that qualifies a column with another relation.

    ``measure_indices`` maps the dataset's base measures back to their
    authored positions, as in ``deployments._dataset``.
    """

    qualifiers = protocol_field_sql_qualifiers(cast(str, dataset["source"]))

    def check(expression: dict[str, object], at: str) -> None:
        analysis = analyze_protocol_field_sql(
            cast(str, expression["sql"]),
            dependencies=cast(list[str], expression["dependencies"]),
            qualifiers=qualifiers,
        )
        if not analysis.ok:
            deployment_error("HQ_DEPLOYMENT_INVALID_REFERENCE", at)

    for index, dimension in enumerate(cast(list[dict[str, object]], dataset["dimensions"])):
        source = cast(dict[str, object], dimension["source"])
        if source["kind"] == "sql-expression":
            check(source, f"{path}.dimensions[{index}].source.sql")
    for index, measure in enumerate(cast(list[dict[str, object]], dataset["measures"])):
        if "sql" in measure:
            position = index if measure_indices is None else measure_indices[index]
            check(cast(dict[str, object], measure["sql"]), f"{path}.measures[{position}].sql.sql")
