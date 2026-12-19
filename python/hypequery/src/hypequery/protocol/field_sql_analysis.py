"""RFC 0033: the checker for author SQL inside a dataset field.

A dimension's or measure's ``sql`` is emitted verbatim into a query whose
tenant predicate and other row scope sit outside it. So the SQL must read
only the current row of the dataset's own source. The check is lexical, as in
RFC 0028: it refuses every construct that could read anything else. Mirrors
TypeScript's ``packages/protocol/src/sql-expressions/field-sql-analysis.ts``.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Literal, TypeAlias

from .clickhouse_lexer import (
    BLOCK_ROW_FUNCTIONS,
    FROM_SYNTAX_FUNCTIONS,
    ClickHouseLexRefusal,
    ClickHouseToken,
    has_clickhouse_control_character,
    is_name_token,
    is_out_of_band_function,
    is_punct_token,
    is_word_token,
    tokenize_clickhouse_sql,
)
from .js_strings import is_js_blank

ProtocolFieldSqlRefusal: TypeAlias = Literal[
    "empty",
    "invalid-character",
    "unterminated-literal",
    "multiple-statements",
    "comment",
    "placeholder",
    "unbalanced-parentheses",
    # A query keyword (SELECT, FROM, JOIN, UNION, …): field SQL is one expression.
    "forbidden-keyword",
    # An alias (AS outside CAST, or `expr name`): ClickHouse aliases are query-wide.
    "alias",
    # A function that reads outside the current row, or a qualified function name.
    "forbidden-function",
    # `x IN t` / `x IN (t)`: the right side of IN must be a list of literals.
    "table-reference",
    # `q.column` where `q` is neither the dataset's source nor a lambda parameter.
    "foreign-qualifier",
    # A column the expression reads that its dependencies don't declare.
    "undeclared-column",
]


@dataclass(frozen=True, slots=True)
class ProtocolFieldSqlAnalysis:
    """The outcome of :func:`analyze_protocol_field_sql`.

    When ``ok``, ``columns`` lists the columns the expression reads (unquoted,
    without qualifiers, in first-reference order) and ``qualifiers`` the
    qualifiers it uses (``orders`` in ``orders.amount``, dot-joined). When not,
    ``reason`` says why and ``detail`` names the word, function, qualifier or
    column the refusal is about, when there is one.
    """

    ok: bool
    columns: tuple[str, ...] = ()
    qualifiers: tuple[str, ...] = ()
    reason: ProtocolFieldSqlRefusal | None = None
    detail: str | None = None


#: Query keywords: none has a meaning inside one row-level expression.
_FORBIDDEN_WORDS = frozenset(
    {
        "SELECT", "WITH", "FROM", "JOIN", "UNION", "EXCEPT", "INTERSECT", "WHERE", "PREWHERE",
        "HAVING", "GROUP", "LIMIT", "OFFSET", "QUALIFY", "WINDOW", "FINAL", "SAMPLE", "SETTINGS",
        "FORMAT", "INTO", "OUTFILE", "EXPLAIN", "DESCRIBE", "SHOW",
    }
)  # fmt: skip

#: Refused on top of the out-of-band functions (dict*, joinGet, file, …): the
#: function forms of IN, which can name a table; ``arrayJoin``, which
#: multiplies the rows predicates were applied to; and ``COLUMNS``, which reads
#: columns by pattern. Lowercase.
_ROW_ESCAPING_FUNCTIONS = frozenset(
    {
        "in", "notin", "globalin", "globalnotin", "nullin", "notnullin", "globalnullin",
        "globalnotnullin", "arrayjoin", "columns",
    }
)  # fmt: skip

_INTERVAL_UNITS = (
    "NANOSECOND", "MICROSECOND", "MILLISECOND", "SECOND", "MINUTE", "HOUR", "DAY", "WEEK",
    "MONTH", "QUARTER", "YEAR",
)  # fmt: skip

#: Words that may follow an operand. Any other name right after an operand is
#: an implicit alias, and is refused.
_INFIX_KEYWORDS = frozenset(
    {
        "AND", "OR", "XOR", "NOT", "IS", "IN", "GLOBAL", "LIKE", "ILIKE", "BETWEEN", "ESCAPE",
        "MOD", "DIV", "ASC", "DESC", "ASCENDING", "DESCENDING", "NULLS", "COLLATE", "FOR",
        "PLACING", "FROM", "AS", "THEN", "WHEN", "ELSE", "END", "OVER", "ORDER", "ROWS", "RANGE",
        "GROUPS", "PRECEDING", "FOLLOWING", "RESPECT", "IGNORE", *_INTERVAL_UNITS,
    }
)  # fmt: skip

#: Words ClickHouse reads as keywords or literals in an expression. They are
#: not column references, so they need no dependency.
_EXPRESSION_KEYWORDS = _INFIX_KEYWORDS | frozenset(
    {
        "NULL", "TRUE", "FALSE", "INF", "NAN", "CASE", "DISTINCT", "ALL", "INTERVAL", "PARTITION",
        "BY", "FIRST", "LAST", "UNBOUNDED", "CURRENT", "ROW", "BOTH", "LEADING", "TRAILING",
        *(f"{unit}S" for unit in _INTERVAL_UNITS),
    }
)  # fmt: skip

#: Keywords that end an operand, so a following name would be an implicit alias.
_OPERAND_KEYWORDS = frozenset(
    {"NULL", "TRUE", "FALSE", "INF", "NAN", "END", "ROW", "FOLLOWING", "PRECEDING"}
)

#: Words that open a typed literal (``DATE '2026-01-01'``) when a string follows.
_LITERAL_PREFIXES = frozenset({"DATE", "TIMESTAMP", "TIME"})

#: Words that may open an IN list without naming a table.
_IN_LIST_LITERAL_WORDS = frozenset({"NULL", "TRUE", "FALSE"})


@dataclass(slots=True)
class _Frame:
    #: Opened by a FROM-syntax function such as EXTRACT, so FROM is part of its arguments.
    from_call: bool = False
    #: Opened by CAST, so ``AS`` introduces the target type.
    cast: bool = False
    #: Inside a type name (after CAST's AS or ``::``): words are type syntax, not columns.
    type: bool = False


class _RefusalError(Exception):
    """Raised inside the scanner; turned into a refusal by the entry point."""

    def __init__(self, reason: ProtocolFieldSqlRefusal, detail: str | None = None) -> None:
        super().__init__(reason)
        self.reason: ProtocolFieldSqlRefusal = reason
        self.detail = detail


def _at(tokens: list[ClickHouseToken], index: int) -> ClickHouseToken | None:
    # Never wraps around: a negative index is "no token", as in TypeScript.
    return tokens[index] if 0 <= index < len(tokens) else None


@dataclass(frozen=True, slots=True)
class _LambdaScope:
    """A lambda's parameters and the token range (parameters through body) they cover."""

    names: frozenset[str]
    start: int
    # Exclusive: the `,` or closing bracket that ends the lambda's argument.
    end: int


