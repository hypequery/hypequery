"""RFC 0012 NDJSON adapter for the Python protocol implementation."""

from __future__ import annotations

import json
import math
from collections.abc import Callable
from typing import Literal

from hypequery import __version__

from .bundle_codec import prepare_protocol_deployment_bundle_manifest
from .bundles import validate_protocol_deployment_bundle_manifest
from .business_context import ProtocolBusinessContextLimits
from .business_context_codec import prepare_protocol_business_context
from .cache_keys import (
    ProtocolCacheKeyError,
    derive_protocol_cache_key,
    derive_protocol_cache_namespace_token,
)
from .cache_preimages import ProtocolCachePreimageError, build_protocol_cache_preimage
from .client_contract.conformance import handle_client_contract
from .deployment_codec import (
    prepare_protocol_deployment_contract,
    prepare_protocol_deployment_contract_v3,
)
from .deployment_fixtures import materialize_bundle_fixture, materialize_release_fixture
from .deployments import (
    validate_protocol_deployment_contract,
    validate_protocol_deployment_contract_v3,
)
from .errors import (
    ProtocolBusinessContextError,
    ProtocolDeploymentBundleError,
    ProtocolDeploymentError,
    ProtocolDeploymentReleaseError,
    ProtocolExpressionError,
    ProtocolIdentifierError,
    ProtocolQueryDiagnosticsError,
    ProtocolQueryEventError,
    ProtocolQueryImplementationError,
    ProtocolSchemaError,
    ProtocolValueError,
)
from .expression_fixtures import (
    materialize_expression_fixture,
    normalize_expression_wire_numbers,
)
from .expressions import validate_protocol_expression, validate_protocol_semantic_query
from .fixture_primitives import UnsafeAccessor, generator_integer
from .identifiers import (
    parse_protocol_identifier,
    parse_protocol_qualified_identifier,
    split_protocol_qualified_identifier,
)
from .query_event_fixtures import materialize_diagnostics_fixture, materialize_event_fixture
from .query_events import validate_protocol_query_diagnostics, validate_protocol_query_event
from .query_implementation_fixtures import materialize_implementation_fixture
from .query_implementations import validate_protocol_query_implementation
from .releases import (
    prepare_protocol_deployment_release_envelope,
    validate_protocol_deployment_release_envelope,
)
from .schema_fixtures import (
    materialize_schema_fixture,
    normalize_schema_wire_numbers,
)
from .schemas import validate_protocol_schema
from .sql_expressions import validate_protocol_sql_expression
from .stdio_adapter import run_stdio_adapter
from .values import (
    decode_canonical_value,
    encode_canonical_value,
    hash_canonical_value,
    validate_canonical_value,
)
from .wire_numbers import to_binary64_tree

FAMILIES = (
    "client-contract-v1",
    "cache-keys-v1",
    "cache-preimages-v1",
    "tagged-values-v1",
    "identifiers-v1",
    "expressions-v1",
    "expressions-v2",
    "query-schemas-v1",
    "query-implementations-v1",
    "query-events-v1",
    "query-diagnostics-v1",
    "deployments-v2",
    "deployments-v3",
    "deployment-bundles-v1",
    "deployment-releases-v1",
    "business-context-v1",
    "field-sql-v1",
)
HOSTILE_OBJECT_SUITE = {
    "count": 7,
    "mechanisms": [
        "property-descriptor",
        "custom-mapping",
        "__iter__",
        "__str__",
        "dict-subclass",
        "__getattr__",
        "cycle",
    ],
}


def _array(values: list[object]) -> dict[str, object]:
    return {"$hypequery": {"type": "array", "version": 1, "values": values}}


def _materialize_tagged_value(generator: dict[str, object]) -> object:
    kind = generator.get("type")
    if kind == "nested-array":
        value = generator.get("leaf")
        for _ in range(generator_integer(generator, "depth")):
            value = _array([value])
        return value
    if kind == "array":
        return _array([generator.get("value")] * generator_integer(generator, "items"))
    if kind == "array-tree":
        branch = [generator.get("value")] * generator_integer(generator, "itemsPerBranch")
        branches = generator_integer(generator, "branches")
        return _array([_array(list(branch)) for _ in range(branches)])
    if kind == "repeat-string":
        text = generator.get("utf8", "")
        if type(text) is not str:
            raise RuntimeError("generator field 'utf8' must be a string")
        return text * generator_integer(generator, "count")
    if kind == "non-finite-float":
        values = {"NaN": math.nan, "Infinity": math.inf, "-Infinity": -math.inf}
        return values[str(generator.get("value"))]
    if kind == "unsafe-accessor":
        return UnsafeAccessor()
    raise RuntimeError(f"unknown tagged-value generator: {kind!r}")


