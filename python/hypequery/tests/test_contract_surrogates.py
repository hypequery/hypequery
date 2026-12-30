"""The semantic contract hashes text TypeScript can produce, surrogates included."""

from __future__ import annotations

import pytest

from hypequery.datasets import (
    create_dataset_registry,
    dataset,
    dimension,
    hash_contract,
    measure,
    serialize_semantic_contract,
)


def _contract(label: str) -> dict[str, object]:
    orders = dataset(
        "orders",
        source="orders",
        dimensions={"country": dimension.string(label=label)},
        measures={"n": measure.count("id")},
    )
    return serialize_semantic_contract(create_dataset_registry(orders))


@pytest.mark.parametrize(
    ("label", "typescript_hash"),
    [
        # Hashes from @hypequery/datasets serializeSemanticContract for the same model.
        ("plain", "8444ce453ba6df174a5aba47094d7d0b05bddbb0341a14464fa1561fdf1bb129"),
        ("Bad \ud800 lone", "8f53e96303fc76af62f3e2799e608b6a8a30372e1eb3943a5525633076887114"),
        (
            "Bad \ud800 lone, pair 😀, tab\t, nul\u0000,   end",
            "ebb5958979312dfcd1b31a9892cac45aa7a9c622ed5f420ad0b0d457c70e19ea",
        ),
    ],
)
def test_a_lone_surrogate_hashes_like_typescript(label: str, typescript_hash: str) -> None:
    contract = _contract(label)
    assert contract["contentHash"] == typescript_hash
    unhashed = {key: value for key, value in contract.items() if key != "contentHash"}
    assert hash_contract(unhashed) == typescript_hash
