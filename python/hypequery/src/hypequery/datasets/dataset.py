"""Strict dataset definition model."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Literal, TypeAlias, cast

from pydantic import Field, ValidationInfo, field_serializer, field_validator, model_validator

from ._base import DefinitionModel
from .constants import SUPPORTED_TIME_GRAINS
from .derived_measures import DerivedMeasure
from .dimensions import Dimension
from .immutability import freeze_mapping
from .measures import Measure
from .query_helpers import FilterOperator
from .relationships import Relationship
from .row_resolution import RowResolution
from .segments import Segment
from .time_measures import ShiftMeasure, WindowMeasure
from .utils.derived_measures import validate_derived_measures
from .utils.field_sql_validation import dataset_field_sql_error
from .utils.segments import segment_errors
from .utils.time_measure_validation import time_measure_errors
from .validation import (
    validate_identifier,
    validate_identifier_map,
    validate_non_empty,
    validate_qualified_identifier,
)


class FilterDefinition(DefinitionModel):
    """A named filter exposed by a dataset definition."""

    field: str
    label: str | None = None
    description: str | None = None
    operators: tuple[FilterOperator, ...] | None = None

    @field_validator("field")
    @classmethod
    def _valid_field(cls, value: str) -> str:
        return validate_qualified_identifier(value)


class DatasetLimits(DefinitionModel):
    """Optional per-dataset semantic query limits."""

    max_dimensions: int | None = Field(default=None, ge=0)
    max_measures: int | None = Field(default=None, ge=0)
    max_filters: int | None = Field(default=None, ge=0)
    max_result_size: int | None = Field(default=None, ge=0)
    #: Rows one stream (`stream`, `stream_arrow`, a streaming endpoint) may
    #: return, in place of `max_result_size`. A stream's memory stays flat, so
    #: an export can be allowed more rows than a page; ``None`` keeps
    #: `max_result_size`.
    max_stream_rows: int | None = Field(default=None, ge=1)


DefinitionMap: TypeAlias = Mapping[
    str,
    Dimension
    | Measure
    | DerivedMeasure
    | WindowMeasure
    | ShiftMeasure
    | FilterDefinition
    | Relationship
    | Segment,
]


class Dataset(DefinitionModel):
    """A normalized semantic model over one physical source."""

    kind: Literal["dataset"] = "dataset"
    name: str
    source: str
    tenant_key: str | None = None
    time_key: str | None = None
    time_grains: tuple[str, ...] | None = None
    dimensions: Mapping[str, Dimension]
    measures: Mapping[str, Measure | DerivedMeasure | WindowMeasure | ShiftMeasure] = Field(
        default_factory=dict
    )
    filters: Mapping[str, FilterDefinition] = Field(default_factory=dict)
    relationships: Mapping[str, Relationship] = Field(default_factory=dict)
    limits: DatasetLimits | None = None
    label: str | None = None
    description: str | None = None
    #: Read the source with FINAL, so superseded row versions never count (RFC 0021).
    row_resolution: RowResolution | None = None
    #: Named row filters a query selects by name (RFC 0015).
    segments: Mapping[str, Segment] = Field(default_factory=dict)

    @model_validator(mode="before")
    @classmethod
    def _default_filters(cls, value: object) -> object:
        if type(value) is not dict or "filters" in value:
            return value
        data = cast(dict[str, object], value).copy()
        raw_dimensions = data.get("dimensions")
        if not isinstance(raw_dimensions, Mapping):
            return data

        defaults: dict[str, FilterDefinition] = {}
        for name, raw_definition in cast(dict[object, object], raw_dimensions).items():
            if type(name) is not str:
                continue
            filterable = (
                raw_definition.filterable
                if isinstance(raw_definition, Dimension)
                else cast(dict[str, object], raw_definition).get("filterable")
                if type(raw_definition) is dict
                else None
            )
            if filterable is not False:
                defaults[name] = FilterDefinition(field=name)
        data["filters"] = defaults
        return data

    @field_validator("time_grains")
    @classmethod
    def _valid_grains(cls, grains: tuple[str, ...] | None) -> tuple[str, ...] | None:
        if grains is None:
            return None
        if not grains:
            raise ValueError("time_grains must be a non-empty sequence")
        for grain in grains:
            if grain not in SUPPORTED_TIME_GRAINS:
                raise ValueError(f'time_grains contains unsupported time grain "{grain}"')
        if len(set(grains)) != len(grains):
            raise ValueError("time_grains contains duplicates")
        return grains

    @field_validator("name")
    @classmethod
    def _valid_name(cls, value: str) -> str:
        return validate_identifier(value)

    @field_validator("source", "tenant_key", "time_key")
    @classmethod
    def _non_empty_physical_name(cls, value: str | None, info: ValidationInfo) -> str | None:
        if value is None:
            return None
        return validate_non_empty(value, field=info.field_name or "value")

    @field_serializer("dimensions", "measures", "filters", "relationships", "segments")
    def _serialize_definition_map(self, value: Mapping[str, object]) -> dict[str, object]:
        return dict(value)

    @model_validator(mode="after")
    def _valid_definition_names(self) -> Dataset:
        if self.time_grains is not None and self.time_key is None:
            raise ValueError("time_grains requires the dataset to define time_key")
        maps: tuple[DefinitionMap, ...] = (
            cast(DefinitionMap, self.dimensions),
            cast(DefinitionMap, self.measures),
            cast(DefinitionMap, self.filters),
            cast(DefinitionMap, self.relationships),
            cast(DefinitionMap, self.segments),
        )
        for definitions in maps:
            validate_identifier_map(definitions)
        segment_error = segment_errors(self.segments, self.dimensions, self.tenant_key)
        if segment_error is not None:
            raise ValueError(segment_error)
        if self.source in self.relationships:
            raise ValueError("relationship name must not match the dataset source")
        # RFC 0033: field SQL reads only the current row of this dataset's source.
        field_sql_error = dataset_field_sql_error(self.source, self.dimensions, self.measures)
        if field_sql_error is not None:
            raise ValueError(field_sql_error)
        validate_derived_measures(self.measures, self.dimensions)
        time_measure_error = time_measure_errors(self.measures, self.time_key)
        if time_measure_error is not None:
            raise ValueError(time_measure_error)
        object.__setattr__(self, "dimensions", freeze_mapping(self.dimensions))
        object.__setattr__(self, "measures", freeze_mapping(self.measures))
        object.__setattr__(self, "filters", freeze_mapping(self.filters))
        object.__setattr__(self, "relationships", freeze_mapping(self.relationships))
        object.__setattr__(self, "segments", freeze_mapping(self.segments))
        return self


def dataset(
    name: str,
    *,
    source: str,
    dimensions: Mapping[str, Dimension],
    measures: Mapping[str, Measure | DerivedMeasure | WindowMeasure | ShiftMeasure] | None = None,
    filters: Mapping[str, FilterDefinition] | None = None,
    relationships: Mapping[str, Relationship] | None = None,
    tenant_key: str | None = None,
    time_key: str | None = None,
    time_grains: tuple[str, ...] | None = None,
    limits: DatasetLimits | None = None,
    label: str | None = None,
    description: str | None = None,
    row_resolution: RowResolution | None = None,
    segments: Mapping[str, Segment] | None = None,
) -> Dataset:
    """Define a dataset, matching TypeScript's dataset authoring entrypoint.

    Keyword arguments use Python spelling. Declared filters add to the
    dimensions marked filterable rather than replacing them (RFC 0024); set
    ``filterable=False`` on a dimension to keep it out of filters.
    ``row_resolution`` reads a ReplacingMergeTree or CollapsingMergeTree source
    with ``FINAL``: ``row_resolution=resolved_rows.replacing(deleted_column="is_deleted")``.
    """
    options: dict[str, object] = {
        "name": name,
        "source": source,
        "dimensions": dimensions,
        "measures": {} if measures is None else measures,
        "relationships": {} if relationships is None else relationships,
        "tenant_key": tenant_key,
        "time_key": time_key,
        "time_grains": time_grains,
        "limits": limits,
        "label": label,
        "description": description,
        "row_resolution": row_resolution,
        "segments": {} if segments is None else segments,
    }
    if filters is not None:
        options["filters"] = filters
    return Dataset.model_validate(options)