def _materialize_identifier(generator: dict[str, object]) -> str:
    kind = generator.get("type")
    if kind == "repeat-string":
        value = generator.get("value")
        if type(value) is not str:
            raise RuntimeError("generator field 'value' must be a string")
        return value * generator_integer(generator, "count")
    if kind == "qualified-segments":
        segment = generator.get("segment")
        if type(segment) is not str:
            raise RuntimeError("generator field 'segment' must be a string")
        return ".".join([segment] * generator_integer(generator, "count"))
    raise RuntimeError(f"unknown identifier generator: {kind!r}")


def _handle_tagged_value(role: str, case: dict[str, object]) -> dict[str, object]:
    try:
        if role == "success":
            # The runner's wire JSON has already erased JavaScript's distinction
            # between integer-looking and floating-point number tokens. Decode
            # the case as JSON again so Python ints at value positions regain
            # the binary64 semantics the fixture protocol defines.
            value = decode_canonical_value(
                json.dumps(case.get("value"), separators=(",", ":"), allow_nan=False)
            )
            return {
                "ok": True,
                "output": {
                    "canonicalHex": encode_canonical_value(value).hex(),
                    "sha256": hash_canonical_value(value),
                },
            }
        if "sourceUtf8" in case:
            source = case["sourceUtf8"]
            if type(source) is not str:
                raise RuntimeError("sourceUtf8 must be a string")
            decode_canonical_value(source)
        else:
            generator = case.get("generator")
            declared = case.get("declaredClickHouseType")
            declared_type = declared if type(declared) is str else None
            if type(generator) is dict:
                validate_canonical_value(
                    _materialize_tagged_value(generator),
                    declared_clickhouse_type=declared_type,
                )
            else:
                decode_canonical_value(
                    json.dumps(case.get("value"), separators=(",", ":"), allow_nan=False),
                    declared_clickhouse_type=declared_type,
                )
        return {"ok": True}
    except ProtocolValueError as error:
        return {"ok": False, "code": error.code}


def _handle_identifier(role: str, case: dict[str, object]) -> dict[str, object]:
    mode = case.get("mode")
    if mode not in ("simple", "qualified"):
        raise RuntimeError("identifier case mode must be 'simple' or 'qualified'")
    simple = mode == "simple"

    try:
        if role == "success":
            value = case.get("value")
            if simple:
                segments = [parse_protocol_identifier(value)]
            else:
                parsed = parse_protocol_qualified_identifier(value)
                segments = list(split_protocol_qualified_identifier(parsed))
            return {"ok": True, "output": {"segments": segments}}

        generator = case.get("generator")
        value = _materialize_identifier(generator) if type(generator) is dict else case.get("value")
        if simple:
            parse_protocol_identifier(value)
        else:
            parse_protocol_qualified_identifier(value)
        return {"ok": True}
    except ProtocolIdentifierError as error:
        return {"ok": False, "code": error.code}


def _handle_expression(
    case: dict[str, object], section: object, extension: Literal[1, 2]
) -> dict[str, object]:
    generator = case.get("generator")
    value = (
        materialize_expression_fixture(generator) if type(generator) is dict else case.get("value")
    )
    value = normalize_expression_wire_numbers(value)
    try:
        if section == "/queries" or case.get("mode") == "query":
            validate_protocol_semantic_query(value, extension=extension)
        else:
            validate_protocol_expression(value, extension=extension)
        return {"ok": True}
    except ProtocolExpressionError as error:
        return {"ok": False, "code": error.code}


def _handle_schema(case: dict[str, object]) -> dict[str, object]:
    generator = case.get("generator")
    value = materialize_schema_fixture(generator) if type(generator) is dict else case.get("value")
    try:
        validate_protocol_schema(normalize_schema_wire_numbers(value))
        return {"ok": True}
    except ProtocolSchemaError as error:
        return {"ok": False, "code": error.code}


