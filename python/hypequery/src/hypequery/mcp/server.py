"""The MCP protocol adapter: an executor behind the official `mcp` SDK's server.

The only module that imports the SDK. Tools and prompts come from the
executor as plain JSON data and are validated into the SDK's types here, so
the executor stays transport-neutral and testable without a session.

Two transports: `serve_stdio`, and `create_mcp_asgi_app`, a self-hosted
Streamable HTTP app that keeps no sessions: it serves MCP 2026-07-28, where
each request stands alone, and 2025-era clients statelessly. Every request is
authenticated on its own and gets an executor built for its principal.
"""

from __future__ import annotations

import contextlib
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable, Iterator, Mapping
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any

import mcp_types as types
from mcp.server.auth.middleware.bearer_auth import AuthenticatedUser
from mcp.server.auth.provider import AccessToken
from mcp.server.caching import CacheHint
from mcp.server.lowlevel import Server
from mcp.server.stdio import stdio_server
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
from mcp.shared.exceptions import MCPError
from starlette.types import Message, Receive, Scope, Send

from .. import __version__
from .errors import McpToolError, classify_mcp_tool_error
from .executor import ClientContractExecutor
from .http_auth import McpAuthenticator, McpAuthError, McpPrincipal
from .utils.http_guards import (
    ALLOWED_REQUEST_HEADERS,
    ALLOWED_REQUEST_METHODS,
    EXPOSED_RESPONSE_HEADERS,
    PREFLIGHT_MAX_AGE_SECONDS,
    host_allowed,
    normalize_allowed_hosts,
    normalize_allowed_origins,
    origin_allowed,
)
from .utils.http_methods import needs_executor
from .utils.oauth import BearerError, ProtectedResource, bearer_challenge

SERVER_NAME = "hypequery-mcp-server"

#: Where the HTTP app leaves this request's executor and forwarded credential
#: headers for the tool handlers. Both belong to one HTTP request.
_EXECUTOR_SCOPE_KEY = "hypequery.mcp.executor"
_CREDENTIALS_SCOPE_KEY = "hypequery.mcp.credentials"

#: The forwarded credential headers of the request being served, and nothing else.
CredentialSource = Callable[[], Mapping[str, str]]
#: Builds the executor for one request; *credentials* returns the headers of the
#: request that is being served right now, never another request's.
ExecutorFactory = Callable[[McpPrincipal, CredentialSource], Awaitable[ClientContractExecutor]]


@dataclass(frozen=True, slots=True)
class _Resolved:
    """An executor and how to run it as the request being served."""

    executor: ClientContractExecutor
    #: A context manager that makes this request's credentials the ones the
    #: executor's backend sends; a no-op for stdio, which has no per-call caller.
    bind: Callable[[], contextlib.AbstractContextManager[None]]


_Resolver = Callable[[Any], Awaitable[_Resolved]]


def _protocol_error(error: Exception) -> MCPError:
    """A JSON-RPC error carrying only the classified, public details of *error*.

    Anything but an `McpToolError` becomes the generic failure, so a backend's
    or driver's message never reaches the agent.
    """

    details = classify_mcp_tool_error(error)
    return MCPError(types.INTERNAL_ERROR, details["message"], data={"error": dict(details)})


def _server(
    resolve: _Resolver,
    *,
    name: str,
    version: str,
    cache_hints: Mapping[Any, CacheHint] | None = None,
) -> Server[Any]:
    async def list_tools(
        context: Any, _params: types.PaginatedRequestParams | None
    ) -> types.ListToolsResult:
        try:
            resolved = await resolve(context)
            with resolved.bind():
                return types.ListToolsResult.model_validate(await resolved.executor.list_tools())
        except Exception as error:
            raise _protocol_error(error) from None

    async def call_tool(context: Any, params: types.CallToolRequestParams) -> types.CallToolResult:
        try:
            resolved = await resolve(context)
        except Exception as error:
            raise _protocol_error(error) from None
        with resolved.bind():
            return types.CallToolResult.model_validate(
                await resolved.executor.call_tool(params.name, params.arguments)
            )

    async def list_prompts(
        context: Any, _params: types.PaginatedRequestParams | None
    ) -> types.ListPromptsResult:
        try:
            resolved = await resolve(context)
            with resolved.bind():
                return types.ListPromptsResult.model_validate(
                    await resolved.executor.list_prompts()
                )
        except Exception as error:
            raise _protocol_error(error) from None

    async def get_prompt(
        context: Any, params: types.GetPromptRequestParams
    ) -> types.GetPromptResult:
        try:
            resolved = await resolve(context)
            with resolved.bind():
                return types.GetPromptResult.model_validate(
                    await resolved.executor.get_prompt(params.name, params.arguments)
                )
        except Exception as error:
            raise _protocol_error(error) from None

    return Server(
        name,
        version=version,
        on_list_tools=list_tools,
        on_call_tool=call_tool,
        on_list_prompts=list_prompts,
        on_get_prompt=get_prompt,
        cache_hints=cache_hints,
    )