def _lambda_scopes(tokens: list[ClickHouseToken]) -> list[_LambdaScope]:
    """Lambdas: ``x -> …`` and ``(x, y) -> …``.

    A parameter isn't a column reference, but only inside its own lambda: the
    same name after the lambda's argument ends is the source column again.
    """

    scopes: list[_LambdaScope] = []
    for index in range(1, len(tokens)):
        if not is_punct_token(tokens[index], "->"):
            continue
        names: set[str] = set()
        previous = tokens[index - 1]
        start = index - 1
        if is_name_token(previous):
            names.add(previous.text)
        elif is_punct_token(previous, ")"):
            back = index - 2
            while back >= 0 and not is_punct_token(tokens[back], "("):
                token = tokens[back]
                if is_name_token(token):
                    names.add(token.text)
                elif not is_punct_token(token, ","):
                    break
                back -= 1
            start = max(back, 0)
        else:
            continue
        # The body runs to the end of the enclosing argument: a `,` or closing
        # bracket at the lambda's own depth.
        end = index + 1
        depth = 0
        while end < len(tokens):
            token = tokens[end]
            if is_punct_token(token, "(") or is_punct_token(token, "["):
                depth += 1
            elif is_punct_token(token, ")") or is_punct_token(token, "]"):
                if depth == 0:
                    break
                depth -= 1
            elif depth == 0 and is_punct_token(token, ","):
                break
            end += 1
        scopes.append(_LambdaScope(frozenset(names), start, end))
    return scopes


def _ends_operand(token: ClickHouseToken | None) -> bool:
    """True when the token ends an operand: a name, literal, or closing bracket."""

    if token is None:
        return False
    if token.kind in ("string", "number", "quoted"):
        return True
    if token.kind == "punct":
        return token.text in (")", "]")
    return token.upper not in _EXPRESSION_KEYWORDS or token.upper in _OPERAND_KEYWORDS


