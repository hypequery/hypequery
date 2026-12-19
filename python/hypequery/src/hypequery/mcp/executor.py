"""Serve the MCP tools from an authorized client contract.

Ports `@hypequery/mcp`'s `HypequeryMCPHttpExecutor`. The backend owns SQL,
authentication and tenant scope; the executor advertises the contract's
schemas, validates every call with the shared client-query validator, posts
the plan, and checks the result against it. Every operation re-reads the
authorized contract, so a revoked principal is refused at once, and a changed
contract is adopted in place: there is no session to invalidate. A `409` from
a query is `MCP_STALE_CONTRACT`, which the agent answers by listing tools again.

Optional business context is served as `@hypequery/mcp`'s
`createMCPExecutor({ businessContext })` serves it: in `list_datasets` and from
`get_business_context`, listed only when there is some.
"""

from __future__ import annotations

import copy
import time
from collections.abc import Mapping

from ..protocol import (
    ClientContractToolSchemas,
    ClientQueryPlan,
    ProtocolClientContract,
    ProtocolClientContractError,
    build_client_contract_tool_schemas,
    decode_protocol_client_contract,
    validate_protocol_client_query,
)
from .backends.base import BackendResponse, ContractBackend
from .budgets import (
    CatalogBudget,
    ExecutionBudget,
    QueryLimits,
    assert_manifest_within_budget,
    assert_within_budget,
    within_budget,
)
from .errors import McpToolError, result_too_large, stale_contract
from .manifest import client_tool_manifest
from .responses import (
    ToolResult,
    compact_json,
    error_response,
    result_too_large_response,
    tool_response,
)
from .utils.arguments import tool_arguments
from .utils.business_context import (
    McpBusinessContext,
    copy_business_context,
    list_datasets_business_context,
    resolve_mcp_business_context,
)
from .utils.discovery import client_dataset_list, client_dataset_names, client_dataset_profile
from .utils.profile import mcp_client_profile
from .utils.query_hints import client_query_field_hint, client_query_target_hint
from .utils.results import client_http_result

DEFAULT_MAX_CONTRACT_BYTES = 262_144
MAX_CONTRACT_BYTES = 1_048_576
#: A bridged result is never larger than this, whatever the execution budget.
MAX_BRIDGE_RESPONSE_BYTES = 1_048_576
#: How long after `create()` its contract still answers for the first operation, so an
#: executor built for one request reads discovery once.
CREATED_CONTRACT_REUSE_SECONDS = 1.0

QUERY_ARGUMENTS = (
    "dataset",
    "metric",
    "dimensions",
    "measures",
    "filters",
    "having",
    "grain",
    "timezone",
    "orderBy",
    "limit",
    "offset",
    "includeMeta",
)

GUIDE_TEXT = (
    "Use only the authorized endpoints and tool schemas. A metric-only dataset group is "
    "not a query_dataset target. Each endpoint retains its own fields, defaults and "
    "limits. For pagination, request includeMeta=true when metadata is available and "
    "follow pagination.hasMore and offset + limit. Tenant and credentials belong to the "
    "backend host. After a stale-contract error, list tools again.\n"
)


def _require_success(response: BackendResponse) -> None:
    if response.status == 200:
        return
    if response.status in (401, 403):
        raise McpToolError("MCP_UNAUTHORIZED", "Backend access denied.")
    if response.status == 409:
        raise stale_contract()
    raise McpToolError(
        "MCP_EXECUTION_FAILED",
        "Backend request was refused.",
        retryable=response.status == 429 or response.status >= 500,
    )


def _json_text(response: BackendResponse) -> str:
    media = (response.content_type or "").split(";", 1)[0].strip().lower()
    if media != "application/json" and not (
        media.startswith("application/") and media.endswith("+json")
    ):
        raise McpToolError("MCP_EXECUTION_FAILED", "Backend did not return JSON.", retryable=False)
    if response.oversized:
        raise result_too_large("Backend response exceeds its byte limit.")
    try:
        # Like TextDecoder: one leading byte-order mark is not part of the JSON.
        return response.body.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise McpToolError(
            "MCP_EXECUTION_FAILED", "Backend response could not be read.", retryable=False
        ) from None


def _decode_contract(text: str) -> ProtocolClientContract:
    try:
        contract = decode_protocol_client_contract(text)
    except ProtocolClientContractError:
        contract = None
    if contract is None or contract["view"] != "authorized":
        raise McpToolError(
            "MCP_EXECUTION_FAILED",
            "Backend returned an invalid authorized client contract.",
            retryable=False,
        )
    return contract