def create_mcp_server(
    executor: ClientContractExecutor, *, name: str = SERVER_NAME, version: str = __version__
) -> Server[Any]:
    """An MCP server exposing *executor*'s tools and its `dataset_guide` prompt."""

    resolved = _Resolved(executor, contextlib.nullcontext)

    async def resolve(_context: Any) -> _Resolved:
        return resolved

    return _server(resolve, name=name, version=version)


async def serve_stdio(server: Server[Any]) -> None:
    """Serve *server* over this process's stdin and stdout until the client disconnects.

    stdout carries only protocol messages while serving; log to stderr.
    """

    async with stdio_server() as (read_stream, write_stream):
        await server.run(read_stream, write_stream, server.create_initialization_options())


# --- Streamable HTTP --------------------------------------------------------


def _request_headers(scope: Scope) -> tuple[dict[str, str], set[str]]:
    """Lower-cased headers (first value wins) and the names sent more than once."""

    headers: dict[str, str] = {}
    duplicated: set[str] = set()
    for raw_name, raw_value in scope.get("headers", ()):
        name = raw_name.decode("latin-1").lower()
        if name in headers:
            duplicated.add(name)
        headers.setdefault(name, raw_value.decode("latin-1"))
    return headers, duplicated


DEFAULT_MAX_CONCURRENT_REQUESTS = 100
DEFAULT_MAX_REQUEST_BODY_SIZE = 1024 * 1024


async def _respond(
    send: Send,
    status: int,
    body: bytes,
    *,
    content_type: str = "text/plain; charset=utf-8",
    headers: Iterable[tuple[str, str]] = (),
    cache: str = "no-store",
) -> None:
    raw = [
        (b"content-type", content_type.encode()),
        (b"content-length", str(len(body)).encode()),
        (b"cache-control", cache.encode()),
        *((name.encode("latin-1"), value.encode("latin-1")) for name, value in headers),
    ]
    await send({"type": "http.response.start", "status": status, "headers": raw})
    await send({"type": "http.response.body", "body": body})


_REASONS = {
    400: b"Bad Request",
    401: b"Unauthorized",
    403: b"Forbidden",
    404: b"Not Found",
    405: b"Method Not Allowed",
    413: b"Payload Too Large",
    421: b"Misdirected Request",
    500: b"Internal Server Error",
    503: b"Service Unavailable",
}


def _cors_headers(origin: str) -> list[tuple[bytes, bytes]]:
    """What a browser needs on any response to an allowed *origin*."""

    return [
        (b"access-control-allow-origin", origin.encode("latin-1")),
        (b"access-control-expose-headers", ", ".join(EXPOSED_RESPONSE_HEADERS).encode()),
        (b"vary", b"Origin"),
    ]


def _with_cors(send: Send, origin: str) -> Send:
    """*send*, adding CORS headers to the response head so the page may read it."""

    async def wrapped(message: Message) -> None:
        if message["type"] == "http.response.start":
            message = {**message, "headers": [*message.get("headers", ()), *_cors_headers(origin)]}
        await send(message)

    return wrapped


class _BodyTooLargeError(Exception):
    """A request body passed the configured ceiling."""


class _ClientGoneError(Exception):
    """The caller disconnected before sending its whole body."""