def _is_in_operator(token: ClickHouseToken, previous: ClickHouseToken | None) -> bool:
    """`x IN (…)` is the operator; `in(x, t)` is the function form and can name a table."""

    return (
        token.kind == "word"
        and token.upper == "IN"
        and (
            _ends_operand(previous)
            or is_word_token(previous, "NOT")
            or is_word_token(previous, "GLOBAL")
        )
    )


def _is_refused_function(name: str) -> bool:
    lower = name.lower()
    return (
        is_out_of_band_function(name)
        or lower in _ROW_ESCAPING_FUNCTIONS
        or lower in BLOCK_ROW_FUNCTIONS
    )


def _names_table(token: ClickHouseToken | None) -> bool:
    """Whether the first token of an IN list is a name, which ClickHouse can read as a table.

    A query keyword there (`IN (SELECT …)`) is refused as a keyword instead.
    """

    if token is None or not is_name_token(token):
        return False
    return not (
        token.kind == "word"
        and (token.upper in _IN_LIST_LITERAL_WORDS or token.upper in _FORBIDDEN_WORDS)
    )


class _FieldSqlScanner:
    """One pass over the tokens of a field SQL expression.

    Each step either returns the index of the next token to read or raises
    :class:`_RefusalError`.
    """

    def __init__(
        self,
        tokens: list[ClickHouseToken],
        declared: set[str] | None,
        allowed_qualifiers: frozenset[str] | None,
    ) -> None:
        self.tokens = tokens
        self.declared = declared
        self.allowed_qualifiers = allowed_qualifiers
        self.lambdas = _lambda_scopes(tokens)
        self.columns: list[str] = []
        self.qualifiers: list[str] = []
        self.frames = [_Frame()]
        # Index of a token that names a type (after `::`), so it isn't read as a
        # column. None, not -1: a `(` at index 0 must not open a type frame.
        self.type_at: int | None = None

    def run(self) -> None:
        index = 0
        while index < len(self.tokens):
            token = self.tokens[index]
            if token.kind == "punct":
                self._punct(token, index)
                index += 1
            elif is_name_token(token):
                index = self._name(token, index)
            else:
                index += 1
        if len(self.frames) != 1:
            raise _RefusalError("unbalanced-parentheses")

    def _punct(self, token: ClickHouseToken, index: int) -> None:
        if token.text == "(":
            previous = _at(self.tokens, index - 1)
            opener = previous.upper if previous is not None and previous.kind == "word" else ""
            self.frames.append(
                _Frame(
                    from_call=opener in FROM_SYNTAX_FUNCTIONS,
                    cast=opener == "CAST",
                    type=self.frames[-1].type or self.type_at == index - 1,
                )
            )
        elif token.text == ")":
            if len(self.frames) == 1:
                raise _RefusalError("unbalanced-parentheses")
            self.frames.pop()
        elif token.text == "::":
            self.type_at = index + 1

    def _name(self, token: ClickHouseToken, index: int) -> int:
        """Check a word or quoted name; return the index of the next token to read."""

        following = _at(self.tokens, index + 1)
        previous = _at(self.tokens, index - 1)
        call = is_punct_token(following, "(")
        # Checked for quoted names too: ClickHouse resolves `dictGet`(…) as dictGet.
        if call and not _is_in_operator(token, previous) and _is_refused_function(token.text):
            raise _RefusalError("forbidden-function", token.text)
        if token.kind == "word" and self._keyword(token, index, call):
            return index + 1

        frame = self.frames[-1]
        if frame.type or self.type_at == index:
            return index + 1
        # A typed literal prefix: DATE '2026-01-01'.
        if (
            token.kind == "word"
            and token.upper in _LITERAL_PREFIXES
            and following is not None
            and following.kind == "string"
        ):
            return index + 1
        # A name right after an operand is an implicit alias ('x' tenant_id).
        if (
            not is_punct_token(previous, ".")
            and _ends_operand(previous)
            and not (token.kind == "word" and token.upper in _INFIX_KEYWORDS)
        ):
            raise _RefusalError("alias", token.text)
        return self._reference(token, index, call)

    def _keyword(self, token: ClickHouseToken, index: int, call: bool) -> bool:
        """Check query keywords, IN and AS. True when the word is fully handled."""

        upper = token.upper
        frame = self.frames[-1]
        if upper in _FORBIDDEN_WORDS:
            allowed = (upper == "FROM" and frame.from_call) or (upper == "FORMAT" and call)
            if not allowed:
                raise _RefusalError("forbidden-keyword", upper)
        if upper == "IN":
            # The right side of IN is a parenthesized list of literals. A name
            # there, even in parentheses, can be read as a table.
            if not call:
                raise _RefusalError("table-reference", "IN")
            start = index + 1
            while is_punct_token(_at(self.tokens, start), "("):
                start += 1
            first = _at(self.tokens, start)
            if first is not None and _names_table(first):
                raise _RefusalError("table-reference", first.text)
            return True
        if upper == "AS":
            if not frame.cast:
                raise _RefusalError("alias", "AS")
            frame.type = True
            return True
        return False

    def _reference(self, token: ClickHouseToken, index: int, call: bool) -> int:
        """Read a reference chain, name ('.' name)*, and check it as a column."""

        tokens = self.tokens
        chain = [token.text]
        end = index + 1
        while is_punct_token(_at(tokens, end), ".") and is_name_token(_at(tokens, end + 1)):
            chain.append(tokens[end + 1].text)
            end += 2
        text = ".".join(chain)
        # `t.*` reads every column; only `.1`-style tuple access may follow a name.
        after = _at(tokens, end + 1)
        if is_punct_token(_at(tokens, end), ".") and (after is None or after.kind != "number"):
            raise _RefusalError("undeclared-column", f"{text}.*")
        if call and len(chain) == 1:  # a function name
            return index + 1
        if is_punct_token(_at(tokens, end), "("):
            raise _RefusalError("forbidden-function", text)
        if any(  # a lambda parameter, or tuple access on one, inside its lambda
            scope.start <= index < scope.end and chain[0] in scope.names for scope in self.lambdas
        ):
            return end
        keyword = token.kind == "word" and token.upper in _EXPRESSION_KEYWORDS
        if (
            len(chain) == 1
            and keyword
            and (self.declared is None or token.text not in self.declared)
        ):
            return end
        if len(chain) > 1:
            self._qualifier(".".join(chain[:-1]))
        column = chain[-1]
        if self.declared is not None and column not in self.declared and text not in self.declared:
            raise _RefusalError("undeclared-column", text)
        if column not in self.columns:
            self.columns.append(column)
        return end

    def _qualifier(self, qualifier: str) -> None:
        if self.allowed_qualifiers is not None and qualifier not in self.allowed_qualifiers:
            raise _RefusalError("foreign-qualifier", qualifier)
        if qualifier not in self.qualifiers:
            self.qualifiers.append(qualifier)


