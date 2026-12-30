"""Per-endpoint allowed-grain schemas, without changing shared wire names."""

from __future__ import annotations

from pydantic import BaseModel, Field, StrictStr, create_model, field_validator

from ...datasets.dataset import Dataset
from ...datasets.utils.portable_grains import unsupported_time_grain_error
from ..models import QueryRequest


def endpoint_query_model(dataset: Dataset) -> type[BaseModel]:
    if dataset.time_grains is None:
        return QueryRequest
    grains = dataset.time_grains

    def validate_grain(grain: str | None) -> str | None:
        error = None if grain is None else unsupported_time_grain_error(grains, grain)
        if error is not None:
            raise ValueError(error)
        return grain

    return create_model(
        "DatasetQuery_" + dataset.name,
        __base__=QueryRequest,
        __validators__={"_allowed_grain": field_validator("by")(validate_grain)},
        by=(StrictStr | None, Field(default=None, json_schema_extra={"enum": [*grains, None]})),
    )
