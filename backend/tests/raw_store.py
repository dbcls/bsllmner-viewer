"""A store with only raw tables, written row by row, for the tests of the derivation."""

from __future__ import annotations

import datetime
from collections.abc import Collection, Iterable, Mapping, Sequence

import duckdb

from bsllmner_viewer.build.related_terms import RELATED_TERM_FIELDS
from bsllmner_viewer.store.schema import create_raw_tables


def raw_store(
    fields: Sequence[str],
    annotations: Mapping[str, Mapping[str, Sequence[str | None]]],
    parents: Mapping[str, Collection[str]],
    related_terms: Iterable[tuple[str, str, str]],
) -> duckdb.DuckDBPyConnection:
    """A connection to a new store in memory that has one run, as build writes it before the derivation.

    `annotations` maps a BioSample to the values of each of its fields: the term of a value, or None for a value
    without a term. `parents` has every term of the ontology files with its parents. `related_terms` are the lines of
    the related term data. As build does, the store has the related term fields whose source field and target field
    are in `fields`, and the lines of these fields.
    """
    con = duckdb.connect()
    create_raw_tables(con)
    con.execute(
        "INSERT INTO run VALUES (1, 0, 'run1', 'r.json', 'i.jsonl', 'c.json', 'sha', 'v', 'model', 0, ?, "
        "NULL, NULL, NULL, NULL)",
        [datetime.datetime(2026, 1, 1)],
    )
    for position, name in enumerate(fields):
        con.execute("INSERT INTO field VALUES (?, ?, TRUE, ['ontology.obo'])", [name, position])
    for accession, by_field in annotations.items():
        con.execute(
            "INSERT INTO entry VALUES (1, ?, 9606, 'Homo sapiens', 't', DATE '2020-01-01', '[]', '[]', '[]')",
            [accession],
        )
        for name, terms in by_field.items():
            for value_index, term in enumerate(terms):
                status = "unmapped_rejected" if term is None else "mapped_exact"
                label = None if term is None else f"label of {term}"
                con.execute(
                    "INSERT INTO entry_annotation VALUES (1, ?, ?, ?, 'v', ?, ?, ?)",
                    [accession, name, value_index, status, term, label],
                )
    for term, term_parents in parents.items():
        con.execute("INSERT INTO ref_term VALUES (?, ?, 0, ?)", [term, term.partition(":")[0], f"label of {term}"])
        for parent in term_parents:
            con.execute("INSERT INTO ref_term_parent VALUES (?, ?)", [term, parent])
    names = set()
    for position, field in enumerate(RELATED_TERM_FIELDS):
        if field.source_field in fields and field.target_field in fields:
            con.execute(
                "INSERT INTO ref_related_term_field VALUES (?, ?, ?, ?)",
                [field.name, position, field.source_field, field.target_field],
            )
            names.add(field.name)
    for name, source, target in related_terms:
        if name in names:
            con.execute("INSERT INTO ref_related_term VALUES (?, ?, ?)", [name, source, target])
    return con