def _handle_implementation(case: dict[str, object]) -> dict[str, object]:
    """Route a case to the surface it names: a SQL fragment or an implementation."""

    generator = case.get("generator")
    value = (
        materialize_implementation_fixture(generator)
        if type(generator) is dict
        else case.get("value")
    )
    validate = (
        validate_protocol_sql_expression
        if case.get("surface") == "sql-expression"
        else validate_protocol_query_implementation
    )
    try:
        validate(value)
        return {"ok": True}
    except ProtocolQueryImplementationError as error:
        return {"ok": False, "code": error.code}


def _handle_deployment(role: str, case: dict[str, object], version: int) -> dict[str, object]:
    # Every number in a contract is binary64 in the reference implementation,
    # so the whole tree is re-read that way before validation.
    value = to_binary64_tree(case.get("value"))
    try:
        v3 = version == 3
        if role == "identity":
            prepare = (
                prepare_protocol_deployment_contract_v3
                if v3
                else prepare_protocol_deployment_contract
            )
            prepared = prepare(value)
            return {
                "ok": True,
                "output": {"canonical": prepared.canonical, "sha256": prepared.identity},
            }
        (validate_protocol_deployment_contract_v3 if v3 else validate_protocol_deployment_contract)(
            value
        )
        return {"ok": True}
    except ProtocolDeploymentError as error:
        return {"ok": False, "code": error.code}


def _handle_field_sql(case: dict[str, object]) -> dict[str, object]:
    """RFC 0033: one field's SQL envelope, or a contract that carries field SQL.

    Inside a contract an envelope failure keeps its query-implementation code.
    """

    try:
        if case.get("surface") == "deployment":
            validate_protocol_deployment_contract(to_binary64_tree(case.get("value")))
        else:
            validate_protocol_sql_expression(case.get("value"))
        return {"ok": True}
    except (ProtocolDeploymentError, ProtocolQueryImplementationError) as error:
        return {"ok": False, "code": error.code}


def _fixture_value(
    case: dict[str, object],
    materialize: Callable[[dict[str, object]], object],
) -> object:
    generator = case.get("generator")
    if type(generator) is dict:
        return materialize(generator)
    return to_binary64_tree(case.get("value"))


def _handle_bundle(role: str, case: dict[str, object]) -> dict[str, object]:
    value = _fixture_value(case, materialize_bundle_fixture)
    try:
        if role == "identity":
            prepared = prepare_protocol_deployment_bundle_manifest(value)
            return {
                "ok": True,
                "output": {"canonical": prepared.canonical, "sha256": prepared.identity},
            }
        validate_protocol_deployment_bundle_manifest(value)
        return {"ok": True}
    except ProtocolDeploymentBundleError as error:
        return {"ok": False, "code": error.code}


def _handle_release(role: str, case: dict[str, object]) -> dict[str, object]:
    value = _fixture_value(case, materialize_release_fixture)
    try:
        if role == "identity":
            prepared = prepare_protocol_deployment_release_envelope(value)
            return {
                "ok": True,
                "output": {"canonical": prepared.canonical, "sha256": prepared.identity},
            }
        validate_protocol_deployment_release_envelope(value)
        return {"ok": True}
    except ProtocolDeploymentReleaseError as error:
        return {"ok": False, "code": error.code}


_BUSINESS_CONTEXT_LIMITS = {
    "maxTextLength": "max_text_length",
    "maxItems": "max_items",
    "maxBytes": "max_bytes",
}


def _handle_business_context(role: str, case: dict[str, object]) -> dict[str, object]:
    # Every role encodes, so the canonical byte limit is checked as well as the document.
    limits = case.get("limits")
    configured = (
        ProtocolBusinessContextLimits(
            **{_BUSINESS_CONTEXT_LIMITS[key]: value for key, value in limits.items()}
        )
        if type(limits) is dict
        else ProtocolBusinessContextLimits()
    )
    try:
        prepared = prepare_protocol_business_context(case.get("value"), limits=configured)
    except ProtocolBusinessContextError as error:
        return {"ok": False, "code": error.code}
    if role != "identity":
        return {"ok": True}
    return {"ok": True, "output": {"canonical": prepared.canonical, "sha256": prepared.identity}}


def _handle_query_event(case: dict[str, object]) -> dict[str, object]:
    try:
        validate_protocol_query_event(_fixture_value(case, materialize_event_fixture))
        return {"ok": True}
    except ProtocolQueryEventError as error:
        return {"ok": False, "code": error.code}


