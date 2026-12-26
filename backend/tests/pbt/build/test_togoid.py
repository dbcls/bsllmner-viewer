from __future__ import annotations

import random
from collections.abc import Sequence

import pytest
from hypothesis import given
from hypothesis import strategies as st

from bsllmner_viewer.build.errors import BuildError
from bsllmner_viewer.build.togoid import Pair, convert_all

# The number of target IDs of each source ID. The source ID of position n is `S:n`.
target_counts = st.lists(st.integers(0, 9), max_size=14)


@given(
    counts=target_counts,
    ids_per_request=st.integers(1, 6),
    max_results=st.integers(1, 12),
    seed=st.integers(0, 2**16),
)
def test_convert_all_returns_every_pair_or_fails_when_an_api_cuts_its_responses(
    counts: list[int], ids_per_request: int, max_results: int, seed: int
) -> None:
    """An API that returns at most `max_results` results, in any order, loses no pair without an error."""
    relation = {f"S:{n}": [f"T:{n}.{t}" for t in range(count)] for n, count in enumerate(counts)}
    rng = random.Random(seed)
    requests: list[int] = []

    def convert(route: str, ids: Sequence[str]) -> list[Pair]:
        requests.append(len(ids))
        results = [(i, target) for i in ids for target in relation[i]]
        rng.shuffle(results)
        return results[:max_results]

    every_pair = {(i, target) for i, targets in relation.items() for target in targets}
    if any(count >= max_results for count in counts):
        with pytest.raises(BuildError, match="can be incomplete"):
            convert_all("a,b", list(relation), convert, ids_per_request=ids_per_request, max_results=max_results)
    else:
        found = convert_all("a,b", list(relation), convert, ids_per_request=ids_per_request, max_results=max_results)
        assert found == every_pair
    assert all(1 <= size <= ids_per_request for size in requests)
