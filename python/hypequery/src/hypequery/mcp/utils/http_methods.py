"""Which JSON-RPC requests an executor answers, as TypeScript's `utils/http-server/methods.ts`."""

from __future__ import annotations

import json

#: Answered from a principal's executor; everything else is protocol-only.
EXECUTOR_METHODS: frozenset[str] = frozenset(
    ("tools/list", "tools/call", "prompts/list", "prompts/get")
)


def _message_needs_executor(message: object) -> bool:
    return (
        isinstance(message, dict)
        and "id" in message
        and isinstance(message.get("method"), str)
        and message["method"] in EXECUTOR_METHODS
    )


def needs_executor(body: bytes) -> bool:
    """Whether *body* asks for anything an executor answers.

    ``initialize``, ``server/discover``, ``ping`` and notifications are answered by
    the protocol layer alone, so they never reach the backend. A body that is not
    JSON needs nothing: the SDK refuses it.
    """

    try:
        parsed = json.loads(body)
    except ValueError:
        return False
    messages = parsed if isinstance(parsed, list) else [parsed]
    return any(_message_needs_executor(message) for message in messages)
