"""The related terms that a dataset must have, computed from the definitions of the docs and not from a store."""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping

from bsllmner_viewer.build.related_terms import RELATED_TERM_FIELDS
from tests.synthetic import FIELDS, ONTOLOGIES, RELATED_TERMS, Synthetic

type RelatedTerm = tuple[str, str, str, str]
"""(BioSample, related term field, related term, annotation term that gives the related term)."""


def ancestors(parents: Mapping[str, Collection[str]]) -> dict[str, set[str]]:
    """Each term of a hierarchy with the set of the term itself and all of its ancestors."""
    found: dict[str, set[str]] = {}

    def walk(term: str) -> set[str]:
        if term not in found:
            found[term] = {term}
            for parent in parents.get(term, ()):
                found[term] |= walk(parent)
        return found[term]

    for term in list(parents):
        walk(term)
    return found


def expected_related_terms(
    fields: Collection[str],
    annotation_terms: Mapping[str, Mapping[str, Collection[str]]],
    data: Iterable[tuple[str, str, str]],
    ancestors_of: Mapping[str, Collection[str]],
) -> set[RelatedTerm]:
    """The related terms of the BioSamples of a dataset.

    `fields` are the annotation fields of the dataset, and `annotation_terms` maps a BioSample to the terms of its
    annotations in each field. `data` are the lines of the related term data. `ancestors_of` has every term of the
    dataset, with the term itself and its ancestors.
    """
    lines = list(data)
    expected: set[RelatedTerm] = set()
    for field in RELATED_TERM_FIELDS:
        if field.source_field not in fields or field.target_field not in fields:
            continue
        given: dict[str, set[str]] = {}
        for name, source, target in lines:
            if name == field.name and target in ancestors_of:
                given.setdefault(source, set()).add(target)
        for biosample, terms in annotation_terms.items():
            in_target = set(terms.get(field.target_field, ()))
            for source in terms.get(field.source_field, ()):
                for term in given.get(source, set()):
                    if any(other != term and term in ancestors_of[other] for other in given[source]):
                        continue
                    agrees = any(term in ancestors_of[other] or other in ancestors_of[term] for other in in_target)
                    if not in_target or agrees:
                        expected.add((biosample, field.name, term, source))
    return expected


def synthetic_related_terms(synthetic: Synthetic) -> set[RelatedTerm]:
    """The related terms of a synthetic dataset: each BioSample has the annotations of its first run."""
    first_run: dict[str, str] = {}
    for run, accession, _ in synthetic.truth.annotations:
        first_run.setdefault(accession, run)
    annotation_terms: dict[str, dict[str, set[str]]] = {}
    for (run, accession, field), rows in synthetic.truth.annotations.items():
        if first_run[accession] == run:
            annotation_terms.setdefault(accession, {})[field] = {term for _, _, term in rows if term is not None}
    parents = {term: set(term_parents) for terms in ONTOLOGIES.values() for term, _, _, term_parents in terms}
    return expected_related_terms(set(FIELDS), annotation_terms, RELATED_TERMS, ancestors(parents))