class ClientContractExecutor:
    """The MCP tools for one principal's authorized client contract."""

    def __init__(
        self,
        backend: ContractBackend,
        contract: ProtocolClientContract,
        *,
        budget: ExecutionBudget,
        query_limits: QueryLimits,
        catalog_budget: CatalogBudget,
        max_contract_bytes: int,
        business_context: Mapping[str, object] | None = None,
    ) -> None:
        self._backend = backend
        # Validated before anything is advertised; an empty document is no context.
        self._business_context: McpBusinessContext | None = resolve_mcp_business_context(
            business_context
        )
        self._budget = budget
        self._contract_bytes = max_contract_bytes
        self._query_limits = query_limits
        self._catalog_budget = catalog_budget
        self._adopt(contract)
        #: When the contract `create()` read arrived; it answers for the first operation soon after.
        self._loaded_at: float | None = time.monotonic()

    def _adopt(self, contract: ProtocolClientContract) -> None:
        """Serve *contract* from now on; a manifest over budget leaves the old view in place."""

        schemas = build_client_contract_tool_schemas(
            mcp_client_profile(contract, self._query_limits)
        )
        manifest = assert_manifest_within_budget(
            client_tool_manifest(
                schemas,
                contract["contentHash"],
                business_context=self._business_context is not None,
            ),
            self._catalog_budget,
        )
        self._schemas: ClientContractToolSchemas = schemas
        self._manifest = manifest
        self._authorized_hash = contract["contentHash"]

    @classmethod
    async def create(
        cls,
        backend: ContractBackend,
        *,
        budget: ExecutionBudget | None = None,
        query_limits: QueryLimits | None = None,
        catalog_budget: CatalogBudget | None = None,
        max_contract_bytes: int = DEFAULT_MAX_CONTRACT_BYTES,
        business_context: Mapping[str, object] | None = None,
    ) -> ClientContractExecutor:
        """Discover the authorized contract; later operations re-read it.

        *business_context* is reviewed guidance from `define_business_context`:
        `list_datasets` carries it (only its summary when over 32 KiB) and
        `get_business_context` returns it, so agents read the KPI definitions,
        glossary, conventions and caveats before they answer. It never changes
        what a query returns, nor the manifest hash.
        """

        # Refuse an invalid document before contacting the backend.
        resolve_mcp_business_context(business_context)
        if type(max_contract_bytes) is not int or not 1 <= max_contract_bytes <= MAX_CONTRACT_BYTES:
            raise ValueError(
                f"max_contract_bytes must be an integer between 1 and {MAX_CONTRACT_BYTES}"
            )
        configured = budget or ExecutionBudget()
        effective = ExecutionBudget(
            configured.timeout_seconds,
            min(configured.max_response_bytes, MAX_BRIDGE_RESPONSE_BYTES),
        )

        async def discover() -> ProtocolClientContract:
            response = await backend.discover(max_contract_bytes)
            _require_success(response)
            return _decode_contract(_json_text(response))

        contract = await within_budget(discover, effective)
        return cls(
            backend,
            contract,
            budget=effective,
            query_limits=query_limits or QueryLimits(),
            catalog_budget=catalog_budget or CatalogBudget(),
            max_contract_bytes=max_contract_bytes,
            business_context=business_context,
        )

    @property
    def manifest_hash(self) -> str:
        return self._schemas["manifest_hash"]

    @property
    def manifest(self) -> dict[str, object]:
        """The current `tools/list` result, without re-reading the contract."""

        return copy.deepcopy(self._manifest)

    @property
    def contract(self) -> ProtocolClientContract:
        """The MCP profile of the current contract: its limits narrowed to the host's."""

        return self._schemas["contract"]

    async def _current(self) -> None:
        """Re-read the contract and adopt it if it changed.

        Callers that validated input earlier compare ``_authorized_hash`` with the hash
        they validated against: a concurrent call may be the one that adopted the change.
        """

        loaded_at, self._loaded_at = self._loaded_at, None
        if loaded_at is not None and time.monotonic() - loaded_at < CREATED_CONTRACT_REUSE_SECONDS:
            return
        response = await self._backend.discover(self._contract_bytes)
        _require_success(response)
        contract = _decode_contract(_json_text(response))
        if contract["contentHash"] != self._authorized_hash:
            self._adopt(contract)

    async def list_tools(self) -> dict[str, object]:
        await within_budget(self._current, self._budget)
        return copy.deepcopy(self._manifest)

    def _plan(self, name: str, arguments: Mapping[str, object] | None) -> ClientQueryPlan:
        query = tool_arguments(arguments, QUERY_ARGUMENTS)
        endpoint = next(
            (
                e
                for e in self.contract["endpoints"]
                if (
                    e["kind"] == "dataset" and e["id"] == query.get("dataset")
                    if name == "query_dataset"
                    else e["kind"] == "metric"
                    and e["dataset"] == query.get("dataset")
                    and e["id"] == query.get("metric")
                )
            ),
            None,
        )
        if endpoint is None:
            hint = client_query_target_hint(self.contract, name)
            raise McpToolError("MCP_INVALID_ARGUMENTS", f"Invalid client query target.{hint}")
        try:
            return validate_protocol_client_query(self.contract, endpoint["id"], query, "mcp")
        except ProtocolClientContractError as error:
            # The pointer and the hint name contract members or an index, never a
            # submitted value.
            path = error.path
            message = (
                f"Invalid client query at {path}.{client_query_field_hint(endpoint, path)}"
                if path
                else "Invalid client query."
            )
            raise McpToolError("MCP_INVALID_ARGUMENTS", message) from None

    def _dataset_argument(self, arguments: Mapping[str, object] | None) -> str:
        dataset = tool_arguments(arguments, ("dataset",)).get("dataset")
        if type(dataset) is not str or dataset not in client_dataset_names(self.contract):
            raise McpToolError("MCP_NOT_FOUND", "Dataset group not found.")
        return dataset

    def _prepare(
        self, name: str, arguments: Mapping[str, object] | None
    ) -> tuple[ClientQueryPlan | None, str | None, bool]:
        """Validate a call against the contract held now; nothing is fetched."""

        if name in ("query_dataset", "query_metric"):
            return self._plan(name, arguments), None, False
        if name == "list_datasets":
            tool_arguments(arguments, ())
            return None, None, False
        if name == "get_dataset_schema":
            return None, self._dataset_argument(arguments), False
        if name == "get_business_context" and self._business_context is not None:
            # Like `@hypequery/mcp`, the tool takes no input and reads none.
            return None, None, True
        raise McpToolError("MCP_UNKNOWN_TOOL", "Unknown client tool.")

    async def _execute(self, name: str, arguments: Mapping[str, object] | None) -> ToolResult:
        # Arguments are checked before any request, then again if the contract changed meanwhile.
        prepared_with = self._authorized_hash
        plan, dataset, context = self._prepare(name, arguments)
        await self._current()
        if self._authorized_hash != prepared_with:
            plan, dataset, context = self._prepare(name, arguments)
        value: dict[str, object]
        if context and self._business_context is not None:
            # The document was bounded when the executor was built (at most 1 MiB
            # canonical, the business context v1 ceiling), and the response carries
            # it twice (text and structured). Checking it against the per-query
            # response budget would refuse a valid document that `list_datasets`
            # points the agent at, so, as in `@hypequery/mcp`, it is returned whole.
            return tool_response({"businessContext": copy_business_context(self._business_context)})
        if plan is not None:
            endpoint = plan["endpoint"]
            response = await self._backend.query(
                endpoint["path"],
                plan["body"],
                endpoint["schemaHash"],
                self._budget.max_response_bytes,
            )
            _require_success(response)
            value = client_http_result(_json_text(response), plan)
        elif dataset is None:
            value = client_dataset_list(self.contract)
            if self._business_context is not None:
                value["businessContext"] = list_datasets_business_context(self._business_context)
        else:
            value = client_dataset_profile(self.contract, dataset)
        result = tool_response(value)
        assert_within_budget(result, self._budget)
        return result

    async def call_tool(
        self, name: str, arguments: Mapping[str, object] | None = None
    ) -> ToolResult:
        """Run one tool; every failure is a tool result, never an exception."""

        try:
            # Fail fast on bad arguments, before the budget's clock or any request starts.
            self._prepare(name, arguments)
            return await within_budget(lambda: self._execute(name, arguments), self._budget)
        except Exception as error:
            result = error_response(error)
            try:
                assert_within_budget(result, self._budget)
            except McpToolError:
                return result_too_large_response()
            return result

    async def list_prompts(self) -> dict[str, object]:
        await within_budget(self._current, self._budget)
        return {
            "prompts": [
                {
                    "name": "dataset_guide",
                    "description": "Guide to the authorized client endpoint profiles",
                    "arguments": [{"name": "dataset", "required": False}],
                }
            ]
        }

    async def get_prompt(
        self, name: str, arguments: Mapping[str, object] | None = None
    ) -> dict[str, object]:
        """`dataset_guide`: usage rules plus the authorized profiles. Raises `McpToolError`."""

        dataset = tool_arguments(arguments, ("dataset",)).get("dataset")

        def known() -> bool:
            return dataset is None or (
                type(dataset) is str and dataset in client_dataset_names(self.contract)
            )

        if name != "dataset_guide" or not known():
            raise McpToolError("MCP_NOT_FOUND", "Client guide not found.")
        # A changed contract may no longer have the group asked for.
        await within_budget(self._current, self._budget)
        if not known():
            raise McpToolError("MCP_NOT_FOUND", "Client guide not found.")
        profiles = (
            client_dataset_profile(self.contract, dataset)
            if isinstance(dataset, str)
            else client_dataset_list(self.contract)
        )
        result: dict[str, object] = {
            "messages": [
                {
                    "role": "user",
                    "content": {"type": "text", "text": GUIDE_TEXT + compact_json(profiles)},
                }
            ]
        }
        assert_within_budget(result, self._budget)
        return result
