"""The related term fields, and the related term data that `related-terms` writes from the TogoID API."""

from __future__ import annotations

import logging
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import duckdb

from bsllmner_viewer.build import togoid
from bsllmner_viewer.build.errors import BuildError
from bsllmner_viewer.dsl.validator import TERM_ID_RE

log = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class RelatedTermField:
    """One kind of related terms: the terms that an annotation term of the source field gives in the target field.

    `routes` are the TogoID routes from the ontology of the source field to the ontology of the target field. The
    related term data of the field is the union of the results of its routes.
    """

    name: str
    source_field: str
    target_field: str
    routes: tuple[str, ...]


RELATED_TERM_FIELDS: tuple[RelatedTermField, ...] = (
    RelatedTermField(
        "disease_from_cell_line",
        "cell_line",
        "disease",
        ("cellosaurus,ncit_disease,mondo", "cellosaurus,orphanet_phenotype,mondo"),
    ),
    # TIO_000150 is the relation of the tissues that Cellosaurus records as in situ.
    RelatedTermField("tissue_from_cell_line_origin", "cell_line", "tissue", ("cellosaurus,TIO_000150,uberon",)),
    RelatedTermField(
        "tissue_from_cell_line_disease", "cell_line", "tissue", ("cellosaurus,ncit_disease,ncit_tissue,uberon",)
    ),
    RelatedTermField("cell_type_from_cell_line", "cell_line", "cell_type", ("cellosaurus,cl",)),
    RelatedTermField("tissue_from_cell_type", "cell_type", "tissue", ("cl,uberon",)),
    RelatedTermField(
        "tissue_from_disease", "disease", "tissue", ("mondo,uberon", "mondo,ncit_disease,ncit_tissue,uberon")
    ),
    RelatedTermField("cell_type_from_disease", "disease", "cell_type", ("mondo,cl",)),
)

type RelatedTermRow = tuple[str, str, str]
"""(name of a related term field, term ID of the source field, term ID of the target field)."""


def read_related_terms(path: Path) -> Iterator[RelatedTermRow]:
    """The lines of a related term data file. A line that is not valid raises a BuildError that names the line.

    A line has three columns that tabs separate: the name of a related term field, and two CURIEs.
    """
    names = {field.name for field in RELATED_TERM_FIELDS}
    with path.open(encoding="utf-8", newline="\n") as f:
        for number, raw in enumerate(f, 1):
            columns = raw.removesuffix("\n").split("\t")
            if len(columns) != 3:
                raise BuildError(f"{path.name}:{number}: the line has {len(columns)} columns, expected 3")
            name, source, target = columns
            if name not in names:
                raise BuildError(f"{path.name}:{number}: {name!r} is not a related term field")
            for term in (source, target):
                if not TERM_ID_RE.match(term):
                    raise BuildError(f"{path.name}:{number}: {term!r} is not a CURIE")
            yield name, source, target


def write_related_terms(store: Path, out: Path, convert: togoid.Convert = togoid.convert) -> dict[str, dict[str, int]]:
    """Write the related term data of the annotation terms of a store, and return the counts of each field.

    The file is new: a file that already exists at `out` is never replaced. If the TogoID API fails, then no file is
    written. The counts of a related term field are the number of annotation terms of its source field (`terms`), the
    number of these terms that have a line (`terms_with_related_terms`), and the number of lines (`lines`).
    """
    if out.exists():
        raise BuildError(f"{out} already exists; related-terms writes a new file")
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        raise BuildError(f"{out.parent}: {e}") from e
    rows, counts = fetch_related_terms(_annotation_terms(store), convert)
    try:
        with out.open("x", encoding="utf-8", newline="\n") as f:
            f.writelines(f"{name}\t{source}\t{target}\n" for name, source, target in rows)
    except FileExistsError:
        raise BuildError(f"{out} already exists; related-terms writes a new file") from None
    except OSError as e:
        out.unlink(missing_ok=True)
        raise BuildError(f"{out}: {e}") from e
    return counts


def fetch_related_terms(
    annotation_terms: dict[str, list[str]], convert: togoid.Convert = togoid.convert
) -> tuple[list[RelatedTermRow], dict[str, dict[str, int]]]:
    """The rows of the related term data for the annotation terms of each field of a dataset, and their counts.

    `annotation_terms` has every field of the dataset, also a field without terms. A related term field whose source
    field or target field is not a field of the dataset gets no rows and no counts. The rows are in the order of the
    related term fields, and then in the order of the term IDs.
    """
    rows: list[RelatedTermRow] = []
    counts: dict[str, dict[str, int]] = {}
    for field in RELATED_TERM_FIELDS:
        if field.source_field not in annotation_terms or field.target_field not in annotation_terms:
            continue
        terms = [term for term in annotation_terms[field.source_field] if TERM_ID_RE.match(term)]
        pairs: set[togoid.Pair] = set()
        for route in field.routes:
            found = togoid.convert_all(route, terms, convert)
            log.info("%s, route %s: %d terms, %d pairs", field.name, route, len(terms), len(found))
            pairs |= found
        for _, target in pairs:
            if not TERM_ID_RE.match(target):
                raise BuildError(f"the TogoID API returned the ID {target!r} for {field.name}, which is not a CURIE")
        rows.extend((field.name, source, target) for source, target in sorted(pairs))
        counts[field.name] = {
            "terms": len(terms),
            "terms_with_related_terms": len({source for source, _ in pairs}),
            "lines": len(pairs),
        }
    return rows, counts


def _annotation_terms(store: Path) -> dict[str, list[str]]:
    """The annotation terms of each field of a store, in the order of the term IDs. A field without terms has none."""
    if not store.exists():
        raise BuildError(f"store {store} does not exist")
    try:
        con = duckdb.connect(str(store), read_only=True)
    except duckdb.Error as e:
        raise BuildError(f"store {store}: {e}") from e
    try:
        terms: dict[str, list[str]] = {str(name): [] for (name,) in con.execute("SELECT name FROM field").fetchall()}
        for field, term in con.execute(
            "SELECT DISTINCT field, term_id FROM annotation WHERE term_id IS NOT NULL ORDER BY field, term_id"
        ).fetchall():
            terms.setdefault(str(field), []).append(str(term))
    except duckdb.Error as e:
        raise BuildError(f"store {store} is not a store of this tool: {e}") from e
    finally:
        con.close()
    return terms