async def _read_body(receive: Receive, limit: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while True:
        message = await receive()
        if message["type"] == "http.disconnect":
            raise _ClientGoneError
        chunk = message.get("body", b"")
        total += len(chunk)
        if total > limit:
            raise _BodyTooLargeError
        chunks.append(chunk)
        if not message.get("more_body", False):
            return b"".join(chunks)


def _replay(body: bytes, receive: Receive) -> Receive:
    """*receive* after *body* was already read from it: the body again, then the rest."""

    replayed = False

    async def replay() -> Message:
        nonlocal replayed
        if not replayed:
            replayed = True
            return {"type": "http.request", "body": body, "more_body": False}
        return await receive()

    return replay


class McpAsgiApp:
    """A self-hosted Streamable HTTP MCP server, as an ASGI app, without sessions.

    Every request is checked in order: ``Host`` (DNS rebinding), route,
    ``Origin`` (a browser's preflight is answered here, before any
    credential), then the credential, exactly as TypeScript's
    `createMCPHttpHandler`. MCP 2026-07-28 requests are self-contained; a
    2025-era client's ``initialize`` is answered without an ``Mcp-Session-Id``
    and its later requests stand alone too. Nothing is kept between requests,
    so any number of processes can serve one client.

    A request that lists or calls tools or prompts gets an executor built by
    *executor_factory* for its principal, with that request's credentials
    bound while it is served, so an executor never sends another client's
    token. ``initialize``, ``server/discover`` and notifications never reach
    the backend.

    Serve it with any ASGI server (it handles the lifespan protocol), or mount
    it in another app and enter `run()` from that app's lifespan.
    """

    def __init__(
        self,
        executor_factory: ExecutorFactory,
        authenticate: McpAuthenticator,
        *,
        name: str = SERVER_NAME,
        version: str = __version__,
        path: str = "/mcp",
        allowed_hosts: Iterable[str] | None = None,
        allowed_origins: Iterable[str] | None = None,
        protected_resource: ProtectedResource | None = None,
        max_concurrent_requests: int = DEFAULT_MAX_CONCURRENT_REQUESTS,
        catalog_ttl_ms: int = 0,
        max_request_body_size: int = DEFAULT_MAX_REQUEST_BODY_SIZE,
    ) -> None:
        if not callable(authenticate):
            raise TypeError("authenticate is required; every request must carry a credential")
        if not callable(executor_factory):
            raise TypeError("executor_factory is required")
        if not path.startswith("/") or "?" in path or "#" in path:
            raise ValueError("path must be an absolute path such as /mcp")
        for label, value in (
            ("max_concurrent_requests", max_concurrent_requests),
            ("max_request_body_size", max_request_body_size),
        ):
            if type(value) is not int or value <= 0:
                raise ValueError(f"{label} must be a positive integer")
        if type(catalog_ttl_ms) is not int or catalog_ttl_ms < 0:
            raise ValueError("catalog_ttl_ms must be a non-negative integer")
        if protected_resource is not None and not isinstance(protected_resource, ProtectedResource):
            raise TypeError("protected_resource must be a ProtectedResource")
        self._factory = executor_factory
        self._authenticate = authenticate
        self._path = path
        self._hosts = normalize_allowed_hosts(allowed_hosts)
        self._origins = normalize_allowed_origins(allowed_origins)
        self._resource = protected_resource
        self._max_concurrent = max_concurrent_requests
        self._max_body = max_request_body_size
        # A credential read from another header (an API key) must be sendable by a page too.
        self._allowed_request_headers = tuple(
            dict.fromkeys([*ALLOWED_REQUEST_HEADERS, *authenticate.credential_headers])
        )
        #: MCP requests being served, from authentication to the end of the response.
        self._in_flight = 0
        self._credentials: ContextVar[Mapping[str, str]] = ContextVar("hypequery_mcp_credentials")
        # Each principal has its own catalog, so list results are private to it.
        hint = CacheHint(ttl_ms=catalog_ttl_ms, scope="private")
        self._manager = StreamableHTTPSessionManager(
            _server(
                self._resolve,
                name=name,
                version=version,
                cache_hints={"tools/list": hint, "prompts/list": hint},
            ),
            stateless=True,
            max_request_body_size=max_request_body_size,
        )

    @contextlib.asynccontextmanager
    async def run(self) -> AsyncIterator[None]:
        """Run the SDK's request manager; required before the app serves a request."""

        async with self._manager.run():
            yield

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            await self._lifespan(receive, send)
            return
        if scope["type"] != "http":
            raise RuntimeError("McpAsgiApp serves HTTP only")
        await self._http(scope, receive, send)

    async def _lifespan(self, receive: Receive, send: Send) -> None:
        await receive()
        try:
            async with self.run():
                await send({"type": "lifespan.startup.complete"})
                await receive()
        except Exception as error:  # pragma: no cover - surfaced to the ASGI server
            await send({"type": "lifespan.startup.failed", "message": str(error)})
            return
        await send({"type": "lifespan.shutdown.complete"})

    async def _refuse(
        self, send: Send, status: int, headers: Iterable[tuple[str, str]] = ()
    ) -> None:
        await _respond(send, status, _REASONS.get(status, b"Error"), headers=headers)

    async def _challenge(
        self, send: Send, error: BearerError | None, scopes: Iterable[str] = ()
    ) -> None:
        status = 403 if error == "insufficient_scope" else 401
        challenge = bearer_challenge(error, self._resource, scopes)
        await self._refuse(send, status, [("www-authenticate", challenge)])

    # --- Request pipeline ---------------------------------------------------

    async def _http(self, scope: Scope, receive: Receive, send: Send) -> None:
        headers, duplicated = _request_headers(scope)
        origin = headers.get("origin")
        if origin is not None and origin in self._origins:
            # Every answer to an allowed page, refusals included, is readable by it.
            send = _with_cors(send, origin)
        if not await self._admit(scope, headers, send):
            return
        principal = await self._principal(headers, duplicated, send)
        if principal is None:
            return
        forwarded = self._authenticate.credential_headers
        credentials = {name: headers[name] for name in forwarded if name in headers}
        if self._in_flight >= self._max_concurrent:
            await self._refuse(send, 503, [("retry-after", "1")])
            return
        self._in_flight += 1
        try:
            await self._serve(scope, receive, send, principal, credentials)
        finally:
            self._in_flight -= 1

    async def _admit(self, scope: Scope, headers: Mapping[str, str], send: Send) -> bool:
        """Steps 1-3: Host, route (answering metadata and preflights itself) and Origin."""

        # 1. DNS rebinding: an attacker's page at a private address still sends its own Host.
        if not host_allowed(headers.get("host"), self._hosts):
            await self._refuse(send, 421)
            return False

        # 2. Routing. Metadata is public: clients read it to find the authorization server.
        path: str = scope["path"]
        root = scope.get("root_path", "")
        if root and path.startswith(root):
            path = path[len(root) :] or "/"
        if self._resource is not None and path == self._resource.metadata_path:
            if scope["method"] != "GET":
                await self._refuse(send, 405, [("allow", "GET")])
                return False
            document = json.dumps(dict(self._resource.document), separators=(",", ":")).encode()
            await _respond(
                send, 200, document, content_type="application/json", cache="public, max-age=3600"
            )
            return False
        if path != self._path:
            await self._refuse(send, 404)
            return False

        # 3. Browser pages may call only from listed origins. A preflight carries no
        # credential, so it is answered here or it could never succeed.
        origin = headers.get("origin")
        if not origin_allowed(origin, self._origins):
            await self._refuse(send, 403)
            return False
        if scope["method"] == "OPTIONS":
            await self._preflight(send, origin)
            return False
        return True

    async def _preflight(self, send: Send, origin: str | None) -> None:
        if origin is None:
            await self._refuse(send, 405, [("allow", ", ".join(ALLOWED_REQUEST_METHODS))])
            return
        await _respond(
            send,
            204,
            b"",
            headers=[
                ("access-control-allow-methods", ", ".join(ALLOWED_REQUEST_METHODS)),
                ("access-control-allow-headers", ", ".join(self._allowed_request_headers)),
                ("access-control-max-age", str(PREFLIGHT_MAX_AGE_SECONDS)),
            ],
        )

    async def _principal(
        self, headers: Mapping[str, str], duplicated: set[str], send: Send
    ) -> McpPrincipal | None:
        """Step 4: the verified principal, or None once a refusal was sent."""

        if duplicated.intersection(("authorization", *self._authenticate.credential_headers)):
            await self._refuse(send, 400)
            return None
        try:
            principal: object = await self._authenticate(headers)
        except McpAuthError as error:
            await self._challenge(send, error.code, error.scopes)
            return None
        except Exception:
            await self._refuse(send, 500)
            return None
        if principal is None:
            await self._challenge(send, None)
            return None
        if not isinstance(principal, McpPrincipal):
            await self._refuse(send, 500)
            return None
        required = self._resource.required_scopes if self._resource is not None else ()
        if any(scope not in principal.scopes for scope in required):
            await self._challenge(send, "insufficient_scope", required)
            return None
        return principal

    # --- Serving ------------------------------------------------------------

    async def _serve(
        self,
        scope: Scope,
        receive: Receive,
        send: Send,
        principal: McpPrincipal,
        credentials: Mapping[str, str],
    ) -> None:
        """Step 5: build this request's executor if it needs one, then let the SDK answer."""

        if scope["method"] != "POST":
            # No standing GET stream and no session to DELETE: every exchange is one POST.
            await self._refuse(send, 405, [("allow", ", ".join(ALLOWED_REQUEST_METHODS))])
            return
        executor: ClientContractExecutor | None = None
        try:
            body = await _read_body(receive, self._max_body)
        except _ClientGoneError:
            return
        except _BodyTooLargeError:
            await self._refuse(send, 413)
            return
        receive = _replay(body, receive)
        if needs_executor(body):
            try:
                with self._bind(credentials):
                    executor = await self._factory(principal, self._credential_source)
            except Exception:
                # Executor errors may name backends or credentials; none reach the client.
                await self._refuse(send, 503)
                return
        user = AuthenticatedUser(
            AccessToken(
                token=principal.owner, client_id=principal.owner, scopes=sorted(principal.scopes)
            )
        )
        scope = {
            **scope,
            "user": user,
            _EXECUTOR_SCOPE_KEY: executor,
            _CREDENTIALS_SCOPE_KEY: credentials,
        }
        await self._manager.handle_request(scope, receive, send)

    # --- Credentials --------------------------------------------------------

    @contextlib.contextmanager
    def _bind(self, credentials: Mapping[str, str]) -> Iterator[None]:
        token = self._credentials.set(credentials)
        try:
            yield
        finally:
            self._credentials.reset(token)

    def _credential_source(self) -> Mapping[str, str]:
        """The credentials of the request being served; none outside one, so a call fails closed."""

        return dict(self._credentials.get({}))

    async def _resolve(self, context: Any) -> _Resolved:
        request = getattr(context, "request", None)
        scope = getattr(request, "scope", None) or {}
        executor = scope.get(_EXECUTOR_SCOPE_KEY)
        if executor is None:
            raise McpToolError("MCP_EXECUTION_FAILED", "MCP server unavailable.", retryable=True)
        credentials = scope.get(_CREDENTIALS_SCOPE_KEY, {})
        return _Resolved(executor, lambda: self._bind(credentials))


def create_mcp_asgi_app(
    executor_factory: ExecutorFactory,
    authenticate: McpAuthenticator,
    *,
    name: str = SERVER_NAME,
    version: str = __version__,
    path: str = "/mcp",
    allowed_hosts: Iterable[str] | None = None,
    allowed_origins: Iterable[str] | None = None,
    protected_resource: ProtectedResource | None = None,
    max_concurrent_requests: int = DEFAULT_MAX_CONCURRENT_REQUESTS,
    catalog_ttl_ms: int = 0,
    max_request_body_size: int = DEFAULT_MAX_REQUEST_BODY_SIZE,
) -> McpAsgiApp:
    """A Streamable HTTP MCP app; see `McpAsgiApp`.

    *allowed_hosts* defaults to loopback names; *allowed_origins* to none
    (requests without ``Origin``, as MCP clients send, are always allowed).
    *catalog_ttl_ms* is how long a 2026-07-28 client may reuse ``tools/list``
    and ``prompts/list`` results (``ttlMs``; always ``cacheScope: private``).
    *max_concurrent_requests* bounds requests in flight; more are answered 503.
    """

    return McpAsgiApp(
        executor_factory,
        authenticate,
        name=name,
        version=version,
        path=path,
        allowed_hosts=allowed_hosts,
        allowed_origins=allowed_origins,
        protected_resource=protected_resource,
        max_concurrent_requests=max_concurrent_requests,
        catalog_ttl_ms=catalog_ttl_ms,
        max_request_body_size=max_request_body_size,
    )
