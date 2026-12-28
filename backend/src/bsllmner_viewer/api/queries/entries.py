"""BioSample entries and their details for a page of results."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from typing import Any

import duckdb

from bsllmner_viewer.api.queries.core import Population
from bsllmner_viewer.api.schemas import (
    AnnotationValue,
    Clause,
    EntryItem,
    EntryItemRelatedTerm,
    Organism,
    RelatedTerm,
)
from bsllmner_viewer.dsl.ast import Node, leaves
from bsllmner_viewer.dsl.fields import FieldSet


def count_entries(cur: duckdb.DuckDBPyConnection, pop: Population) -> int:
    row = cur.execute(f"WITH {pop.cte(cur)} SELECT count(DISTINCT p.biosample) FROM pop p", list(pop.params)).fetchone()
    return int(row[0]) if row else 0


def page_keys(cur: duckdb.DuckDBPyConnection, pop: Population, page: int, per_page: int) -> list[str]:
    """BioSample accessions of one page, in the order of accession."""
    rows = cur.execute(
        f"WITH {pop.cte(cur)} SELECT DISTINCT p.biosample FROM pop p ORDER BY 1 LIMIT ? OFFSET ?",
        [*pop.params, per_page, (page - 1) * per_page],
    ).fetchall()
    return [str(r[0]) for r in rows]


def keys_after(cur: duckdb.DuckDBPyConnection, pop: Population, after: str | None, limit: int) -> list[str]:
    """BioSample accessions that follow `after` (or the first ones), in the order of accession.

    The population table is in the order of BioSample, so a page that starts after a key skips the pages before it
    without counting them, as an offset would.
    """
    start = "" if after is None else "WHERE p.biosample > ? "
    rows = cur.execute(
        f"WITH {pop.cte(cur)} SELECT DISTINCT p.biosample FROM pop p {start}ORDER BY 1 LIMIT ?",
        [*pop.params, *([] if after is None else [after]), limit],
    ).fetchall()
    return [str(r[0]) for r in rows]


def related_term_clauses(ast: Node | None, fields: FieldSet) -> dict[str, list[str]]:
    """The terms that the clauses of a condition name on each related term field."""
    named: dict[str, list[str]] = {}
    for leaf in [] if ast is None else leaves(ast):
        field = fields.get(leaf.field)
        if field is not None and field.kind == "related_term" and isinstance(leaf.value, str):
            terms = named.setdefault(leaf.field, [])
            if leaf.value not in terms:
                terms.append(leaf.value)
    return named


def related_terms(
    cur: duckdb.DuckDBPyConnection, accessions: list[str], fields: FieldSet
) -> dict[str, list[RelatedTerm]]:
    """Every related term of each BioSample, in the order of the related term fields, and then of the term IDs."""
    if not accessions:
        return {}
    rows = cur.execute(
        "SELECT rt.biosample, rt.field, rt.term_id, t.label, rt.source_term_id, s.label FROM related_term rt "
        "LEFT JOIN term t ON t.term_id = rt.term_id LEFT JOIN term s ON s.term_id = rt.source_term_id "
        f"WHERE rt.biosample IN ({', '.join('?' for _ in accessions)})",
        accessions,
    ).fetchall()
    found: dict[str, list[RelatedTerm]] = {}
    for bs, name, term_id, label, source_term_id, source_label in sorted(rows, key=_related_term_order(fields)):
        found.setdefault(str(bs), []).append(
            RelatedTerm(
                field=str(name),
                term_id=str(term_id),
                label=label,
                source_term_id=str(source_term_id),
                source_label=source_label,
            )
        )
    return found


def satisfying_related_terms(
    cur: duckdb.DuckDBPyConnection, accessions: list[str], fields: FieldSet, named: Mapping[str, list[str]]
) -> dict[str, list[EntryItemRelatedTerm]]:
    """The related terms of each BioSample that satisfy a clause of a condition, each with the clauses it satisfies.

    `named` gives the terms that the condition names on each related term field. A related term satisfies the clause
    on its related term field and a term if the term is the related term or an ancestor of the related term. The
    related terms are in the order of `related_terms`, and the clauses of a related term are in the order of `named`.
    """
    if not accessions or not named:
        return {}
    alternatives: list[str] = []
    params: list[Any] = list(accessions)
    for name, terms in named.items():
        alternatives.append(f"(rt.field = ? AND tc.ancestor IN ({', '.join('?' for _ in terms)}))")
        params += [name, *terms]
    rows = cur.execute(
        "SELECT rt.biosample, rt.field, rt.term_id, t.label, rt.source_term_id, s.label, tc.ancestor "
        "FROM related_term rt JOIN term_closure tc ON tc.descendant = rt.term_id "
        "LEFT JOIN term t ON t.term_id = rt.term_id LEFT JOIN term s ON s.term_id = rt.source_term_id "
        f"WHERE rt.biosample IN ({', '.join('?' for _ in accessions)}) AND ({' OR '.join(alternatives)})",
        params,
    ).fetchall()
    satisfied: dict[tuple[Any, ...], set[str]] = {}
    for *term, ancestor in rows:
        satisfied.setdefault(tuple(term), set()).add(str(ancestor))
    found: dict[str, list[EntryItemRelatedTerm]] = {}
    for row in sorted(satisfied, key=_related_term_order(fields)):
        bs, name, term_id, label, source_term_id, source_label = row
        found.setdefault(str(bs), []).append(
            EntryItemRelatedTerm(
                field=str(name),
                term_id=str(term_id),
                label=label,
                source_term_id=str(source_term_id),
                source_label=source_label,
                satisfied_clauses=[
                    Clause(field=str(name), value=given) for given in named[str(name)] if given in satisfied[row]
                ],
            )
        )
    return found


def _related_term_order(fields: FieldSet) -> Callable[[Sequence[Any]], tuple[Any, ...]]:
    """The sort key of a row of (BioSample, related term field, related term, label, annotation term, ...)."""
    position = {f.name: index for index, f in enumerate(fields.related_term_fields())}
    return lambda row: (row[0], position.get(str(row[1]), len(position)), row[2], row[4])


def entry_rows(
    cur: duckdb.DuckDBPyConnection,
    pop: Population,
    keys: list[str],
    fields: tuple[str, ...],
    field_set: FieldSet,
    named: Mapping[str, list[str]],
) -> list[EntryItem]:
    """The items of the BioSamples of `keys`, in the order of `keys`.

    `named` gives the terms that the condition names on each related term field. An item lists the related terms of
    its BioSample that satisfy one of these clauses, each with the clauses that it satisfies.
    """
    if not keys:
        return []
    accessions = sorted(set(keys))
    placeholders = ", ".join("?" for _ in accessions)
    details = {
        str(r[0]): r
        for r in cur.execute(
            "SELECT accession, title, organism_id, organism_name, date_published FROM biosample "
            f"WHERE accession IN ({placeholders})",
            accessions,
        ).fetchall()
    }
    experiments: dict[str, list[tuple[str, str | None]]] = {}
    for bs, ex, strategy in cur.execute(
        f"WITH {pop.cte(cur)} SELECT p.biosample, p.experiment, p.library_strategy FROM pop p "
        f"WHERE p.biosample IN ({placeholders}) ORDER BY 1, 2",
        [*pop.params, *accessions],
    ).fetchall():
        experiments.setdefault(str(bs), []).append((str(ex), strategy))
    bioprojects: dict[str, list[str]] = {}
    for bs, bp in cur.execute(
        f"SELECT biosample, bioproject FROM biosample_bioproject WHERE biosample IN ({placeholders}) ORDER BY 1, 2",
        accessions,
    ).fetchall():
        bioprojects.setdefault(str(bs), []).append(str(bp))
    assemblies: dict[str, list[str]] = {}
    for ex, assembly in cur.execute(
        "SELECT experiment, assembly FROM chip_atlas WHERE experiment IN "
        f"(SELECT experiment FROM biosample_experiment WHERE biosample IN ({placeholders})) ORDER BY 1, 2",
        accessions,
    ).fetchall():
        assemblies.setdefault(str(ex), []).append(str(assembly))
    annotations: dict[str, dict[str, list[AnnotationValue]]] = {}
    for bs, field, value, status, term_id, label in cur.execute(
        "SELECT biosample, field, extracted_value, status, term_id, term_label FROM annotation "
        f"WHERE biosample IN ({placeholders}) ORDER BY biosample, field, value_index",
        accessions,
    ).fetchall():
        annotations.setdefault(str(bs), {}).setdefault(str(field), []).append(
            AnnotationValue(value=value, status=str(status), term_id=term_id, label=label)
        )
    related = satisfying_related_terms(cur, accessions, field_set, named)
    rows: list[EntryItem] = []
    for bs in keys:
        detail = details.get(bs)
        shown = experiments.get(bs, [])
        rows.append(
            EntryItem(
                identifier=bs,
                type="biosample",
                experiments=[e[0] for e in shown],
                title=detail[1] if detail else None,
                organism=organism_of(detail[2], detail[3]) if detail else None,
                library_strategy=sorted({e[1] for e in shown if e[1]}),
                bioprojects=bioprojects.get(bs, []),
                date_published=detail[4].isoformat() if detail and detail[4] else None,
                chip_atlas=sorted({a for e in shown for a in assemblies.get(e[0], [])}),
                annotations={f: annotations.get(bs, {}).get(f, []) for f in fields},
                related_terms=related.get(bs, []),
            )
        )
    return rows


def organism_of(organism_id: int | None, name: str | None) -> Organism | None:
    return None if organism_id is None else Organism(identifier=str(organism_id), name=name)
