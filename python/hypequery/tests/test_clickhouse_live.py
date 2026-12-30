"""Live parameter matrix; CI supplies a ClickHouse service."""

from __future__ import annotations

import asyncio
import logging
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, cast

import pytest

from asgi_client import AsgiClient
from hypequery.datasets import (
    Dataset,
    DatasetQuery,
    DatasetQueryResult,
    MemoryCacheStore,
    ResultCache,
    create_async_dataset_client,
    create_dataset_client,
    dimension,
    measure,
)
from hypequery.datasets.aggregations import (
    count,
)
from hypequery.datasets.planner import CompiledQuery, CompiledQueryError, Deadline, TypedParameter
from hypequery.datasets.query_helpers import (
    eq,
)
from hypequery.execution import (
    ClickHouseConnection,
    ReadonlyPolicy,
    create_async_clickhouse_executor,
    create_async_from_sync_clickhouse_executor,
    create_clickhouse_executor,
)
from hypequery.serve import (
    HttpSecurity,
    Principal,
    ProductionProfile,
    add_dataset_endpoint,
    create_api,
    to_asgi_app,
)


def _connection() -> ClickHouseConnection:
    return ClickHouseConnection(
        host=os.environ["HYPEQUERY_TEST_CLICKHOUSE_HOST"],
        port=int(os.environ.get("HYPEQUERY_TEST_CLICKHOUSE_PORT", "8123")),
        database="test_db",
        username="default",
        password=os.environ["HYPEQUERY_TEST_CLICKHOUSE_PASSWORD"],
    )


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
def test_live_production_http_dataset() -> None:
    """The bounded HTTP path reaches the actual driver/database in both CI versions."""
    dataset = Dataset(
        name="one",
        source="system.one",
        dimensions={"dummy": dimension("number")},
        measures={"rows": measure(count("dummy"))},
    )
    executor = create_clickhouse_executor(_connection())
    api = create_api(
        auth=lambda credential: Principal(subject="reader"),
        security=HttpSecurity(allowed_hosts=("testserver",)),
        production=ProductionProfile(max_result_rows=3, max_result_bytes=1024),
    )
    add_dataset_endpoint(
        api, "/query", dataset=dataset, client=create_dataset_client(executor=executor)
    )
    try:
        with AsgiClient(to_asgi_app(api)) as http:
            response = http.post(
                "/query",
                headers={"Authorization": "Bearer test"},
                json={"measures": ["rows"], "limit": 100, "includeMeta": True},
            )
            assert response.status_code == 200, response.text
            assert response.json()["data"] == [{"rows": "1"}]
            assert response.json()["meta"]["pagination"] == {
                "limit": 2,
                "offset": 0,
                "hasMore": False,
            }
    finally:
        executor.close()


