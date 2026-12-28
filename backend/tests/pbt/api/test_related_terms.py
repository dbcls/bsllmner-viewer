"""Properties of related terms in conditions and in entries, checked through the API on generated conditions."""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient
from hypothesis import given, settings
from hypothesis import strategies as st

from bsllmner_viewer.dsl.ast import Node, leaves
from bsllmner_viewer.dsl.parser import parse
from tests.api_helpers import accessions, condition_q, entry_items
from tests.pbt.api.test_condition_truth import RELATED_TERM_CASES, with_descendants
from tests.related_terms_oracle import RelatedTerm, synthetic_related_terms
from tests.strategies import UNITS, conditions
from tests.synthetic import LABELS, RELATED_TERM_FIELDS, Synthetic

FIELD_ORDER = [name for name, _, _ in RELATED_TERM_FIELDS]
# A related term field, a term of its target field, and a term that is the term or one of its ancestors.
ANCESTOR_CASES = [
    (name, term_id, ancestor)
    for name, term_id in RELATED_TERM_CASES
    for _, ancestor in RELATED_TERM_CASES
    if term_id in with_descendants(ancestor)
]


@pytest.fixture(scope="module")
def related(synthetic: Synthetic) -> set[RelatedTerm]:
    return synthetic_related_terms(synthetic)


def _and(q: str | None, clause: str) -> str:
    return clause if q is None else f"({q}) AND {clause}"


@settings(max_examples=60)
@given(conditions, st.sampled_from(ANCESTOR_CASES), st.sampled_from(UNITS))
def test_a_related_term_clause_on_an_ancestor_matches_everything_that_the_clause_on_the_term_matches(
    client: TestClient, ast: Node | None, case: tuple[str, str, str], unit: str
) -> None:
    field, term_id, ancestor = case
    q = condition_q(ast)
    on_term = set(accessions(client, unit, _and(q, f'{field}:"{term_id}"')))
    on_ancestor = set(accessions(client, unit, _and(q, f'{field}:"{ancestor}"')))
    assert on_term <= on_ancestor


@settings(max_examples=60)
@given(conditions, st.sampled_from(RELATED_TERM_CASES), st.sampled_from(UNITS))
def test_a_related_term_clause_and_its_negation_split_the_matches_of_a_condition(
    client: TestClient, ast: Node | None, case: tuple[str, str], unit: str
) -> None:
    field, term_id = case
    q = condition_q(ast)
    clause = f'{field}:"{term_id}"'
    with_clause = set(accessions(client, unit, _and(q, clause)))
    without_clause = set(accessions(client, unit, _and(q, f"NOT {clause}")))
    assert with_clause | without_clause == set(accessions(client, unit, q))
    if unit != "bioproject":
        assert not with_clause & without_clause


def _named(q: str | None) -> dict[str, list[str]]:
    """The terms that the clauses of a condition name on each related term field, in the order of the condition."""
    named: dict[str, list[str]] = {}
    for leaf in [] if q is None else leaves(parse(q)):
        if leaf.field in FIELD_ORDER and isinstance(leaf.value, str) and leaf.value not in named.get(leaf.field, []):
            named.setdefault(leaf.field, []).append(leaf.value)
    return named


@settings(max_examples=60)
@given(conditions)
def test_an_entry_item_lists_the_related_terms_of_its_biosample_that_satisfy_a_related_term_clause_of_the_condition(
    client: TestClient, related: set[RelatedTerm], ast: Node | None
) -> None:
    q = condition_q(ast)
    named = _named(q)
    for item in entry_items(client, q):
        rows = sorted(
            (FIELD_ORDER.index(name), term, source)
            for biosample, name, term, source in related
            if biosample == item["identifier"]
        )
        expected: list[dict[str, Any]] = []
        for position, term, source in rows:
            name = FIELD_ORDER[position]
            satisfied = [given for given in named.get(name, []) if term in with_descendants(given)]
            if satisfied:
                expected.append(
                    {
                        "field": name,
                        "termId": term,
                        "label": LABELS[term],
                        "sourceTermId": source,
                        "sourceLabel": LABELS[source],
                        "satisfiedClauses": [{"field": name, "value": given} for given in satisfied],
                    }
                )
        assert item["relatedTerms"] == expected, item["identifier"]
