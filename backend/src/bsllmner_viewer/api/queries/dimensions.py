"""Aggregation dimensions: which BioSamples belong to which element, and the clause each element stands for."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

import duckdb

from bsllmner_viewer.api.problems import ApiError
from bsllmner_viewer.api.queries.core import Population, population_years
from bsllmner_viewer.api.schemas import NAME_MAX_LENGTH, Clause
from bsllmner_viewer.dsl.ast import Node
from bsllmner_viewer.dsl.canonical import ORGANISM_ID_MAX, YEAR_MAX, YEAR_MIN, canonical_int
from bsllmner_viewer.dsl.fields import FieldDef, FieldKind, FieldSet
from bsllmner_viewer.dsl.transform import selected_clauses
from bsllmner_viewer.dsl.validator import TERM_ID_RE

DIMENSION_KINDS: frozenset[FieldKind] = frozenset({"term", "assay", "organism", "date"})
# The dimensions whose elements the condition can name, and whose default elements are ordered by their count.
NAMED_BY_CONDITION: frozenset[FieldKind] = frozenset({"term", "assay", "organism"})


@dataclass(frozen=True, slots=True)
class Membership:
    """SQL selecting `(biosample, experiment, element)` rows from the `pop` CTE."""

    sql: str
    params: tuple[Any, ...]


@dataclass(frozen=True, slots=True)
class RelatedFields:
    """The related term fields on which the elements of one dimension have clauses besides the clause on the dimension.

    If the request names related term fields, then every element has the fields of `every`. Otherwise, a term has the
    fields of `by_term`: the related term fields of the selected clauses of the condition that name the term. The
    fields are in the order of the dataset.
    """

    every: tuple[str, ...] | None = None
    by_term: Mapping[str, tuple[str, ...]] = field(default_factory=dict)

    def of(self, element: str) -> tuple[str, ...]:
        return self.by_term.get(element, ()) if self.every is None else self.every

    def by_field(self, elements: list[str]) -> dict[str, list[str]]:
        """The elements that have a clause on each related term field."""
        found: dict[str, list[str]] = {}
        for element in elements:
            for name in self.of(element):
                found.setdefault(name, []).append(element)
        return found


NO_RELATED = RelatedFields(every=())


def dimension(fields: FieldSet, name: str) -> FieldDef:
    found = fields.get(name)
    if found is None:
        raise ApiError("unknown-field", 400, f"unknown field {name!r}; the fields are {_names(fields, None)}")
    if found.kind not in DIMENSION_KINDS:
        raise ApiError(
            "invalid-dimension",
            400,
            f"{name!r} is not an aggregation dimension; the dimensions are {_names(fields, DIMENSION_KINDS)}",
        )
    return found


def named_related(fields: FieldSet, dims: list[FieldDef], names: list[str]) -> list[str] | None:
    """The related term fields that a request names, or None if the request names none.

    Each name is a related term field whose target field is one of the dimensions of the request.
    """
    if not names:
        return None
    accepted = [f.name for dim in dims if dim.kind == "term" for f in fields.related_term_fields(dim.name)]
    for name in names:
        if len(name) > NAME_MAX_LENGTH:
            raise ApiError(None, 422, f"a field name of `related` has at most {NAME_MAX_LENGTH} characters")
        if name not in fields:
            raise ApiError("unknown-field", 400, f"unknown field {name!r}; the fields are {_names(fields, None)}")
        if name not in accepted:
            listed = ", ".join(accepted) if accepted else "none"
            raise ApiError(
                "invalid-dimension",
                400,
                f"{name!r} is not a related term field of a dimension of the request; "
                f"the related term fields of {', '.join(dim.name for dim in dims)} are {listed}",
            )
    return names


def related_fields(fields: FieldSet, dim: FieldDef, ast: Node | None, named: list[str] | None) -> RelatedFields:
    """The related term fields of the elements of a dimension, from the request (`named`) or from the condition."""
    own = [f.name for f in fields.related_term_fields(dim.name)] if dim.kind == "term" else []
    if not own:
        return NO_RELATED
    if named is not None:
        return RelatedFields(every=tuple(name for name in own if name in named))
    by_term: dict[str, set[str]] = {}
    for clause in selected_clauses(ast, fields.targets):
        if clause.field in own and isinstance(clause.value, str):
            by_term.setdefault(clause.value, set()).add(clause.field)
    return RelatedFields(by_term={term: tuple(n for n in own if n in names) for term, names in by_term.items()})


def _names(fields: FieldSet, kinds: frozenset[FieldKind] | None) -> str:
    found = (fields.get(name) for name in fields.names())
    return ", ".join(f.name for f in found if f is not None and (kinds is None or f.kind in kinds))


def membership(dim: FieldDef, elements: list[str], related: RelatedFields = NO_RELATED) -> Membership:
    """The rows of the population with each of their elements, one row for each element of a pair of the population.

    An element of a term dimension is a term that the BioSample has as an annotation term, itself or through a
    descendant, or as a related term of a related term field of the element.
    """
    if not elements:
        return Membership("SELECT p.biosample, p.experiment, NULL::VARCHAR AS element FROM pop p WHERE FALSE", ())
    placeholders = ", ".join("?" for _ in elements)
    if dim.kind == "term":
        annotated = Membership(
            "SELECT p.biosample, p.experiment, ac.ancestor AS element FROM pop p "
            "JOIN annotation_closure ac ON ac.biosample = p.biosample AND ac.field = ? "
            f"AND ac.ancestor IN ({placeholders})",
            (dim.annotation_field, *elements),
        )
        added = related_membership(dim, elements, related)
        if added is None:
            return annotated
        return Membership(f"{annotated.sql} UNION ALL {added.sql}", (*annotated.params, *added.params))
    if dim.kind == "assay":
        return Membership(
            "SELECT p.biosample, p.experiment, p.library_strategy AS element FROM pop p "
            f"WHERE p.library_strategy IN ({placeholders})",
            tuple(elements),
        )
    if dim.kind == "organism":
        return Membership(
            "SELECT p.biosample, p.experiment, CAST(p.organism_id AS VARCHAR) AS element FROM pop p "
            f"WHERE p.organism_id IN ({placeholders})",
            tuple(int(e) for e in elements),
        )
    return Membership(
        "SELECT p.biosample, p.experiment, CAST(p.year AS VARCHAR) AS element FROM pop p "
        f"WHERE p.year IN ({placeholders})",
        tuple(int(e) for e in elements),
    )


def related_membership(dim: FieldDef, elements: list[str], related: RelatedFields) -> Membership | None:
    """The rows of the population with each element that the BioSample has only through a related term field of the
    element, or None if no element has a related term field.

    A BioSample that has the element as an annotation term is not in these rows, so the rows of the annotations and
    these rows have no row in common. Every table is read with the terms of the elements as a filter of its own:
    without the filter, the annotations of the whole field would be read to find the BioSamples to leave out.
    """
    by_field = related.by_field(elements)
    if not by_field:
        return None
    terms = list(dict.fromkeys(term for field_terms in by_field.values() for term in field_terms))
    marks = ", ".join("?" for _ in terms)
    params: list[Any] = [*by_field, *terms]
    pairs = ""
    if any(field_terms != terms for field_terms in by_field.values()):
        # The fields have different terms, so each field is paired with its own terms.
        alternatives = []
        for name, field_terms in by_field.items():
            alternatives.append(f"(rt.field = ? AND tc.ancestor IN ({', '.join('?' for _ in field_terms)}))")
            params += [name, *field_terms]
        pairs = f" AND ({' OR '.join(alternatives)})"
    return Membership(
        "SELECT p.biosample, p.experiment, r.element FROM pop p JOIN ("
        "SELECT DISTINCT rt.biosample, tc.ancestor AS element FROM related_term rt "
        "JOIN term_closure tc ON tc.descendant = rt.term_id "
        f"WHERE rt.field IN ({', '.join('?' for _ in by_field)}) AND tc.ancestor IN ({marks}){pairs}"
        ") r ON r.biosample = p.biosample WHERE NOT EXISTS ("
        "SELECT 1 FROM annotation_closure ac WHERE ac.biosample = r.biosample AND ac.field = ? "
        f"AND ac.ancestor IN ({marks}) AND ac.ancestor = r.element)",
        (*params, dim.annotation_field, *terms),
    )


def clauses_for(dim: FieldDef, element: str, related: RelatedFields = NO_RELATED) -> list[Clause]:
    """The clauses of an element: the clause on the dimension, and then the clauses on its related term fields."""
    if dim.kind == "date":
        return [Clause(field=dim.name, from_=f"{element}-01-01", to=f"{element}-12-31")]
    return [Clause(field=dim.name, value=element), *(Clause(field=name, value=element) for name in related.of(element))]


def default_elements(
    cur: duckdb.DuckDBPyConnection,
    dim: FieldDef,
    pop: Population,
    limit: int,
) -> list[str]:
    """Elements shown when the request does not name them."""
    pop_cte, pop_params = pop.cte(cur), pop.params
    if dim.kind == "term":
        rows = cur.execute(
            f"WITH {pop_cte} SELECT a.term_id, count(DISTINCT p.biosample) AS n FROM pop p "
            "JOIN annotation a ON a.biosample = p.biosample AND a.field = ? AND a.term_id IS NOT NULL "
            "GROUP BY a.term_id ORDER BY n DESC, a.term_id LIMIT ?",
            [*pop_params, dim.annotation_field, limit],
        ).fetchall()
        return [str(r[0]) for r in rows]
    if dim.kind == "assay":
        rows = cur.execute(
            f"WITH {pop_cte} SELECT p.library_strategy, count(DISTINCT p.biosample) AS n FROM pop p "
            "GROUP BY 1 ORDER BY n DESC, 1 LIMIT ?",
            [*pop_params, limit],
        ).fetchall()
        return [str(r[0]) for r in rows]
    if dim.kind == "organism":
        rows = cur.execute(
            f"WITH {pop_cte} SELECT p.organism_id, count(DISTINCT p.biosample) AS n FROM pop p "
            "WHERE p.organism_id IS NOT NULL GROUP BY 1 ORDER BY n DESC, 1 LIMIT ?",
            [*pop_params, limit],
        ).fetchall()
        return [str(r[0]) for r in rows]
    return [str(year) for year in population_years(cur, pop)]


def check_elements(fields: FieldSet, dim: FieldDef, elements: list[str]) -> None:
    """Reject a named element that is too long, and one whose clause a condition would reject: a term that is not
    `PREFIX:ID`, an assay that is not a target assay, and an organism or year that is not a canonical decimal number in
    range."""
    for element in elements:
        if len(element) > NAME_MAX_LENGTH:
            raise ApiError("invalid-element", 400, f"an element has at most {NAME_MAX_LENGTH} characters")
    if dim.kind == "term":
        for element in elements:
            if not TERM_ID_RE.match(element):
                raise ApiError(
                    "invalid-element",
                    400,
                    f"{dim.name!r} element must be a term ID in the form PREFIX:ID, got {element!r}; "
                    "find term IDs with GET /api/terms",
                )
        return
    if dim.kind == "assay":
        if fields.target_assays is not None:
            for element in elements:
                if element not in fields.target_assays:
                    raise ApiError(
                        "invalid-element",
                        400,
                        f"{dim.name!r} element must be one of the assays of the dataset "
                        f"({', '.join(fields.target_assays)}), got {element!r}",
                    )
        return
    if dim.kind == "organism":
        low, high = 0, ORGANISM_ID_MAX
    elif dim.kind == "date":
        low, high = YEAR_MIN, YEAR_MAX
    else:
        return
    for element in elements:
        if canonical_int(element, minimum=low, maximum=high) is None:
            raise ApiError(
                "invalid-element",
                400,
                f"{dim.name} element must be an integer from {low} to {high} without a sign or a leading zero: "
                f"{element!r}",
            )


def labels_for(
    cur: duckdb.DuckDBPyConnection, dim: FieldDef, elements: list[str], organisms: dict[int, str | None]
) -> dict[str, str]:
    if dim.kind == "term":
        if not elements:
            return {}
        placeholders = ", ".join("?" for _ in elements)
        rows = cur.execute(f"SELECT term_id, label FROM term WHERE term_id IN ({placeholders})", elements).fetchall()
        found = {str(t): str(label) if label else str(t) for t, label in rows}
        return {e: found.get(e, e) for e in elements}
    if dim.kind == "organism":
        return {e: organisms.get(int(e)) or e for e in elements}
    return {e: e for e in elements}