def _query(value: object, kind: str) -> CompiledQuery:
    return CompiledQuery(
        sql="SELECT {p0:" + kind + "} AS value",
        parameters={"p0": TypedParameter("p0", kind, value)},
    )


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
@pytest.mark.parametrize(
    ("value", "kind", "expected"),
    [
        ("quote ' and \\ and \x00", "String", "quote ' and \\ and \x00"),
        (2**63 - 1, "Int64", 2**63 - 1),
        (2**64 - 1, "UInt64", 2**64 - 1),
        (Decimal("123456789.012345678"), "Decimal(27,9)", "123456789.012345678"),
        (
            datetime(2026, 10, 25, 1, 30, tzinfo=UTC),
            "DateTime64(3)",
            "2026-10-25T01:30:00+00:00",
        ),
        # RFC 3339 text, the JSON form of a timestamp filter, inside the hour a
        # European daylight-saving change repeats.
        ("2026-10-25T01:30:00Z", "DateTime64(3)", "2026-10-25T01:30:00+00:00"),
        ("2026-10-25T02:30:00+01:00", "DateTime64(3)", "2026-10-25T01:30:00+00:00"),
    ],
)
def test_live_sync_parameters(value: object, kind: str, expected: object) -> None:
    executor = create_clickhouse_executor(_connection())
    result = executor.execute(_query(value, kind))
    assert result.rows == ((expected,),)


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
def test_live_timestamp_array_parameters() -> None:
    # Each element of a timestamp array is bound as Unix seconds, so offsets
    # and the repeated daylight-saving hour survive serialization intact.
    executor = create_clickhouse_executor(_connection())
    query = CompiledQuery(
        sql=(
            "SELECT arrayStringConcat(arrayMap(x -> toString(x, 'UTC'),"
            " {p0:Array(DateTime64(3))}), ',') AS value"
        ),
        parameters={
            "p0": TypedParameter(
                "p0",
                "Array(DateTime64(3))",
                [
                    "2026-10-25T01:30:00Z",
                    "2026-10-25T02:30:00.250+01:00",
                    datetime(2026, 10, 25, 1, 30, tzinfo=UTC),
                ],
            )
        },
    )
    assert executor.execute(query).rows == (
        ("2026-10-25 01:30:00.000,2026-10-25 01:30:00.250,2026-10-25 01:30:00.000",),
    )


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
def test_live_async_parameters() -> None:
    async def run() -> object:
        executor = await create_async_clickhouse_executor(_connection())
        try:
            return (await executor.execute(_query("async ' \x00", "String"))).rows
        finally:
            await executor.aclose()

    assert asyncio.run(run()) == (("async ' \x00",),)


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
@pytest.mark.parametrize("cancel_by", ["signal", "deadline"])
def test_live_async_cancellation_stops_server_query(cancel_by: str) -> None:
    async def run() -> None:
        connection = _connection()
        executor = await create_async_clickhouse_executor(connection)
        observer = await create_async_clickhouse_executor(connection)
        signal = threading.Event()
        compiled = CompiledQuery(
            "SELECT sleep(3) AS value",
            {},
            deadline=Deadline.after(0.5 if cancel_by == "deadline" else 10),
            cancellation=signal,
        )
        try:
            task = asyncio.create_task(executor.execute(compiled))
            active = CompiledQuery(
                "SELECT count() AS value FROM system.processes WHERE query_id = {p0:String}",
                {"p0": TypedParameter("p0", "String", compiled.query_id)},
            )
            for _ in range(100):
                if (await observer.execute(active)).rows == ((1,),):
                    break
                await asyncio.sleep(0.02)
            else:
                pytest.fail("query did not appear in system.processes")
            if cancel_by == "signal":
                signal.set()
            with pytest.raises(CompiledQueryError) as exc:
                await task
            assert exc.value.category == (
                "aborted" if cancel_by == "signal" else "deadline-exceeded"
            )
            assert (await observer.execute(active)).rows == ((0,),)
        finally:
            await executor.aclose()
            await observer.aclose()

    asyncio.run(run())


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
def test_live_dataset_clients_return_the_same_rows() -> None:
    one = Dataset(
        name="one",
        source="system.one",
        dimensions={"dummy": dimension("number")},
        measures={"rows": measure(count("dummy"))},
    )
    query = DatasetQuery(dimensions=("dummy",), measures=("rows",), filters=(eq("dummy", 0),))
    expected = ({"dummy": 0, "rows": 1},)

    executor = create_clickhouse_executor(_connection())
    try:
        assert create_dataset_client(executor=executor).execute(one, query).data == expected
        cache = ResultCache(
            store=MemoryCacheStore(),
            project="live",
            environment="ci",
            ttl_seconds=60,
        )
        cached = create_dataset_client(executor=executor, cache=cache)
        first, second = cached.execute(one, query), cached.execute(one, query)
        assert (first.meta.cache, second.meta.cache) == ("miss", "hit")
        assert first.data == second.data == expected
    finally:
        executor.close()

    async def run() -> object:
        async_executor = await create_async_clickhouse_executor(_connection())
        try:
            client = create_async_dataset_client(executor=async_executor)
            return (await client.execute(one, query)).data
        finally:
            await async_executor.aclose()

    assert asyncio.run(run()) == expected


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
@pytest.mark.parametrize(
    ("level", "matching_limits", "policy", "succeeds"),
    [
        (1, False, "query", False),
        (1, False, "profile", False),
        (1, True, "query", True),
        (1, True, "profile", True),
        (2, False, "query", True),
        (2, False, "profile", True),
    ],
)
def test_live_readonly_users_respect_explicit_policy(
    level: int, matching_limits: bool, policy: ReadonlyPolicy, succeeds: bool
) -> None:
    # A strict readonly = 1 profile must carry the planner's exact limits, so
    # missing limits still fail. A readonly = 2 user works in either mode: the
    # executor leaves out only the readonly setting it may not change.
    from clickhouse_connect import get_client

    connection = _connection()
    username = f"hypequery_readonly_{level}_{int(matching_limits)}"
    password = f"{connection.password}_readonly_{level}_{int(matching_limits)}"
    admin = get_client(
        host=connection.host,
        port=connection.port,
        username=connection.username,
        password=connection.password,
    )
    try:
        admin.command(f"DROP USER IF EXISTS {username}")
        profile = f"readonly = {level}"
        if matching_limits:
            profile += (
                ", max_execution_time = 30, max_result_rows = 100000, "
                "max_result_bytes = 67108864, max_threads = 4"
            )
        admin.command(f"CREATE USER {username} IDENTIFIED BY '{password}' SETTINGS {profile}")
        admin.command(f"GRANT SELECT ON {connection.database}.* TO {username}")
        reader_connection = replace(
            connection, username=username, password=password, readonly_policy=policy
        )
        reader = create_clickhouse_executor(reader_connection)
        try:
            if succeeds:
                assert reader.execute(_query(7, "Int64")).rows == ((7,),)
            else:
                with pytest.raises(CompiledQueryError):
                    reader.execute(_query(7, "Int64"))
        finally:
            reader.close()

        async def run_async() -> tuple[tuple[object, ...], ...]:
            async_reader = await create_async_clickhouse_executor(reader_connection)
            try:
                return (await async_reader.execute(_query(8, "Int64"))).rows
            finally:
                await async_reader.aclose()

        if succeeds:
            assert asyncio.run(run_async()) == ((8,),)
        else:
            with pytest.raises(CompiledQueryError):
                asyncio.run(run_async())
    finally:
        admin.command(f"DROP USER IF EXISTS {username}")
        admin.close()


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
def test_live_profile_policy_rejects_unrestricted_user() -> None:
    connection = replace(_connection(), readonly_policy="profile")
    reader = create_clickhouse_executor(connection)
    try:
        with pytest.raises(CompiledQueryError) as exc:
            reader.execute(_query(1, "Int64"))
        assert exc.value.category == "unavailable"
        assert exc.value.code == "HQ_EXECUTOR_READONLY_MISCONFIGURED"
    finally:
        reader.close()

    async def run_async() -> None:
        async_reader = await create_async_clickhouse_executor(connection)
        try:
            with pytest.raises(CompiledQueryError) as exc:
                await async_reader.execute(_query(1, "Int64"))
            assert exc.value.category == "unavailable"
        finally:
            await async_reader.aclose()

    asyncio.run(run_async())


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
@pytest.mark.parametrize("cancel_by", ["signal", "deadline"])
def test_live_sync_cancellation_stops_server_query(cancel_by: str) -> None:
    import time
    from concurrent.futures import ThreadPoolExecutor

    executor = create_clickhouse_executor(_connection())
    observer = create_clickhouse_executor(_connection())
    signal = threading.Event()
    compiled = CompiledQuery(
        "SELECT sleep(3) AS value",
        {},
        deadline=Deadline.after(0.5 if cancel_by == "deadline" else 10),
        cancellation=signal,
    )
    active = CompiledQuery(
        "SELECT count() AS value FROM system.processes WHERE query_id = {p0:String}",
        {"p0": TypedParameter("p0", "String", compiled.query_id)},
    )
    try:
        with ThreadPoolExecutor(max_workers=1) as workers:
            task = workers.submit(executor.execute, compiled)
            for _ in range(100):
                if observer.execute(active).rows == ((1,),):
                    break
                time.sleep(0.02)
            else:
                pytest.fail("query did not appear in system.processes")
            if cancel_by == "signal":
                signal.set()
            with pytest.raises(CompiledQueryError) as exc:
                task.result(timeout=5)
            assert exc.value.category == (
                "aborted" if cancel_by == "signal" else "deadline-exceeded"
            )
            assert observer.execute(active).rows == ((0,),)
    finally:
        executor.close()
        observer.close()


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
def test_live_shared_sync_executor_accepts_overlapping_queries() -> None:
    executor = create_clickhouse_executor(_connection())
    barrier = threading.Barrier(4)

    def execute(_: int) -> tuple[tuple[str | int | float | bool | None, ...], ...]:
        barrier.wait(timeout=10)
        return executor.execute(CompiledQuery("SELECT sleep(0.2) AS value", {})).rows

    try:
        with ThreadPoolExecutor(max_workers=4) as pool:
            assert list(pool.map(execute, range(4))) == [((0,),)] * 4
    finally:
        executor.close()


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
def test_live_repeated_fall_back_hours_order_by_instant() -> None:
    import secrets

    import clickhouse_connect

    from hypequery.datasets.query_helpers import asc, desc

    # New York repeats 01:00 on 2025-11-02: 05:xx UTC is EDT, 06:xx UTC is EST.
    # Both buckets read 01:00 local; the offset tells them apart, the instant orders them.
    database = f"hq_dst_{secrets.token_hex(6)}"
    connection = replace(_connection(), database=database)
    admin = clickhouse_connect.get_client(
        host=connection.host,
        port=connection.port,
        username=connection.username,
        password=connection.password,
    )
    events = Dataset(
        name="events",
        source="events",
        time_key="at",
        dimensions={"at": dimension.timestamp()},
        measures={"events": measure.count("at")},
    )
    admin.command(f"CREATE DATABASE {database}")
    try:
        admin.command(f"CREATE TABLE {database}.events (at DateTime64(3, 'UTC')) ENGINE=Memory")
        admin.command(
            f"INSERT INTO {database}.events VALUES "  # noqa: S608 - generated name
            "('2025-11-02 04:30:00'), "
            "('2025-11-02 05:30:00'), "
            "('2025-11-02 06:10:00'), ('2025-11-02 06:20:00'), ('2025-11-02 06:30:00'), "
            "('2025-11-02 07:30:00'), ('2025-11-02 07:40:00')"
        )
        executor = create_clickhouse_executor(connection)
        client = create_dataset_client(executor=executor)
        try:
            rows = {}
            for name, order in (
                ("default", ()),
                ("asc", (asc("period"),)),
                ("desc", (desc("period"),)),
            ):
                query = DatasetQuery(
                    by="hour", timezone="America/New_York", measures=("events",), order_by=order
                )
                rows[name] = [
                    (row["period"], row["events"]) for row in client.execute(events, query).data
                ]
        finally:
            executor.close()
    finally:
        admin.command(f"DROP DATABASE IF EXISTS {database}")
        admin.close()

    chronological = [
        ("2025-11-02T00:00:00-04:00", 1),
        ("2025-11-02T01:00:00-04:00", 1),
        ("2025-11-02T01:00:00-05:00", 3),
        ("2025-11-02T02:00:00-05:00", 2),
    ]
    assert rows["default"] == rows["asc"] == chronological
    assert rows["desc"] == chronological[::-1]


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
def test_live_url_connection_thread_backed_async_and_typed_frames() -> None:
    pd = pytest.importorskip("pandas")
    typed = Dataset(
        name="typed",
        source="system.one",
        dimensions={
            "day": dimension("timestamp", sql="toDateTime('2026-01-02 03:04:05', 'UTC')"),
            "flag": dimension("boolean", sql="dummy = 0"),
        },
        measures={
            "amount": measure.sum("dummy", sql="toDecimal64(1.25, 2)"),
            "rows": measure(count("dummy")),
        },
    )
    query = DatasetQuery(dimensions=("day", "flag"), measures=("amount", "rows"))
    plain = _connection()
    url = f"clickhouse://default:{plain.password}@{plain.host}:{plain.port}/{plain.database}"
    connection = ClickHouseConnection.from_url(url)

    async def run() -> DatasetQueryResult:
        executor = create_async_from_sync_clickhouse_executor(connection)
        try:
            return await create_async_dataset_client(executor=executor).execute(typed, query)
        finally:
            await executor.aclose()

    result = asyncio.run(run())
    assert result.data == (
        {"day": "2026-01-02T03:04:05+00:00", "flag": True, "amount": "1.25", "rows": 1},
    )
    frame = result.to_pandas()
    assert frame["day"].iloc[0] == pd.Timestamp("2026-01-02T03:04:05Z")
    assert str(frame["amount"].dtype) == "float64"
    assert frame["amount"].iloc[0] == 1.25
    assert str(frame["rows"].dtype) == "Int64"
    assert result.to_pandas(decimals="decimal")["amount"].iloc[0] == Decimal("1.25")

    async def run_empty() -> DatasetQueryResult:
        executor = create_async_from_sync_clickhouse_executor(connection)
        try:
            empty = query.model_copy(update={"filters": (eq("flag", False),)})
            return await create_async_dataset_client(executor=executor).execute(typed, empty)
        finally:
            await executor.aclose()

    # The driver reports no columns for an empty result; the planned ones stand in.
    empty_frame = asyncio.run(run_empty()).to_pandas()
    assert list(empty_frame.columns) == ["day", "flag", "amount", "rows"]
    assert str(empty_frame["day"].dtype) == "datetime64[us, UTC]"


