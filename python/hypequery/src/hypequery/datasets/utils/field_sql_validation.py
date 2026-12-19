"""RFC 0033: dimension and measure ``sql`` reads only the current row of its own source.

The planner emits field SQL verbatim inside a query whose tenant predicate
sits outside it. A subquery, join, table reference or lookup function there
could read rows that predicate excludes. ``dataset()`` refuses those with a
message naming the field. Deployment validation refuses them again by
contract path. Mirrors TypeScript's ``utils/field-sql-validation.ts``.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping

from hypequery.protocol.field_sql_analysis import (
    ProtocolFieldSqlRefusal,
    analyze_protocol_field_sql,
    protocol_field_sql_qualifiers,
)

from ..dimensions import Dimension
from ..measures import Measure

_MIGRATE = "Model the read as a relationship, or as a query calculation (total or nested) instead."

_REFUSALS: dict[ProtocolFieldSqlRefusal, Callable[[str | None], str]] = {
    "empty": lambda _detail: "is empty.",
    "invalid-character": lambda _detail: (
        "contains a control character, a malformed number, or a non-ASCII character "
        "outside a quoted string or identifier."
    ),
    "unterminated-literal": lambda _detail: "has an unterminated quoted literal.",
    "multiple-statements": lambda _detail: 'contains ";". Field SQL is one expression.',
    "comment": lambda _detail: (
        "contains a comment (--, # or /*). Field SQL is one expression without comments."
    ),
    "placeholder": lambda detail: (
        f'contains "{detail}". Field SQL is static: it takes no placeholders, '
        "parameters or heredoc strings."
    ),
    "unbalanced-parentheses": lambda _detail: "has unbalanced parentheses.",
    "forbidden-keyword": lambda detail: (
        f"uses {detail}. Field SQL is an expression over the current row: subqueries, joins "
        f"and other query clauses can read rows outside the dataset's tenant scope. {_MIGRATE} "
        "Quote a column with that name."
    ),
    "alias": lambda detail: (
        f'defines an alias ("{detail}"). ClickHouse aliases apply to the whole query, so '
        "field SQL may not define one; CAST(x AS Type) is the only AS it may use."
    ),
    "forbidden-function": lambda detail: (
        f"calls {detail}(), which reads outside the current row (another table, a "
        f"dictionary, other rows of the block) or multiplies rows. {_MIGRATE}"
    ),
    "table-reference": lambda detail: (
        f'reads a table after IN ("{detail}"). The right side of IN must be a list of '
        f"literals, such as IN ('a', 'b'). {_MIGRATE}"
    ),
    "foreign-qualifier": lambda detail: (
        f'qualifies a column with "{detail}", which is not this dataset\'s source. Field SQL '
        "may qualify columns only with its own source; reach other tables through a "
        "relationship."
    ),
    "undeclared-column": lambda detail: (
        f'reads "{detail}", which its dependencies don\'t declare. List every column the '
        "expression reads in dependencies."
    ),
}


def field_sql_error(
    kind: str,
    name: str,
    sql: str,
    dependencies: tuple[str, ...] | None,
    qualifiers: tuple[str, ...],
) -> str | None:
    """The reason a field's SQL is refused, as a sentence naming the field, or ``None``.

    Coverage is checked only when the field declares dependencies.
    """

    analysis = analyze_protocol_field_sql(sql, dependencies=dependencies, qualifiers=qualifiers)
    if analysis.ok or analysis.reason is None:
        return None
    return f'{kind} "{name}" sql {_REFUSALS[analysis.reason](analysis.detail)}'


def dataset_field_sql_error(
    source: str, dimensions: Mapping[str, Dimension], measures: Mapping[str, object]
) -> str | None:
    """The first field of a dataset whose SQL reads outside its row, as a sentence."""

    qualifiers = protocol_field_sql_qualifiers(source)
    for name, dimension in dimensions.items():
        if dimension.sql is None:
            continue
        error = field_sql_error(
            "dimension", name, dimension.sql, dimension.dependencies, qualifiers
        )
        if error is not None:
            return error
    for name, measure in measures.items():
        if not isinstance(measure, Measure) or measure.sql is None:
            continue
        error = field_sql_error("measure", name, measure.sql, measure.dependencies, qualifiers)
        if error is not None:
            return error
    return None
