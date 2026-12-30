"""Canonical client artifacts from trusted logical endpoint definitions."""

from __future__ import annotations

from collections.abc import Sequence

from ...protocol import (
    PreparedProtocolClientContract,
    prepare_protocol_client_contract,
    without_client_field_metadata,
)
from ..constants import SUPPORTED_TIME_GRAINS
from ..registry import DatasetRegistry
from ..utils.derived_measures import base_measure_names
from .annotations import endpoint_annotations
from .fields import public_fields
from .models import ClientEndpointDefinition


def endpoint_descriptor(
    definition: ClientEndpointDefinition, registry: DatasetRegistry | None, mount_path: str
) -> dict[str, object]:
    dataset = definition.dataset
    if not definition.path.startswith("/"):
        raise ValueError("client endpoint path must be absolute")
    if registry is not None:
        registered = registry.get(dataset.name)
        if registered is not None and registered != dataset:
            raise ValueError("client endpoint differs from its registered dataset definition")
    related = frozenset(definition.related)
    dimensions, measures, filters = public_fields(dataset, registry, related)
    node: dict[str, object] = {
        "id": dataset.name,
        "kind": "dataset",
        "dataset": dataset.name,
        "path": mount_path + definition.path,
        "dimensions": dimensions,
        "measures": measures,
        "filters": filters,
        "metadata": True,
        "limits": definition.profile.limits(dataset),
        "time": None
        if dataset.time_key is None
        else {
            "grains": sorted(dataset.time_grains or SUPPORTED_TIME_GRAINS),
            "defaultTimezone": definition.profile.default_timezone,
            "timezone": True,
            "periodFormat": "calendar-date-or-local-datetime-v1",
        },
    }
    # An endpoint's default selection is the base measures it can serve.
    node["defaultMeasures"] = [
        name for name in base_measure_names(dataset.measures) if name in measures
    ]
    annotations = endpoint_annotations(dataset, registry, dimensions, measures)
    if annotations is not None:
        node["annotations"] = annotations
    return node


def export_client_contract(
    endpoints: Sequence[ClientEndpointDefinition],
    *,
    registry: DatasetRegistry | None = None,
    mount_path: str = "",
    field_metadata: bool = False,
) -> PreparedProtocolClientContract:
    """Export a deterministic build view without importing or connecting a backend.

    mount_path is trusted host configuration, not a proxy/request header. Supply
    final paths including router/inclusion prefixes; this pure function cannot
    infer how an application is mounted. Live authorized views belong to Serve.

    *field_metadata* also advertises each field's synonyms, examples, format,
    unit and currency. Consumers released before these members existed reject
    them, so it is off by default.
    """
    return export_registered_client_contract(
        [(endpoint, registry) for endpoint in endpoints],
        mount_path=mount_path,
        field_metadata=field_metadata,
    )


def export_registered_client_contract(
    endpoints: Sequence[tuple[ClientEndpointDefinition, DatasetRegistry | None]],
    *,
    mount_path: str = "",
    field_metadata: bool = False,
) -> PreparedProtocolClientContract:
    """Export a build view where each endpoint resolves fields in its own registry.

    Separate clients may register different datasets under one name, so their
    registries are never merged into a shared namespace. Field vocabulary is
    always validated, and advertised only with *field_metadata*.
    """
    if mount_path and (not mount_path.startswith("/") or mount_path.endswith("/")):
        raise ValueError("mount_path must be empty or an absolute path without a trailing slash")
    prepared = prepare_protocol_client_contract(
        {
            "kind": "hypequery-client-contract",
            "version": 1,
            "view": "build",
            "endpoints": [
                endpoint_descriptor(endpoint, registry, mount_path)
                for endpoint, registry in endpoints
            ],
        }
    )
    return prepared if field_metadata else without_client_field_metadata(prepared)
