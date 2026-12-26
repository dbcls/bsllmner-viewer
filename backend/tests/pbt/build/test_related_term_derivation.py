from __future__ import annotations

from hypothesis import given, settings
from hypothesis import strategies as st

from bsllmner_viewer.build.derive import derive
from bsllmner_viewer.build.related_terms import RELATED_TERM_FIELDS
from tests.raw_store import raw_store
from tests.related_terms_oracle import ancestors, expected_related_terms

BIOSAMPLES = ["SAMD1", "SAMD2", "SAMD3", "SAMD4"]
# Few terms in each field, so that the lines, the annotations, and the hierarchy often name the same terms.
TERMS = {
    "cell_line": ["CVCL:1", "CVCL:2"],
    "disease": [f"MONDO:{n}" for n in range(1, 5)],
    "tissue": [f"UBERON:{n}" for n in range(1, 5)],
    "cell_type": ["CL:1", "CL:2", "CL:3"],
}
# A term of each field that no ontology file has. The store has the term only if an annotation has it.
UNLISTED = {"cell_line": "CVCL:9", "disease": "MONDO:9", "tissue": "UBERON:9", "cell_type": "CL:9"}
# A term that neither an ontology file nor an annotation has.
UNKNOWN = "UBERON:404"


def _pool(field: str) -> list[str]:
    return [*TERMS[field], UNLISTED[field]]


EVERY_TERM = [term for field in TERMS for term in _pool(field)]


def _hierarchy(terms: list[str]) -> st.SearchStrategy[dict[str, set[str]]]:
    """Parents for each term among the terms before it, so that the hierarchy has no cycle."""
    parents = [st.sets(st.sampled_from(terms[:i]), max_size=2) if i else st.just(set[str]()) for i in range(len(terms))]
    return st.tuples(*parents).map(lambda chosen: dict(zip(terms, chosen, strict=True)))


def _values(field: str) -> st.SearchStrategy[list[str | None]]:
    """The values of a field: mostly terms of the field, and sometimes a term that another field also has."""
    own = st.sampled_from([*_pool(field), None])
    return st.lists(st.one_of(own, own, own, st.sampled_from(EVERY_TERM)), max_size=3)


hierarchies = st.tuples(*(_hierarchy(terms) for terms in TERMS.values())).map(
    lambda parts: {term: parents for part in parts for term, parents in part.items()}
)
# Most datasets have every field, so that most related term fields have their source field and their target field.
dataset_fields = st.sets(st.sampled_from(list(TERMS)), max_size=1).map(
    lambda absent: [field for field in TERMS if field not in absent]
)
annotation_values = st.fixed_dictionaries(
    {biosample: st.fixed_dictionaries({field: _values(field) for field in TERMS}) for biosample in BIOSAMPLES}
)
lines = st.lists(
    st.one_of(
        *(
            st.tuples(
                st.just(field.name),
                st.sampled_from(_pool(field.source_field)),
                st.sampled_from([*_pool(field.target_field), UNKNOWN]),
            )
            for field in RELATED_TERM_FIELDS
        )
    ),
    max_size=40,
)


@settings(max_examples=200)
@given(dataset_fields, annotation_values, hierarchies, lines)
def test_the_derived_related_terms_are_the_related_terms_that_the_docs_define(
    fields: list[str],
    values: dict[str, dict[str, list[str | None]]],
    parents: dict[str, set[str]],
    data: list[tuple[str, str, str]],
) -> None:
    in_dataset = {b: {field: by_field[field] for field in fields} for b, by_field in values.items()}
    con = raw_store(fields, in_dataset, parents, data)
    derive(con, ["RNA-Seq"])
    derived = con.execute("SELECT biosample, field, term_id, source_term_id FROM related_term").fetchall()

    annotation_terms = {
        b: {field: {term for term in terms if term is not None} for field, terms in by_field.items()}
        for b, by_field in in_dataset.items()
    }
    ancestors_of = ancestors(parents)
    for by_field in annotation_terms.values():
        for terms in by_field.values():
            for term in terms:
                ancestors_of.setdefault(term, {term})
    assert set(derived) == expected_related_terms(fields, annotation_terms, data, ancestors_of)
    assert len(derived) == len(set(derived))