def _handle_query_diagnostics(case: dict[str, object]) -> dict[str, object]:
    try:
        validate_protocol_query_diagnostics(_fixture_value(case, materialize_diagnostics_fixture))
        return {"ok": True}
    except ProtocolQueryDiagnosticsError as error:
        return {"ok": False, "code": error.code}


def _handle_cache_key(role: str, case: dict[str, object]) -> dict[str, object]:
    generator = case.get("generator")
    if type(generator) is dict:
        if generator.get("type") != "repeat-string" or type(generator.get("utf8")) is not str:
            raise RuntimeError(f"unknown cache-key generator: {generator.get('type')!r}")
        preimage = str(generator["utf8"]) * generator_integer(generator, "count")
    else:
        preimage = str(case.get("preimageUtf8", ""))
    namespace = case.get("namespace")
    if type(namespace) is not dict:
        raise RuntimeError("cache-key case is missing its namespace")
    secret = bytes.fromhex(str(case.get("secretHex", "")))
    project = namespace.get("project")
    environment = namespace.get("environment")
    try:
        key = derive_protocol_cache_key(
            secret=secret,
            project=project,  # type: ignore[arg-type] # validated by the deriver
            environment=environment,  # type: ignore[arg-type]
            key_version=case.get("keyVersion"),  # type: ignore[arg-type]
            preimage=preimage,
        )
    except ProtocolCacheKeyError as error:
        return {"ok": False, "code": error.code}
    if role != "success":
        return {"ok": True}
    token = derive_protocol_cache_namespace_token(
        secret,
        project,  # type: ignore[arg-type]
        environment,  # type: ignore[arg-type]
    )
    return {"ok": True, "output": {"key": key, "namespaceToken": token}}


def _handle_cache_preimage(role: str, case: dict[str, object]) -> dict[str, object]:
    tenant = case.get("tenant")
    try:
        preimage = build_protocol_cache_preimage(
            secret=bytes.fromhex(str(case.get("secretHex", ""))),
            definition_identity=case.get("definitionIdentity"),  # type: ignore[arg-type]
            query=case.get("query"),
            tenant=tenant if isinstance(tenant, dict) else {},
            row_limit=case.get("rowLimit"),  # type: ignore[arg-type]
        )
    except ProtocolCachePreimageError as error:
        return {"ok": False, "code": error.code}
    if role != "success":
        return {"ok": True}
    return {"ok": True, "output": {"preimageUtf8": preimage}}


def _handle(family: str, role: str, case: dict[str, object], section: object) -> dict[str, object]:
    role_handlers = {
        "client-contract-v1": handle_client_contract,
        "cache-keys-v1": _handle_cache_key,
        "business-context-v1": _handle_business_context,
    }
    if family in role_handlers:
        return role_handlers[family](role, case)
    case_handlers = {
        "query-schemas-v1": _handle_schema,
        "query-implementations-v1": _handle_implementation,
        "query-events-v1": _handle_query_event,
        "query-diagnostics-v1": _handle_query_diagnostics,
        "field-sql-v1": _handle_field_sql,
    }
    if family in case_handlers:
        return case_handlers[family](case)
    if family == "cache-preimages-v1":
        return _handle_cache_preimage(role, case)
    if family == "tagged-values-v1":
        return _handle_tagged_value(role, case)
    if family == "identifiers-v1":
        return _handle_identifier(role, case)
    if family == "expressions-v1":
        return _handle_expression(case, section, 1)
    if family == "expressions-v2":
        return _handle_expression(case, section, 2)
    if family == "deployments-v2":
        return _handle_deployment(role, case, 2)
    if family == "deployments-v3":
        return _handle_deployment(role, case, 3)
    if family == "deployment-bundles-v1":
        return _handle_bundle(role, case)
    if family == "deployment-releases-v1":
        return _handle_release(role, case)
    raise RuntimeError(f"unsupported fixture family: {family!r}")


def main() -> int:
    """Run the adapter loop until the conformance runner sends ``end``."""

    return run_stdio_adapter(
        implementation="hypequery",
        version=__version__,
        language="python",
        families=FAMILIES,
        handle=_handle,
        hostile_object_suite=HOSTILE_OBJECT_SUITE,
    )


if __name__ == "__main__":
    raise SystemExit(main())
