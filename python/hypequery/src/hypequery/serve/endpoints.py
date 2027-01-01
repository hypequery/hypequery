"""Dataset and measure-backed metric endpoints over the shared client.

The query pipeline lives in the core (`core/endpoints.py`); this module installs
it on an `Api`.
"""

from __future__ import annotations

import warnings
from collections.abc import Iterable, Sequence

from ..datasets import ClientQueryProfile, Dataset
from ..datasets.client import AsyncDatasetClient, DatasetClient
from .core.api import Api
from .core.endpoints import DatasetEndpointCore, DiagnosticAccess, add_dataset_route
from .core.rate_limit import RateLimit
from .events import QueryEvents
from .policy import DEFAULT_ENDPOINT_POLICY, EndpointPolicy

__all__ = [
    "DatasetEndpoint",
    "DiagnosticAccess",
    "add_dataset_endpoint",
    "add_metric_endpoint",
    "create_dataset_endpoint",
    "create_metric_endpoint",
]


class DatasetEndpoint(DatasetEndpointCore):
    """A dataset or metric endpoint, installed on an `Api`."""

    def install(self, api: Api, path: str, *, limits: Sequence[RateLimit] = ()) -> None:
        """Serve this endpoint at `POST path`, under the API's base path.

        *limits* apply to this route after the API's own.
        """

        if not isinstance(api, Api):
            raise TypeError("an endpoint is installed on an Api from create_api")
        add_dataset_route(api, path, self, limits=limits)


def _warn_metric_deprecated(name: str, replacement: str) -> None:
    warnings.warn(
        f"{name} is deprecated and will be removed before 1.0: use {replacement} "
        "and select the measure in the query",
        DeprecationWarning,
        stacklevel=3,
    )


def add_dataset_endpoint(
    api: Api,
    path: str,
    *,
    dataset: Dataset,
    client: DatasetClient | AsyncDatasetClient,
    policy: EndpointPolicy = DEFAULT_ENDPOINT_POLICY,
    diagnostics: DiagnosticAccess | None = None,
    events: QueryEvents | None = None,
    client_profile: ClientQueryProfile | None = None,
    include_related: Iterable[str] = (),
    limits: Sequence[RateLimit] = (),
) -> None:
    """Register a bounded POST query endpoint, authenticated by default."""

    create_dataset_endpoint(
        dataset=dataset,
        client=client,
        policy=policy,
        diagnostics=diagnostics,
        events=events,
        client_profile=client_profile,
        include_related=include_related,
    ).install(api, path, limits=limits)


def add_metric_endpoint(
    api: Api,
    path: str,
    *,
    dataset: Dataset,
    measure: str,
    name: str | None = None,
    client: DatasetClient | AsyncDatasetClient,
    policy: EndpointPolicy = DEFAULT_ENDPOINT_POLICY,
    diagnostics: DiagnosticAccess | None = None,
    events: QueryEvents | None = None,
    client_profile: ClientQueryProfile | None = None,
    include_related: Iterable[str] = (),
    limits: Sequence[RateLimit] = (),
) -> None:
    """Register a metric fixed to one dataset measure.

    Deprecated: use `add_dataset_endpoint` and select the measure in the query.
    """

    _warn_metric_deprecated("add_metric_endpoint", "add_dataset_endpoint")
    DatasetEndpoint(
        dataset=dataset,
        client=client,
        policy=policy,
        measure=measure,
        name=name,
        diagnostics=diagnostics,
        events=events,
        client_profile=client_profile,
        include_related=include_related,
    ).install(api, path, limits=limits)


def create_dataset_endpoint(
    *,
    dataset: Dataset,
    client: DatasetClient | AsyncDatasetClient,
    policy: EndpointPolicy = DEFAULT_ENDPOINT_POLICY,
    diagnostics: DiagnosticAccess | None = None,
    events: QueryEvents | None = None,
    client_profile: ClientQueryProfile | None = None,
    include_related: Iterable[str] = (),
) -> DatasetEndpoint:
    """Create a dataset endpoint without registering a route.

    Call ``endpoint.install(api, path)`` to register it, or use
    ``add_dataset_endpoint`` to create and register in one step. Fields of
    related datasets are exposed only for the relationships named in
    *include_related*, since *policy* does not cover those datasets.
    """
    return DatasetEndpoint(
        dataset=dataset,
        client=client,
        policy=policy,
        diagnostics=diagnostics,
        events=events,
        client_profile=client_profile,
        include_related=include_related,
    )


def create_metric_endpoint(
    *,
    dataset: Dataset,
    measure: str,
    name: str | None = None,
    client: DatasetClient | AsyncDatasetClient,
    policy: EndpointPolicy = DEFAULT_ENDPOINT_POLICY,
    diagnostics: DiagnosticAccess | None = None,
    events: QueryEvents | None = None,
    client_profile: ClientQueryProfile | None = None,
    include_related: Iterable[str] = (),
) -> DatasetEndpoint:
    """Create a one-measure metric endpoint without registering a route.

    Call ``endpoint.install(api, path)`` to register it, or use
    ``add_metric_endpoint`` to create and register in one step.

    Deprecated: use `create_dataset_endpoint` and select the measure in the query.
    """
    _warn_metric_deprecated("create_metric_endpoint", "create_dataset_endpoint")
    return DatasetEndpoint(
        dataset=dataset,
        client=client,
        policy=policy,
        measure=measure,
        name=name,
        diagnostics=diagnostics,
        events=events,
        client_profile=client_profile,
        include_related=include_related,
    )