def _admin() -> object:
    from clickhouse_connect import get_client

    connection = _connection()
    return get_client(
        host=connection.host,
        port=connection.port,
        username=connection.username,
        password=connection.password,
    )


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
def test_live_wrong_server_password_is_a_server_fault() -> None:
    """A wrong configured password is the server's fault, never the caller's 401."""

    wrong = replace(_connection(), password="hypequery-wrong-password")  # noqa: S106

    def check(error: CompiledQueryError) -> None:
        assert error.category == "unavailable"
        assert error.code == "HQ_EXECUTOR_CREDENTIALS_REJECTED"
        assert error.message == "The query executor is unavailable."
        assert error.diagnostic is not None
        assert "hypequery-wrong-password" not in error.diagnostic

    with pytest.raises(CompiledQueryError) as caught:
        create_clickhouse_executor(wrong)
    check(caught.value)
    with pytest.raises(CompiledQueryError) as caught:
        create_async_from_sync_clickhouse_executor(wrong)
    check(caught.value)
    with pytest.raises(CompiledQueryError) as caught:
        asyncio.run(create_async_clickhouse_executor(wrong))
    check(caught.value)


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
def test_live_rotated_server_password_is_a_503_not_a_401(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """The password changes under a running server: callers see 503, the log the reason."""

    connection = _connection()
    username = "hypequery_rotated_password"
    password = f"{connection.password}_rotated"
    admin = cast(Any, _admin())
    dataset = Dataset(
        name="one",
        source="system.one",
        dimensions={"dummy": dimension("number")},
        measures={"rows": measure(count("dummy"))},
    )
    try:
        admin.command(f"DROP USER IF EXISTS {username}")
        admin.command(f"CREATE USER {username} IDENTIFIED BY '{password}'")
        executor = create_clickhouse_executor(
            replace(connection, username=username, password=password)
        )
        try:
            admin.command(f"ALTER USER {username} IDENTIFIED BY '{password}_changed'")
            api = create_api(
                auth=lambda credential: Principal(subject="reader"),
                security=HttpSecurity(allowed_hosts=("testserver",)),
            )
            add_dataset_endpoint(
                api, "/query", dataset=dataset, client=create_dataset_client(executor=executor)
            )
            with (
                caplog.at_level(logging.ERROR, logger="hypequery.serve"),
                AsgiClient(to_asgi_app(api)) as http,
            ):
                response = http.post(
                    "/query",
                    headers={"Authorization": "Bearer test"},
                    json={"measures": ["rows"], "limit": 1},
                )
        finally:
            executor.close()
    finally:
        admin.command(f"DROP USER IF EXISTS {username}")
        admin.close()

    assert response.status_code == 503, response.text
    assert response.json() == {
        "error": {
            "type": "DATABASE_UNREACHABLE",
            "message": "The query executor is unavailable.",
        }
    }
    assert "ClickHouse" not in response.text
    logged = [r.getMessage() for r in caplog.records if r.name == "hypequery.serve"]
    assert any(
        f"request_id={response.headers['x-request-id']}" in line
        and "HQ_EXECUTOR_CREDENTIALS_REJECTED" in line
        for line in logged
    ), logged
    assert all(password not in line for line in logged)


@pytest.mark.skipif(
    "HYPEQUERY_TEST_CLICKHOUSE_HOST" not in os.environ,
    reason="live ClickHouse service is not configured",
)
def test_live_missing_grant_is_a_server_fault() -> None:
    """ACCESS_DENIED from ClickHouse is the server user's grants, not the caller's access."""

    connection = _connection()
    database = "hypequery_no_grant"
    username = "hypequery_no_grant_reader"
    password = f"{connection.password}_no_grant"
    admin = cast(Any, _admin())
    try:
        admin.command(f"DROP USER IF EXISTS {username}")
        admin.command(f"DROP DATABASE IF EXISTS {database}")
        admin.command(f"CREATE DATABASE {database}")
        admin.command(f"CREATE TABLE {database}.secret (id UInt8) ENGINE=Memory")
        admin.command(f"CREATE USER {username} IDENTIFIED BY '{password}'")
        reader = create_clickhouse_executor(
            replace(connection, username=username, password=password)
        )
        try:
            with pytest.raises(CompiledQueryError) as caught:
                reader.execute(
                    CompiledQuery(
                        sql="SELECT count() FROM hypequery_no_grant.secret", parameters={}
                    )
                )
        finally:
            reader.close()
    finally:
        admin.command(f"DROP USER IF EXISTS {username}")
        admin.command(f"DROP DATABASE IF EXISTS {database}")
        admin.close()

    assert caught.value.category == "unavailable"
    assert caught.value.code == "HQ_EXECUTOR_ACCESS_DENIED"
    assert caught.value.message == "The query executor is unavailable."
