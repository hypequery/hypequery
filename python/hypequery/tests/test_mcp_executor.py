"""The native MCP executor over an `Api` served in this process."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import TypeVar, cast

import pytest

from hypequery.datasets import ClientQueryProfile
from hypequery.mcp import (
    ApiContractBackend,
    BackendResponse,
    CatalogBudget,
    ClientContractExecutor,
    ExecutionBudget,
    McpToolError,
    QueryLimits,
)
from hypequery.protocol import validate_protocol_client_contract
from hypequery.serve import EndpointPolicy, add_metric_endpoint, create_api
from mcp_support import READER, Executor, build_api

T = TypeVar("T")
FIXTURES = (
    Path(__file__).resolve().parents[3] / "specs/security-protocol/fixtures/client-contract-v1"
)


def run(operation: Callable[[], Awaitable[T]]) -> T:
    return asyncio.run(operation())  # type: ignore[arg-type]


def connect(**options: object) -> tuple[ClientContractExecutor, Executor]:
    api, executor = build_api(**options)  # type: ignore[arg-type]
    return run(
        lambda: ClientContractExecutor.create(ApiContractBackend(api, headers=READER))
    ), executor


def call(
    executor: ClientContractExecutor, name: str, arguments: object = None
) -> dict[str, object]:
    return run(lambda: executor.call_tool(name, arguments))  # type: ignore[arg-type]


def settled(executor: ClientContractExecutor) -> ClientContractExecutor:
    """Use up the one operation that may reuse the contract `create()` read."""

    call(executor, "list_datasets")
    return executor


def error_code(result: dict[str, object]) -> str:
    assert result["isError"] is True
    structured = cast(dict[str, dict[str, str]], result["structuredContent"])
    return structured["error"]["code"]


# Parity with TypeScript --------------------------------------------------


@dataclass
class _NoBackend:
    async def discover(self, max_bytes: int) -> BackendResponse:
        raise AssertionError("not called")

    async def query(self, *args: object) -> BackendResponse:
        raise AssertionError("not called")


SUCCESS = cast(list[dict[str, object]], json.loads((FIXTURES / "success.json").read_text()))
MANIFESTS = cast(
    dict[str, dict[str, object]],
    json.loads((FIXTURES.parents[2] / "mcp/bridge-manifests-v1.json").read_text()),
)


@pytest.mark.parametrize("case", SUCCESS, ids=lambda case: cast(str, case["id"]))
def test_the_manifest_matches_the_typescript_bridge(case: dict[str, object]) -> None:
    contract = validate_protocol_client_contract(case["value"])
    executor = ClientContractExecutor(
        _NoBackend(),
        contract,
        budget=ExecutionBudget(),
        query_limits=QueryLimits(),
        catalog_budget=CatalogBudget(),
        max_contract_bytes=262_144,
    )
    # The fixture pins the advertised query input schemas too: the provider-ready
    # form of the exact ones, which calls are still validated against.
    manifest = executor.manifest
    assert json.dumps(manifest) == json.dumps(MANIFESTS[cast(str, case["id"])])


# Tools ---------------------------------------------------------------------


def test_lists_the_four_fixed_tools_with_contract_identities() -> None:
    executor, _ = connect()
    manifest = run(executor.list_tools)
    assert [tool["name"] for tool in cast(list[dict[str, object]], manifest["tools"])] == [
        "list_datasets",
        "get_dataset_schema",
        "query_metric",
        "query_dataset",
    ]
    meta = cast(dict[str, str], manifest["_meta"])
    assert meta["com.hypequery/manifestHash"] == executor.manifest_hash
    # The backend's own authorized contract, before host limits narrowed it.
    assert len(meta["com.hypequery/clientContractHash"]) == 64


def test_discovery_tools_describe_the_authorized_groups() -> None:
    executor, _ = connect()
    listed = cast(dict[str, object], call(executor, "list_datasets")["structuredContent"])
    assert listed == {
        "datasets": [
            {
                "name": "orders",
                "description": "Customer orders.",
                "queryable": True,
                "dimensionCount": 3,
                "measureCount": 3,
                "metricCount": 1,
            }
        ],
        "total": 1,
    }
    profile = cast(
        dict[str, object],
        call(executor, "get_dataset_schema", {"dataset": "orders"})["structuredContent"],
    )
    endpoints = cast(list[dict[str, object]], profile["endpoints"])
    assert [e["id"] for e in endpoints] == ["orders", "ordersTotal"]
    # Paths and schema hashes are backend plumbing, not agent-facing.
    assert all("path" not in e and "schemaHash" not in e for e in endpoints)
    # Discovery asks for field metadata, so the vocabulary reaches the agent.
    annotations = cast(dict[str, dict[str, object]], endpoints[0]["annotations"])
    assert annotations["fields"] == {
        "country": {"synonyms": ["market"]},
        "revenue": {"format": "#,##0.00", "currency": "USD"},
    }
    assert (
        error_code(call(executor, "get_dataset_schema", {"dataset": "secret"})) == "MCP_NOT_FOUND"
    )


def test_queries_run_through_the_api_as_its_principal() -> None:
    executor, backend = connect()
    result = call(
        executor,
        "query_dataset",
        {
            "dataset": "orders",
            "dimensions": ["country"],
            "measures": ["total"],
            "limit": 2,
            "includeMeta": True,
        },
    )
    structured = cast(dict[str, object], result["structuredContent"])
    assert structured["data"] == [{"country": "US", "total": "10"}] * 2
    meta = cast(dict[str, object], structured["meta"])
    assert meta["pagination"] == {"limit": 2, "offset": 0, "hasMore": True}
    # The tenant comes from the authenticated principal, never from the agent.
    compiled = backend.seen[-1]
    assert "`tenant_id` = {p0:String}" in compiled.sql
    assert [p.value for p in compiled.parameters.values()] == ["acme"]

    metric = call(executor, "query_metric", {"dataset": "orders", "metric": "ordersTotal"})
    assert (
        cast(dict[str, object], metric["structuredContent"])["data"] == [{"ordersTotal": "10"}] * 3
    )


@pytest.mark.parametrize(
    ("name", "arguments", "code", "message"),
    [
        (
            "query_dataset",
            {"dataset": "orders", "tenant": "other"},
            "MCP_INVALID_ARGUMENTS",
            "Invalid client tool arguments.",
        ),
        (
            "query_dataset",
            {"dataset": "secret"},
            "MCP_INVALID_ARGUMENTS",
            'Invalid client query target. Datasets: "orders".',
        ),
        (
            "query_metric",
            {"dataset": "orders", "metric": "total"},
            "MCP_INVALID_ARGUMENTS",
            'Invalid client query target. Metrics: "ordersTotal" on "orders".',
        ),
        (
            "query_dataset",
            {"dataset": "orders", "dimensions": ["amount"]},
            "MCP_INVALID_ARGUMENTS",
            'Invalid client query at /dimensions/0. Offered by "orders": "country", "status".',
        ),
        (
            "query_dataset",
            {"dataset": "orders", "limit": 1001},
            "MCP_INVALID_ARGUMENTS",
            "Invalid client query at /limit.",
        ),
        (
            "list_datasets",
            {"unexpected": True},
            "MCP_INVALID_ARGUMENTS",
            "Invalid client tool arguments.",
        ),
        ("drop_table", {}, "MCP_UNKNOWN_TOOL", "Unknown client tool."),
    ],
)
def test_invalid_calls_are_correctable_tool_errors(
    name: str, arguments: dict[str, object], code: str, message: str
) -> None:
    executor, backend = connect()
    result = call(executor, name, arguments)
    assert error_code(result) == code
    error = cast(dict[str, dict[str, object]], result["structuredContent"])["error"]
    assert error["message"] == message
    assert error["correctable"] is True
    assert result["content"] == [{"type": "text", "text": f"Error [{code}]: {message}"}]
    assert backend.seen == []


@pytest.mark.parametrize(
    ("arguments", "message"),
    [
        (
            {
                "filters": [
                    {
                        "or": [
                            {"field": "country", "operator": "eq", "value": "UK"},
                            {"field": "country", "operator": "eq", "value": "US"},
                        ]
                    }
                ]
            },
            "Invalid client query at /filters/0.",
        ),
        (
            {"filters": [{"not": {"field": "country", "operator": "eq", "value": "UK"}}]},
            "Invalid client query at /filters/0.",
        ),
        ({"fill": True}, "Invalid client tool arguments."),
        ({"timeKey": "createdAt"}, "Invalid client tool arguments."),
        (
            {"calculations": [{"name": "part", "share": {"measure": "total"}}]},
            "Invalid client tool arguments.",
        ),
        ({"limitBy": {"n": 1, "by": ["country"]}}, "Invalid client tool arguments."),
        (
            {"other": {"dimension": "country", "n": 1, "measure": "total"}},
            "Invalid client tool arguments.",
        ),
    ],
)
def test_analysis_fields_the_client_contract_cannot_describe_are_refused(
    arguments: dict[str, object], message: str
) -> None:
    """RFC 0026 and 0029 fields: the bridge refuses them as TypeScript's does, never drops them.

    `@hypequery/mcp` offers them on dataset-backed servers; client contract 1
    has no member for them, so neither bridge advertises or forwards them.
    """

    executor, backend = connect()
    tools = cast(list[dict[str, object]], run(executor.list_tools)["tools"])
    advertised = json.dumps(next(t for t in tools if t["name"] == "query_dataset")["inputSchema"])
    for field in ("calculations", "limitBy", '"other"', '"fill"', "timeKey", "inDateRange"):
        assert field not in advertised
    result = call(executor, "query_dataset", {"dataset": "orders", **arguments})
    assert error_code(result) == "MCP_INVALID_ARGUMENTS"
    error = cast(dict[str, dict[str, object]], result["structuredContent"])["error"]
    assert error["message"] == message
    assert backend.seen == []


def test_an_unknown_credential_cannot_connect() -> None:
    api, _ = build_api()
    backend = ApiContractBackend(api, headers={"Authorization": "Bearer stranger"})
    with pytest.raises(McpToolError) as raised:
        run(lambda: ClientContractExecutor.create(backend))
    assert raised.value.code == "MCP_UNAUTHORIZED"


def test_a_changed_contract_is_adopted_without_reconnecting() -> None:
    api, executor_backend = build_api()
    executor = settled(
        run(lambda: ClientContractExecutor.create(ApiContractBackend(api, headers=READER)))
    )
    before = executor.manifest_hash
    from hypequery.datasets import create_dataset_client
    from mcp_support import orders

    add_metric_endpoint(
        api,
        "/orders-revenue",
        dataset=orders(),
        client=create_dataset_client(executor=executor_backend),
        measure="revenue",
        name="ordersRevenue",
        policy=EndpointPolicy(tenant="required", required_scopes=frozenset({"read"})),
        client_profile=ClientQueryProfile(),
    )
    # The next operation reads the new view; the metric it adds is callable at once.
    assert "isError" not in call(executor, "list_datasets")
    assert executor.manifest_hash != before
    result = call(executor, "query_metric", {"dataset": "orders", "metric": "ordersRevenue"})
    assert "isError" not in result, result


def test_reads_discovery_once_for_the_operation_after_create_then_on_every_operation() -> None:
    api, _ = build_api()

    @dataclass
    class Counting:
        inner: ApiContractBackend
        discoveries: int = 0

        async def discover(self, max_bytes: int) -> BackendResponse:
            self.discoveries += 1
            return await self.inner.discover(max_bytes)

        async def query(self, *args: object) -> BackendResponse:
            return await self.inner.query(*args)  # type: ignore[arg-type]

    backend = Counting(ApiContractBackend(api, headers=READER))
    executor = run(lambda: ClientContractExecutor.create(backend))
    run(executor.list_tools)
    assert backend.discoveries == 1
    run(executor.list_tools)
    run(executor.list_prompts)
    assert backend.discoveries == 3


def test_every_overlapping_call_prepared_before_a_change_is_planned_again() -> None:
    from hypequery.protocol import prepare_protocol_client_contract

    api, _ = build_api()

    def narrowed(contract: dict[str, object]) -> bytes:
        endpoints = []
        for endpoint in cast(list[dict[str, object]], contract["endpoints"]):
            unsigned = {key: value for key, value in endpoint.items() if key != "schemaHash"}
            limits = cast(dict[str, object], endpoint["limits"])
            unsigned["limits"] = {**limits, "maxLimit": 10, "defaultLimit": 10}
            endpoints.append(unsigned)
        view = {key: value for key, value in contract.items() if key != "contentHash"}
        prepared = prepare_protocol_client_contract({**view, "endpoints": endpoints})
        return json.dumps(prepared["contract"]).encode()

    @dataclass
    class Changing:
        inner: ApiContractBackend
        changed: bool = False
        posts: int = 0

        async def discover(self, max_bytes: int) -> BackendResponse:
            response = await self.inner.discover(max_bytes)
            if not self.changed:
                return response
            # Yield so the other call validates against the old view before either adopts.
            await asyncio.sleep(0)
            body = narrowed(json.loads(response.body))
            return BackendResponse(response.status, response.content_type, body)

        async def query(self, *args: object) -> BackendResponse:
            self.posts += 1
            return await self.inner.query(*args)  # type: ignore[arg-type]

    backend = Changing(ApiContractBackend(api, headers=READER))
    executor = settled(run(lambda: ClientContractExecutor.create(backend)))
    backend.changed = True
    arguments = {"dataset": "orders", "measures": ["revenue"], "limit": 20}

    async def both() -> list[dict[str, object]]:
        return list(
            await asyncio.gather(
                executor.call_tool("query_dataset", arguments),
                executor.call_tool("query_dataset", arguments),
            )
        )

    results = run(both)
    assert [error_code(result) for result in results] == ["MCP_INVALID_ARGUMENTS"] * 2
    assert backend.posts == 0


def test_a_stale_contract_error_is_retryable_and_latches_nothing() -> None:
    from hypequery.mcp.errors import stale_contract

    error = stale_contract()
    assert error.code == "MCP_STALE_CONTRACT"
    assert error.retryable is True
    assert "reconnect" not in str(error)


def test_results_over_budget_become_the_smallest_error() -> None:
    api, _ = build_api()
    budget = ExecutionBudget(max_response_bytes=300)
    executor = run(
        lambda: ClientContractExecutor.create(
            ApiContractBackend(api, headers=READER), budget=budget
        )
    )
    result = call(executor, "get_dataset_schema", {"dataset": "orders"})
    assert error_code(result) == "MCP_RESULT_TOO_LARGE"


def test_a_slow_backend_times_out() -> None:
    api, _ = build_api()

    @dataclass
    class Slow:
        inner: ApiContractBackend
        delay: float = 0.0

        async def discover(self, max_bytes: int) -> BackendResponse:
            await asyncio.sleep(self.delay)
            return await self.inner.discover(max_bytes)

        async def query(self, *args: object) -> BackendResponse:
            return await self.inner.query(*args)  # type: ignore[arg-type]

    slow = Slow(ApiContractBackend(api, headers=READER))
    executor = settled(
        run(lambda: ClientContractExecutor.create(slow, budget=ExecutionBudget(0.05)))
    )
    slow.delay = 1.0
    result = call(executor, "list_datasets")
    assert error_code(result) == "MCP_QUERY_TIMEOUT"
    assert cast(dict[str, dict[str, object]], result["structuredContent"])["error"]["retryable"]


def test_host_query_limits_narrow_every_endpoint() -> None:
    api, _ = build_api()
    executor = run(
        lambda: ClientContractExecutor.create(
            ApiContractBackend(api, headers=READER), query_limits=QueryLimits(max_result_size=5)
        )
    )
    assert all(e["limits"]["maxLimit"] == 5 for e in executor.contract["endpoints"])
    assert error_code(call(executor, "query_dataset", {"dataset": "orders", "limit": 6})) == (
        "MCP_INVALID_ARGUMENTS"
    )


def test_the_guide_prompt_lists_authorized_profiles() -> None:
    executor, _ = connect()
    listed = run(executor.list_prompts)
    assert listed["prompts"] == [
        {
            "name": "dataset_guide",
            "description": "Guide to the authorized client endpoint profiles",
            "arguments": [{"name": "dataset", "required": False}],
        }
    ]
    guide = run(lambda: executor.get_prompt("dataset_guide", {"dataset": "orders"}))
    text = cast(list[dict[str, dict[str, str]]], guide["messages"])[0]["content"]["text"]
    assert text.startswith("Use only the authorized endpoints and tool schemas.")
    assert '"name":"orders"' in text
    with pytest.raises(McpToolError):
        run(lambda: executor.get_prompt("dataset_guide", {"dataset": "secret"}))


# The in-process backend ------------------------------------------------------


def test_a_mounted_api_routes_contract_paths_below_its_prefix() -> None:
    executor, backend = connect(mount="/api/agents")
    assert executor.contract["endpoints"][0]["path"] == "/api/agents/orders"
    result = call(executor, "query_dataset", {"dataset": "orders", "measures": ["total"]})
    assert "isError" not in result
    assert len(backend.seen) == 1


def test_an_api_without_discovery_is_refused_and_left_unchanged() -> None:
    api, _ = build_api(discovery=False)
    routes = api.routes
    with pytest.raises(ValueError, match="add_client_contract_endpoint"):
        ApiContractBackend(api, headers=READER)
    assert api.routes == routes


def test_an_authenticated_discovery_route_is_preferred_to_a_public_one() -> None:
    from hypequery.serve import EndpointPolicy, add_client_contract_endpoint

    api, _ = build_api(discovery=False)
    add_client_contract_endpoint(api, "/public-contract", policy=EndpointPolicy(public=True))
    add_client_contract_endpoint(api)
    executor = run(lambda: ClientContractExecutor.create(ApiContractBackend(api, headers=READER)))
    assert [e["id"] for e in executor.contract["endpoints"]] == ["orders", "ordersTotal"]


def test_only_a_served_api_is_accepted() -> None:
    with pytest.raises(TypeError):
        ApiContractBackend(cast(object, create_api), headers=READER)  # type: ignore[arg-type]


def test_host_error_details_reach_the_envelope() -> None:
    from hypequery.mcp.errors import McpToolError, classify_mcp_tool_error

    limited = McpToolError(
        "MCP_RATE_LIMITED", "Slow down.", retry_after_seconds=2.5, relist=False, reason="QUOTA"
    )
    assert classify_mcp_tool_error(limited) == {
        "code": "MCP_RATE_LIMITED",
        "category": "budget",
        "message": "Slow down.",
        "retryable": True,
        "correctable": False,
        "retryAfterSeconds": 2.5,
        "relist": False,
        "reason": "QUOTA",
    }
    # Unset details stay out of the envelope, as in TypeScript.
    assert "relist" not in classify_mcp_tool_error(McpToolError("MCP_NOT_FOUND", "No."))
    for bad in (-1, float("inf"), float("nan")):
        with pytest.raises(ValueError, match="retry_after_seconds"):
            McpToolError("MCP_RATE_LIMITED", "x", retry_after_seconds=bad)


def test_host_hint_docs_url_and_request_id_reach_the_envelope() -> None:
    from hypequery.mcp.errors import McpToolError, classify_mcp_tool_error

    refused = McpToolError(
        "MCP_UNAUTHORIZED",
        "Sign in again.",
        hint="Reconnect the MCP client to sign in again.",
        docs_url="https://hypequery.com/docs/errors/mcp-unauthorized",
        request_id="req_123",
    )
    assert classify_mcp_tool_error(refused) == {
        "code": "MCP_UNAUTHORIZED",
        "category": "unauthorized",
        "message": "Sign in again.",
        "retryable": False,
        "correctable": False,
        "hint": "Reconnect the MCP client to sign in again.",
        "docsUrl": "https://hypequery.com/docs/errors/mcp-unauthorized",
        "requestId": "req_123",
    }
    assert "hint" not in classify_mcp_tool_error(McpToolError("MCP_NOT_FOUND", "No."))
