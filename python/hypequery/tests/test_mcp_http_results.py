"""Period text the HTTP bridge accepts, from servers on either side of datasets 1.0."""

import json
from pathlib import Path

import pytest

from hypequery.mcp.errors import McpToolError
from hypequery.mcp.utils.results import client_http_result
from hypequery.protocol import validate_protocol_client_query

FIXTURE = (
    Path(__file__).resolve().parents[3]
    / "specs/security-protocol/fixtures/client-contract-v1/success.json"
)
CONTRACT = json.loads(FIXTURE.read_text())[0]["value"]
PLAN = validate_protocol_client_query(CONTRACT, "orders", {"measures": ["revenue"], "by": "hour"})


def result(period: object) -> str:
    return json.dumps({"data": [{"revenue": "12", "period": period}]})


@pytest.mark.parametrize(
    "period", [None, "2026-10-25", "2026-10-25 02:00:00", "2026-10-25T02:00:00+02:00"]
)
def test_period_text_from_older_and_newer_servers_is_accepted(period: object) -> None:
    assert client_http_result(result(period), PLAN) == json.loads(result(period))


@pytest.mark.parametrize("period", ["tomorrow", "2026-10-25T02:00:00", 1])
def test_other_period_values_are_refused(period: object) -> None:
    with pytest.raises(McpToolError):
        client_http_result(result(period), PLAN)
