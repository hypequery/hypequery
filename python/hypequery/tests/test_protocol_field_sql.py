"""RFC 0033: field SQL reads only the current row of its dataset's own source.

The cases mirror TypeScript's ``field-sql-analysis.test.ts``. Python adds
regressions for a parenthesis at the start of the expression, which must not
open a type frame that skips the alias, coverage and qualifier checks.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from hypequery.datasets import dataset, dimension, measure
from hypequery.protocol import (
    ProtocolDeploymentError,
    ProtocolQueryImplementationError,
    analyze_protocol_field_sql,
    protocol_field_sql_qualifiers,
    validate_protocol_deployment_contract,
    validate_protocol_sql_expression,
)

ORDERS = protocol_field_sql_qualifiers("analytics.orders")

ACCEPTED: list[tuple[str, list[str]]] = [
    ("upper(country_code)", ["country_code"]),
    ("amount - discount", ["amount", "discount"]),
    ("amount * 1.2", ["orders.amount"]),
    ("sum(amount_cents) / 100", ["amount_cents"]),
    ("tupleElement(geo, 'city')", ["geo"]),
    ("formatDateTime(issued_at, '%Y-%m')", ["issued_at"]),
    ("concat(first_name, ' ', last_name)", ["first_name", "last_name"]),
    ("if(billing_interval = 'year', amount / 12, amount)", ["billing_interval", "amount"]),
    ("multiIf(score > 90, 'a', score > 50, 'b', 'c')", ["score"]),
    ("coalesce(discount, 0)", ["discount"]),
    ("ifNull(ended_at, toDate('2100-01-01'))", ["ended_at"]),
    ("platform IN ('ios', 'android')", ["platform"]),
    ("platform NOT IN ('ios', 'android')", ["platform"]),
    ("status IS NOT NULL AND NOT is_deleted", ["status", "is_deleted"]),
    ("arrayMap(x -> x * 2, arr)", ["arr"]),
    ("arrayFilter((x, y) -> x > y, a, b)", ["a", "b"]),
    ("arrayMap(t -> t.1, pairs)", ["pairs"]),
    ("arraySum(arrayMap(x -> x, arr)) + x", ["arr", "x"]),
    ("arrayMap(x -> arrayFilter(y -> y > x, x), nested)", ["nested"]),
    ("quantileExact(0.95)(trip_distance)", ["trip_distance"]),
    ("CAST(amount AS Nullable(Decimal(18, 2)))", ["amount"]),
    ("amount::Decimal(10, 2) + toDecimal32('1.5', 2)", ["amount"]),
    ("EXTRACT(DAY FROM created_at)", ["created_at"]),
    ("trim(BOTH ' ' FROM name)", ["name"]),
    ("CASE WHEN status = 'paid' THEN amount ELSE 0 END", ["status", "amount"]),
    ("toStartOfInterval(created_at, INTERVAL 15 MINUTE)", ["created_at"]),
    ("created_at >= DATE '2026-01-01'", ["created_at"]),
    (
        "sum(amount) OVER (PARTITION BY region ORDER BY created_at DESC "
        "ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)",
        ["amount", "region", "created_at"],
    ),
    ("count(DISTINCT user_id)", ["user_id"]),
    ("geo.1", ["geo"]),
    ("`orders`.amount", ["amount"]),
    ("analytics.orders.amount + orders.tax", ["analytics.orders.amount", "orders.tax"]),
    ('"amount" * 2', ["orders.amount"]),
    ("format('{} {}', a, b)", ["a", "b"]),
    ("replaceAll(note, '--', '')", ["note"]),
    ("(amount + tax) * 2", ["amount", "tax"]),
]


@pytest.mark.parametrize(("sql", "dependencies"), ACCEPTED)
def test_accepts_row_level_sql(sql: str, dependencies: list[str]) -> None:
    analysis = analyze_protocol_field_sql(sql, dependencies=dependencies, qualifiers=ORDERS)
    assert analysis.ok, analysis
    expression = validate_protocol_sql_expression(
        {
            "kind": "sql-expression",
            "dialect": "clickhouse",
            "sql": sql,
            "output": {"kind": "number"},
            "dependencies": dependencies,
        }
    )
    assert expression.sql == sql


REFUSED: list[tuple[str, list[str], str, str | None]] = [
    (
        "if(product IN (SELECT product FROM analytics.orders GROUP BY product "
        "HAVING sum(amount) > 1000), 'high', 'low')",
        ["product"],
        "forbidden-keyword",
        "SELECT",
    ),
    ("(WITH 1 AS x SELECT x)", [], "forbidden-keyword", "WITH"),
    ("(FROM analytics.orders SELECT sum(amount))", ["amount"], "forbidden-keyword", "FROM"),
    ("amount UNION ALL amount", ["amount"], "forbidden-keyword", "UNION"),
    ("product IN analytics.orders", ["product"], "table-reference", "IN"),
    ("product IN (orders)", ["product", "orders"], "table-reference", "orders"),
    ("product IN ((analytics.orders))", ["product"], "table-reference", "analytics"),
    ("position(name IN other)", ["name", "other"], "table-reference", "IN"),
    ("in(product, 'x')", ["product"], "forbidden-function", "in"),
    ("dictGet('tenants', 'plan', tenant_id)", ["tenant_id"], "forbidden-function", "dictGet"),
    ("`dictGet`('tenants', 'plan', tenant_id)", ["tenant_id"], "forbidden-function", "dictGet"),
    ("joinGet('j', 'v', id)", ["id"], "forbidden-function", "joinGet"),
    ("arrayJoin(tags)", ["tags"], "forbidden-function", "arrayJoin"),
    ("neighbor(amount, -1)", ["amount"], "forbidden-function", "neighbor"),
    ("COLUMNS('.*')", [], "forbidden-function", "COLUMNS"),
    ("other.amount", ["amount"], "foreign-qualifier", "other"),
    ("analytics.users.amount", ["amount"], "foreign-qualifier", "analytics.users"),
    ("amount + secret", ["amount"], "undeclared-column", "secret"),
    # A lambda parameter is local to its lambda; the same name outside it is a column.
    ("arraySum(arrayMap(secret -> secret, arr)) + secret", ["arr"], "undeclared-column", "secret"),
    (
        "arrayMap((secret, y) -> y, arr, arr2)[1] + secret",
        ["arr", "arr2"],
        "undeclared-column",
        "secret",
    ),
    ("arrayFilter(x -> x > 0, arr) = arrayFilter(y -> x, arr)", ["arr"], "undeclared-column", "x"),
    ("orders.*", [], "undeclared-column", "orders.*"),
    ("('tenant-A' AS tenant_id)", ["tenant_id"], "alias", "AS"),
    ("'tenant-A' tenant_id", ["tenant_id"], "alias", "tenant_id"),
    ("if(amount = ?, 1, 0)", ["amount"], "placeholder", "?"),
    ("amount > {min:UInt32}", ["amount"], "placeholder", "{"),
    ("amount -- comment", ["amount"], "comment", None),
    ("amount # comment", ["amount"], "comment", None),
    ("amount; SELECT 1", ["amount"], "multiple-statements", None),
    ("'unterminated", [], "unterminated-literal", None),
    ("1..FROM", [], "forbidden-keyword", "FROM"),
    ("1FROM", [], "invalid-character", None),
    ("upper(namé)", [], "invalid-character", None),
    ("sum(amount", ["amount"], "unbalanced-parentheses", None),
    ("amount)", ["amount"], "unbalanced-parentheses", None),
    ("amount SETTINGS max_threads = 1", ["amount"], "forbidden-keyword", "SETTINGS"),
    ("orders.dictGet(1)", [], "forbidden-function", "orders.dictGet"),
    ("   ", [], "empty", None),
    # A parenthesis at the start doesn't open a type frame.
    ("('tenant-A' tenant_id)", ["tenant_id"], "alias", "tenant_id"),
    ("(amount + secret)", ["amount"], "undeclared-column", "secret"),
    ("(upper(analytics.users.plan))", ["plan"], "foreign-qualifier", "analytics.users"),
]


@pytest.mark.parametrize(("sql", "dependencies", "reason", "detail"), REFUSED)
def test_refuses_sql_that_leaves_the_row(
    sql: str, dependencies: list[str], reason: str, detail: str | None
) -> None:
    analysis = analyze_protocol_field_sql(sql, dependencies=dependencies, qualifiers=ORDERS)
    assert not analysis.ok
    assert analysis.reason == reason
    if detail is not None:
        assert analysis.detail == detail


def test_skips_coverage_without_dependencies_and_qualifiers_without_a_source() -> None:
    analysis = analyze_protocol_field_sql("upper(other.secret)")
    assert analysis.ok
    assert analysis.columns == ("secret",)
    assert analysis.qualifiers == ("other",)


def test_names_the_qualifiers_of_a_table_source() -> None:
    assert protocol_field_sql_qualifiers("orders") == ("orders",)
    assert protocol_field_sql_qualifiers("analytics.orders") == ("analytics.orders", "orders")


def _envelope(sql: str, dependencies: list[str]) -> dict[str, object]:
    return {
        "kind": "sql-expression",
        "dialect": "clickhouse",
        "sql": sql,
        "output": {"kind": "string"},
        "dependencies": dependencies,
    }


def test_envelope_refusals_use_the_rfc_0005_codes() -> None:
    with pytest.raises(ProtocolQueryImplementationError) as refused:
        validate_protocol_sql_expression(
            _envelope("if(product IN (SELECT product FROM t), 'a', 'b')", ["product"])
        )
    assert (refused.value.code, refused.value.path) == (
        "HQ_QUERY_IMPLEMENTATION_INVALID_VALUE",
        "$.sql",
    )
    with pytest.raises(ProtocolQueryImplementationError) as undeclared:
        validate_protocol_sql_expression(_envelope("upper(secret)", ["name"]))
    assert (undeclared.value.code, undeclared.value.path) == (
        "HQ_QUERY_IMPLEMENTATION_INVALID_REFERENCE",
        "$.dependencies",
    )


def _contract(dimension_sql: str, measure_sql: str | None = None) -> dict[str, object]:
    base_measure: dict[str, object] = {
        "name": "revenue",
        "aggregation": "sum",
        "field": "amount",
        "filters": [],
    }
    if measure_sql is not None:
        base_measure["sql"] = _envelope(measure_sql, ["amount"])
    return {
        "kind": "hypequery-deployment",
        "version": 2,
        "datasets": [
            {
                "name": "orders",
                "source": "analytics.orders",
                "tenant": {"kind": "required", "field": "tenant_id"},
                "dimensions": [
                    {
                        "name": "plan",
                        "type": "string",
                        "source": _envelope(dimension_sql, ["plan"]),
                        "filterable": True,
                        "groupable": True,
                    }
                ],
                "measures": [base_measure],
                "filters": [],
                "relationships": [],
            }
        ],
    }


def test_contract_refuses_foreign_qualifiers_at_the_field_path() -> None:
    validate_protocol_deployment_contract(_contract("upper(orders.plan)"))
    with pytest.raises(ProtocolDeploymentError) as refused:
        validate_protocol_deployment_contract(_contract("upper(analytics.users.plan)"))
    assert (refused.value.code, refused.value.path) == (
        "HQ_DEPLOYMENT_INVALID_REFERENCE",
        "$.datasets[0].dimensions[0].source.sql",
    )
    with pytest.raises(ProtocolDeploymentError) as measure_refused:
        validate_protocol_deployment_contract(_contract("upper(plan)", "max(users.amount)"))
    assert (measure_refused.value.code, measure_refused.value.path) == (
        "HQ_DEPLOYMENT_INVALID_REFERENCE",
        "$.datasets[0].measures[0].sql.sql",
    )


def test_dataset_refuses_field_sql_naming_the_field_and_token() -> None:
    with pytest.raises(ValidationError, match=r'dimension "tier" sql uses SELECT\.'):
        dataset(
            "orders",
            source="analytics.orders",
            dimensions={
                "tier": dimension.string(
                    sql="if(product IN (SELECT product FROM analytics.orders), 'a', 'b')",
                    dependencies=("product",),
                )
            },
        )
    with pytest.raises(
        ValidationError, match=r'dimension "tag" sql defines an alias \("tenant_id"\)'
    ):
        dataset(
            "orders",
            source="analytics.orders",
            dimensions={"tag": dimension.string(sql="'tenant-A' tenant_id")},
        )
    with pytest.raises(ValidationError, match=r'measure "peek" sql calls dictGet\(\)'):
        dataset(
            "orders",
            source="analytics.orders",
            dimensions={},
            measures={
                "peek": measure.max(
                    "amount", sql="dictGet('d', 'v', amount)", dependencies=("amount",)
                )
            },
        )
    with pytest.raises(ValidationError, match=r'qualifies a column with "analytics\.users"'):
        dataset(
            "orders",
            source="analytics.orders",
            dimensions={
                "plan": dimension.string(sql="upper(analytics.users.plan)", dependencies=("plan",))
            },
        )


def test_dataset_accepts_row_level_field_sql() -> None:
    defined = dataset(
        "orders",
        source="analytics.orders",
        dimensions={
            "band": dimension.string(
                sql="multiIf(orders.amount > 1000, 'a', 'b')", dependencies=("amount",)
            ),
            "loud": dimension.string(sql="upper(country)"),
        },
        measures={"net": measure.sum("amount", sql="amount - discount")},
    )
    assert set(defined.dimensions) == {"band", "loud"}