def analyze_protocol_field_sql(
    sql: str,
    *,
    dependencies: Iterable[str] | None = None,
    qualifiers: Iterable[str] | None = None,
) -> ProtocolFieldSqlAnalysis:
    """Check one field SQL expression. Never raises.

    ``dependencies`` are the field's declared dependencies. Every column the
    SQL reads must match one, by its last segment or its whole text. ``None``
    skips the coverage check (a code-first field without dependencies).
    ``qualifiers`` name the dataset's own source. ``None`` skips the check;
    the result still lists the qualifiers the SQL uses.
    """

    if is_js_blank(sql):
        return ProtocolFieldSqlAnalysis(ok=False, reason="empty")
    if has_clickhouse_control_character(sql):
        return ProtocolFieldSqlAnalysis(ok=False, reason="invalid-character")
    # The TypeScript client substitutes `?` across the whole statement, literals
    # included, so a `?` in field SQL would shift which value binds the tenant predicate.
    if "?" in sql:
        return ProtocolFieldSqlAnalysis(ok=False, reason="placeholder", detail="?")
    lexed = tokenize_clickhouse_sql(sql)
    if isinstance(lexed, ClickHouseLexRefusal):
        return ProtocolFieldSqlAnalysis(ok=False, reason=lexed.reason, detail=lexed.detail)

    declared: set[str] | None = None
    if dependencies is not None:
        declared = set()
        for dependency in dependencies:
            declared.add(dependency)
            declared.add(dependency.rsplit(".", 1)[-1])
    scanner = _FieldSqlScanner(
        lexed, declared, None if qualifiers is None else frozenset(qualifiers)
    )
    try:
        scanner.run()
    except _RefusalError as refusal:
        return ProtocolFieldSqlAnalysis(ok=False, reason=refusal.reason, detail=refusal.detail)
    return ProtocolFieldSqlAnalysis(
        ok=True, columns=tuple(scanner.columns), qualifiers=tuple(scanner.qualifiers)
    )


def protocol_field_sql_qualifiers(source: str) -> tuple[str, ...]:
    """The qualifiers that name a table source ``db.t`` in field SQL: ``db.t`` and ``t``.

    Python doesn't implement RFC 0028 SQL sources yet, whose qualifier is the
    source's alias.
    """

    dot = source.find(".")
    return (source,) if dot < 0 else (source, source[dot + 1 :])
