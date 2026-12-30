"""`list_datasets` and `get_dataset_schema` answers from an authorized contract."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Literal

from ...protocol import ProtocolClientContract, ProtocolClientEndpoint

GENERIC_DESCRIPTION = "Authorized client endpoints."


def _dataset_endpoints(contract: ProtocolClientContract) -> list[ProtocolClientEndpoint]:
    """The endpoints offered as tools.

    An older server's contract can still hold metric endpoints; MCP no longer
    has a tool for them, so they are left out.
    """

    return [endpoint for endpoint in contract["endpoints"] if endpoint["kind"] == "dataset"]


def client_dataset_names(contract: ProtocolClientContract) -> list[str]:
    return sorted({endpoint["dataset"] for endpoint in _dataset_endpoints(contract)})


def _group(contract: ProtocolClientContract, dataset: str) -> list[ProtocolClientEndpoint]:
    return [e for e in _dataset_endpoints(contract) if e["dataset"] == dataset]


def _group_text(
    endpoints: Sequence[ProtocolClientEndpoint], key: Literal["label", "description"]
) -> str | None:
    """Text from the first endpoint that has it."""

    for endpoint in endpoints:
        annotations = endpoint.get("annotations")
        if annotations is not None and key in annotations:
            return annotations[key]
    return None


def client_dataset_profile(contract: ProtocolClientContract, dataset: str) -> dict[str, object]:
    """Each endpoint's own permissions, never merged into a synthetic dataset."""

    endpoints = _group(contract, dataset)
    profile: dict[str, object] = {"name": dataset}
    label, description = _group_text(endpoints, "label"), _group_text(endpoints, "description")
    if label is not None:
        profile["label"] = label
    if description is not None:
        profile["description"] = description
    profile["endpoints"] = [
        {key: value for key, value in e.items() if key not in ("path", "schemaHash")}
        for e in endpoints
    ]
    return profile


def client_dataset_list(contract: ProtocolClientContract) -> dict[str, object]:
    datasets: list[dict[str, object]] = []
    for name in client_dataset_names(contract):
        endpoints = _group(contract, name)
        entry: dict[str, object] = {"name": name}
        label = _group_text(endpoints, "label")
        if label is not None:
            entry["label"] = label
        description = _group_text(endpoints, "description")
        entry["description"] = GENERIC_DESCRIPTION if description is None else description
        entry["dimensionCount"] = len({key for e in endpoints for key in e["dimensions"]})
        entry["measureCount"] = len({key for e in endpoints for key in e["measures"]})
        datasets.append(entry)
    return {"datasets": datasets, "total": len(datasets)}
