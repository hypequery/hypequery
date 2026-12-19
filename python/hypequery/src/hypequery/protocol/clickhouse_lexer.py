"""A lexer with ClickHouse's literal rules, for the RFC 0033 field-SQL checker.

It is not a parser. It only splits text into words, quoted identifiers,
literals and punctuation. It refuses anything that would let it disagree with
the server about where a literal, comment or statement ends. Mirrors
TypeScript's ``packages/protocol/src/sql-expressions/clickhouse-lexer.ts``.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, TypeAlias

ClickHouseTokenKind: TypeAlias = Literal["word", "quoted", "string", "number", "punct"]
ClickHouseLexRefusalReason: TypeAlias = Literal[
    "unterminated-literal", "comment", "multiple-statements", "placeholder", "invalid-character"
]

_WORD_START = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_")
_DIGITS = frozenset("0123456789")
_WORD_PART = _WORD_START | _DIGITS
_HEX_PART = frozenset("0123456789ABCDEFabcdef_")


@dataclass(frozen=True, slots=True)
class ClickHouseToken:
    """One token. ``text`` is unquoted for ``quoted``; empty for literals."""

    kind: ClickHouseTokenKind
    text: str = ""
    #: The uppercased text of a ``word``, for keyword matching.
    upper: str = ""


@dataclass(frozen=True, slots=True)
class ClickHouseLexRefusal:
    """Why the lexer refused the text."""

    reason: ClickHouseLexRefusalReason
    detail: str | None = None


def is_clickhouse_word_part(char: str | None) -> bool:
    return char is not None and char in _WORD_PART


def _char(sql: str, index: int) -> str | None:
    return sql[index] if 0 <= index < len(sql) else None


def _read_quoted(sql: str, start: int, quote: str) -> tuple[int, str] | None:
    """Read a quoted span starting at ``start``; ``None`` when it is unterminated."""

    text: list[str] = []
    index = start + 1
    while index < len(sql):
        char = sql[index]
        if char == "\\":
            if index + 1 >= len(sql):
                return None
            text.append(sql[index + 1])
            index += 2
            continue
        if char == quote:
            if _char(sql, index + 1) == quote:
                text.append(quote)
                index += 2
                continue
            return index + 1, "".join(text)
        text.append(char)
        index += 1
    return None


def _read_number(sql: str, start: int, after_dot: bool) -> int | None:
    """Read a numeric literal; ``None`` when a word character follows it.

    Like ClickHouse, ``1FROM`` and ``1.x`` are malformed rather than a number
    followed by a word, so a keyword can never hide inside a number token.
    After a ``.`` only digits are read, so ``t.1.2`` is tuple access.
    """

    end = start
    if not after_dot and sql[start] == "0" and _char(sql, start + 1) in ("x", "X", "b", "B"):
        end = start + 2
        while _char(sql, end) in _HEX_PART:
            end += 1
    else:
        while _char(sql, end) in _DIGITS or _char(sql, end) == "_":
            end += 1
        if not after_dot and _char(sql, end) == ".":
            end += 1
            while _char(sql, end) in _DIGITS or _char(sql, end) == "_":
                end += 1
        if not after_dot and _char(sql, end) in ("e", "E"):
            exponent = end + 1
            if _char(sql, exponent) in ("+", "-"):
                exponent += 1
            if _char(sql, exponent) in _DIGITS:
                end = exponent
                while _char(sql, end) in _DIGITS:
                    end += 1
    return None if is_clickhouse_word_part(_char(sql, end)) else end


def tokenize_clickhouse_sql(sql: str) -> list[ClickHouseToken] | ClickHouseLexRefusal:
    """Split SQL into tokens.

    Refuses an unterminated literal, a comment (``--``, ``#``, ``/*``), ``;``,
    the parameter and heredoc markers ``{``, ``}`` and ``$``, a malformed
    number, and anything outside printable ASCII that isn't inside a literal or
    quoted identifier.
    """

    tokens: list[ClickHouseToken] = []
    index = 0
    while index < len(sql):
        char = sql[index]
        if char in (" ", "\t", "\n", "\r"):
            index += 1
            continue
        if char in ("'", "`", '"'):
            quoted = _read_quoted(sql, index, char)
            if quoted is None:
                return ClickHouseLexRefusal("unterminated-literal")
            end, text = quoted
            tokens.append(
                ClickHouseToken("string") if char == "'" else ClickHouseToken("quoted", text)
            )
            index = end
            continue
        following = _char(sql, index + 1)
        if (char == "-" and following == "-") or (char == "/" and following == "*") or char == "#":
            return ClickHouseLexRefusal("comment")
        if char == ";":
            return ClickHouseLexRefusal("multiple-statements")
        if char in ("{", "}", "$"):
            return ClickHouseLexRefusal("placeholder", char)
        if char in _WORD_START:
            end = index + 1
            while is_clickhouse_word_part(_char(sql, end)):
                end += 1
            text = sql[index:end]
            tokens.append(ClickHouseToken("word", text, text.upper()))
            index = end
            continue
        if char in _DIGITS:
            previous = tokens[-1] if tokens else None
            number_end = _read_number(
                sql,
                index,
                previous is not None and previous.kind == "punct" and previous.text == ".",
            )
            if number_end is None:
                return ClickHouseLexRefusal("invalid-character")
            tokens.append(ClickHouseToken("number"))
            index = number_end
            continue
        code = ord(char)
        if code < 0x21 or code > 0x7E:
            return ClickHouseLexRefusal("invalid-character")
        pair = sql[index : index + 2]
        if pair in ("->", "::"):
            tokens.append(ClickHouseToken("punct", pair))
            index += 2
            continue
        tokens.append(ClickHouseToken("punct", char))
        index += 1
    return tokens


def has_clickhouse_control_character(sql: str) -> bool:
    """True when the text contains a control character outside tab, LF and CR."""

    for character in sql:
        code = ord(character)
        if (
            (code <= 0x1F and code not in (0x09, 0x0A, 0x0D))
            or code == 0x7F
            or 0x80 <= code <= 0x9F
        ):
            return True
    return False


def is_punct_token(token: ClickHouseToken | None, text: str) -> bool:
    return token is not None and token.kind == "punct" and token.text == text


def is_name_token(token: ClickHouseToken | None) -> bool:
    return token is not None and token.kind in ("word", "quoted")


def is_word_token(token: ClickHouseToken | None, upper: str) -> bool:
    return token is not None and token.kind == "word" and token.upper == upper


#: Functions that read an object named in a string, the filesystem or the
#: server's configuration, or that block. Lowercase; names starting with
#: ``dict`` (``dictGet``, ``dictHas``, …) are refused as well.
_OUT_OF_BAND_FUNCTIONS = frozenset(
    {
        "joinget",
        "joingetornull",
        "file",
        "getsetting",
        "getsettingordefault",
        "getserversetting",
        "getmacro",
        "hascolumnintable",
        "catboostevaluate",
        "sleep",
        "sleepeachrow",
    }
)


def is_out_of_band_function(name: str) -> bool:
    lower = name.lower()
    return lower.startswith("dict") or lower in _OUT_OF_BAND_FUNCTIONS


#: Functions whose value depends on other rows of the block the server is
#: processing. In a WHERE clause they see rows before any predicate removes
#: them. Lowercase.
BLOCK_ROW_FUNCTIONS = frozenset(
    {
        "neighbor",
        "runningaccumulate",
        "runningdifference",
        "runningdifferencestartingwithfirstvalue",
    }
)

#: Functions whose own syntax has FROM in their arguments. Uppercase.
FROM_SYNTAX_FUNCTIONS = frozenset({"EXTRACT", "SUBSTRING", "SUBSTR", "TRIM", "OVERLAY"})
