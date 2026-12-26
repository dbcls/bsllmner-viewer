from __future__ import annotations

import hashlib
import shutil
from collections.abc import Mapping, Sequence
from pathlib import Path

import duckdb
import pytest

from bsllmner_viewer.build.derive import derive
from bsllmner_viewer.build.errors import BuildError
from bsllmner_viewer.build.ingest import build_append, build_full, build_refresh
from bsllmner_viewer.build.manifest import load_manifest
from bsllmner_viewer.build.related_terms import RELATED_TERM_FIELDS
from bsllmner_viewer.build.verify import Verification
from bsllmner_viewer.store.version import RelatedTermsVersion, read_version
from tests.raw_store import raw_store
from tests.related_terms_oracle import synthetic_related_terms
from tests.synthetic import RELATED_TERMS, RELATED_TERMS_SNAPSHOT, Synthetic, generate

MCF7, HELA = "CVCL:0031", "CVCL:0030"
CANCER, BREAST_CANCER, DUCTAL, DUCTAL_SUBTYPE = "MONDO:0004992", "MONDO:0007254", "MONDO:0004953", "MONDO:1"
ADENOCARCINOMA, HEPATOCELLULAR, ER_POSITIVE = "MONDO:0004970", "MONDO:0007256", "MONDO:0006512"
BREAST, THORACIC_SEGMENT, LUNG = "UBERON:0000310", "UBERON:0000915", "UBERON:0002048"
PARENTS: dict[str, set[str]] = {
    MCF7: set(),
    HELA: set(),
    CANCER: set(),
    BREAST_CANCER: {CANCER},
    ADENOCARCINOMA: {CANCER},
    HEPATOCELLULAR: {CANCER},
    DUCTAL: {BREAST_CANCER, ADENOCARCINOMA},
    DUCTAL_SUBTYPE: {DUCTAL},
    ER_POSITIVE: {BREAST_CANCER},
    THORACIC_SEGMENT: set(),
    BREAST: {THORACIC_SEGMENT},
    LUNG: {THORACIC_SEGMENT},
}


def _related_terms(
    annotations: Mapping[str, Mapping[str, Sequence[str | None]]], data: list[tuple[str, str, str]]
) -> dict[str, set[tuple[str, str, str]]]:
    """The (related term field, related term, annotation term) rows that the derivation gives to each BioSample."""
    con = raw_store(["cell_line", "disease", "tissue"], annotations, PARENTS, data)
    derive(con, ["RNA-Seq"])
    found: dict[str, set[tuple[str, str, str]]] = {biosample: set() for biosample in annotations}
    for biosample, field, term, source in con.execute("SELECT * FROM related_term").fetchall():
        found[biosample].add((field, term, source))
    return found


def test_a_cell_line_gives_its_disease_unless_the_biosample_has_a_disease_that_does_not_agree() -> None:
    related = {("disease_from_cell_line", DUCTAL, MCF7)}
    expected: dict[str, tuple[list[str | None], set[tuple[str, str, str]]]] = {
        "no disease value": ([], related),
        "disease value without a term": ([None], related),
        "the same disease": ([DUCTAL], related),
        "an ancestor of the disease": ([ADENOCARCINOMA], related),
        "a distant ancestor of the disease": ([CANCER], related),
        "a descendant of the disease": ([DUCTAL_SUBTYPE], related),
        "another disease": ([HEPATOCELLULAR], set()),
        "a disease with a common ancestor": ([ER_POSITIVE], set()),
        "one disease that agrees and one that does not": ([HEPATOCELLULAR, ADENOCARCINOMA], related),
    }
    annotations: dict[str, dict[str, list[str | None]]] = {
        name: {"cell_line": [MCF7], "disease": disease} for name, (disease, _) in expected.items()
    }
    annotations["another cell line"] = {"cell_line": [HELA], "disease": []}
    annotations["no cell line"] = {"cell_line": [None], "disease": []}
    found = _related_terms(annotations, [("disease_from_cell_line", MCF7, DUCTAL)])
    without: dict[str, set[tuple[str, str, str]]] = {"another cell line": set(), "no cell line": set()}
    assert found == {name: terms for name, (_, terms) in expected.items()} | without


def test_of_a_term_and_its_ancestor_for_one_annotation_term_only_the_term_is_a_related_term() -> None:
    data = [("tissue_from_disease", BREAST_CANCER, BREAST), ("tissue_from_disease", BREAST_CANCER, THORACIC_SEGMENT)]
    found = _related_terms(
        {
            "no tissue": {"disease": [BREAST_CANCER], "tissue": []},
            "lung": {"disease": [BREAST_CANCER], "tissue": [LUNG]},
            "thoracic segment": {"disease": [BREAST_CANCER], "tissue": [THORACIC_SEGMENT]},
        },
        data,
    )
    breast = {("tissue_from_disease", BREAST, BREAST_CANCER)}
    assert found == {"no tissue": breast, "lung": set(), "thoracic segment": breast}


def test_the_ancestor_stays_a_related_term_of_another_annotation_term_and_of_another_related_term_field() -> None:
    data = [
        ("tissue_from_disease", BREAST_CANCER, BREAST),
        ("tissue_from_disease", CANCER, THORACIC_SEGMENT),
        ("tissue_from_cell_line_disease", MCF7, THORACIC_SEGMENT),
        ("tissue_from_cell_line_origin", MCF7, BREAST),
    ]
    found = _related_terms({"s": {"cell_line": [MCF7], "disease": [BREAST_CANCER, CANCER], "tissue": []}}, data)
    assert found["s"] == {
        ("tissue_from_disease", BREAST, BREAST_CANCER),
        ("tissue_from_disease", THORACIC_SEGMENT, CANCER),
        ("tissue_from_cell_line_disease", THORACIC_SEGMENT, MCF7),
        ("tissue_from_cell_line_origin", BREAST, MCF7),
    }


def test_the_data_of_an_ancestor_of_the_annotation_term_gives_no_related_term() -> None:
    found = _related_terms({"s": {"disease": [DUCTAL], "tissue": []}}, [("tissue_from_disease", BREAST_CANCER, BREAST)])
    assert found["s"] == set()


def test_a_term_that_the_store_does_not_have_is_not_a_related_term_and_hides_no_other_term() -> None:
    data = [("tissue_from_disease", BREAST_CANCER, "UBERON:404"), ("tissue_from_disease", BREAST_CANCER, BREAST)]
    found = _related_terms({"s": {"disease": [BREAST_CANCER], "tissue": []}}, data)
    assert found["s"] == {("tissue_from_disease", BREAST, BREAST_CANCER)}


def _rows(path: Path, sql: str) -> list[tuple[object, ...]]:
    con = duckdb.connect(str(path), read_only=True)
    try:
        return con.execute(sql).fetchall()
    finally:
        con.close()


def test_the_related_terms_of_a_built_store_are_the_related_terms_of_its_selected_annotations(
    store_con: duckdb.DuckDBPyConnection, synthetic: Synthetic
) -> None:
    derived = store_con.execute("SELECT biosample, field, term_id, source_term_id FROM related_term").fetchall()
    assert set(derived) == synthetic_related_terms(synthetic)
    assert len(derived) == len(set(derived))
    by_field = {field for _, field, _, _ in derived}
    assert by_field == {
        "disease_from_cell_line",
        "tissue_from_cell_line_origin",
        "tissue_from_cell_line_disease",
        "tissue_from_disease",
    }
    # The dataset has a BioSample whose target field has a term that agrees, and one whose term does not agree.
    with_disease = {
        str(b)
        for (b,) in store_con.execute(
            "SELECT DISTINCT biosample FROM annotation WHERE field = 'disease' AND term_id IS NOT NULL"
        ).fetchall()
    }
    from_cell_line = {b for b, field, _, _ in derived if field == "disease_from_cell_line"}
    candidates = {
        str(b)
        for (b,) in store_con.execute(
            "SELECT DISTINCT biosample FROM annotation WHERE field = 'cell_line' "
            "AND term_id IN ('CVCL:0031', 'CVCL:0027', 'CVCL:0004')"
        ).fetchall()
    }
    assert from_cell_line & with_disease
    assert (candidates & with_disease) - from_cell_line
    assert from_cell_line - with_disease


def test_a_built_store_has_the_related_term_fields_whose_source_and_target_are_fields_of_the_dataset(
    store_con: duckdb.DuckDBPyConnection,
) -> None:
    expected = [
        (field.name, position, field.source_field, field.target_field)
        for position, field in enumerate(RELATED_TERM_FIELDS)
        if "cell_type" not in (field.source_field, field.target_field)
    ]
    assert len(expected) == 4
    assert store_con.execute("SELECT * FROM ref_related_term_field ORDER BY position").fetchall() == expected
    stored = set(store_con.execute("SELECT field, source_term, target_term FROM ref_related_term").fetchall())
    assert stored == {line for line in RELATED_TERMS if line[0] != "cell_type_from_cell_line"}


def test_a_built_store_records_the_checksum_and_the_snapshot_date_of_the_related_term_data(
    store_con: duckdb.DuckDBPyConnection, synthetic: Synthetic
) -> None:
    data = (synthetic.root / "reference" / "related-terms.tsv").read_bytes()
    assert read_version(store_con).related_terms == RelatedTermsVersion(
        sha256=hashlib.sha256(data).hexdigest(), snapshot_date=RELATED_TERMS_SNAPSHOT
    )


@pytest.fixture
def tiny(tmp_path: Path) -> Synthetic:
    return generate(tmp_path / "syn", seed=3, n_biosamples=12, n_runs=2)


def _without_related_terms(synthetic: Synthetic) -> Path:
    head, _, _ = synthetic.manifest.read_text().partition("  related_terms:\n")
    out = synthetic.root / "without-related-terms.yaml"
    out.write_text(head)
    return out


def test_a_store_of_a_manifest_without_related_term_data_has_no_related_term_fields(
    tiny: Synthetic, tmp_path: Path
) -> None:
    out = tmp_path / "store.duckdb"
    assert build_full(load_manifest(_without_related_terms(tiny)), out, workers=1).ok
    for table in ("ref_related_term_field", "ref_related_term", "related_term"):
        assert _rows(out, f"SELECT count(*) FROM {table}") == [(0,)]
    con = duckdb.connect(str(out), read_only=True)
    try:
        assert read_version(con).related_terms is None
    finally:
        con.close()


def test_refresh_without_the_related_term_data_removes_the_related_terms_of_the_store(
    synthetic: Synthetic, store_path: Path, tmp_path: Path
) -> None:
    assert _rows(store_path, "SELECT count(*) FROM related_term")[0][0]
    out = tmp_path / "refreshed.duckdb"
    assert build_refresh(load_manifest(_without_related_terms(synthetic)), store_path, out).ok
    for table in ("ref_related_term_field", "ref_related_term", "related_term"):
        assert _rows(out, f"SELECT count(*) FROM {table}") == [(0,)]


def test_refresh_with_related_term_data_gives_the_related_terms_of_a_full_build(
    tiny: Synthetic, tmp_path: Path
) -> None:
    without = tmp_path / "without.duckdb"
    assert build_full(load_manifest(_without_related_terms(tiny)), without, workers=1).ok
    full = tmp_path / "full.duckdb"
    assert build_full(load_manifest(tiny.manifest), full, workers=1).ok
    refreshed = tmp_path / "refreshed.duckdb"
    assert build_refresh(load_manifest(tiny.manifest), without, refreshed).ok
    for table in ("ref_related_term_field", "ref_related_term", "related_term"):
        rows = _rows(refreshed, f"SELECT * FROM {table} ORDER BY ALL")
        assert rows == _rows(full, f"SELECT * FROM {table} ORDER BY ALL")
        assert rows


def _operate(operation: str, synthetic: Synthetic, store: Path, out: Path) -> Verification:
    """Run a build operation. `store` does not have to hold the runs of the manifest for a build that stops before."""
    if operation == "full":
        return build_full(load_manifest(synthetic.manifest), out, workers=1)
    if operation == "refresh":
        return build_refresh(load_manifest(synthetic.manifest), store, out)
    extra = synthetic.manifest_with_runs([*synthetic.run_names, "run_new"], synthetic.root / "append.yaml")
    return build_append(load_manifest(extra), store, out, workers=1)


@pytest.mark.parametrize("operation", ["full", "append", "refresh"])
@pytest.mark.parametrize(
    ("line", "problem"),
    [
        ("disease_from_cell_line\tCVCL:0031", "the line has 2 columns"),
        ("disease_from_cell_line\tCVCL:0031\tMONDO:0004989\tx", "the line has 4 columns"),
        ("disease_from_cell_line CVCL:0031 MONDO:0004989", "the line has 1 columns"),
        ("", "the line has 1 columns"),
        ("disease_from_tissue\tUBERON:0002107\tMONDO:0004992", "'disease_from_tissue' is not a related term field"),
        ("disease\tCVCL:0031\tMONDO:0004989", "'disease' is not a related term field"),
        ("disease_from_cell_line\tCVCL_0031\tMONDO:0004989", "'CVCL_0031' is not a CURIE"),
        ("disease_from_cell_line\tCVCL:0031\tMONDO:", "'MONDO:' is not a CURIE"),
        ("disease_from_cell_line\tCVCL:0031\tMONDO:0004989\r", "is not a CURIE"),
        ("disease_from_cell_line\tCVCL:0031\t MONDO:0004989", "is not a CURIE"),
    ],
)
def test_a_build_with_an_invalid_line_of_the_related_term_data_names_the_line_and_writes_no_store(
    tiny: Synthetic, tmp_path: Path, store_path: Path, operation: str, line: str, problem: str
) -> None:
    data = tiny.root / "reference" / "related-terms.tsv"
    lines = data.read_text().splitlines()
    data.write_text("\n".join([*lines[:3], line, *lines[3:]]) + "\n")
    # A build that read the runs or the store before the related term data would fail on them first.
    shutil.rmtree(tiny.root / "results")
    out = tmp_path / "out" / "store.duckdb"
    with pytest.raises(BuildError) as error:
        _operate(operation, tiny, store_path, out)
    assert str(error.value).startswith("related-terms.tsv:4: ")
    assert problem in str(error.value)
    assert not out.parent.exists() or list(out.parent.iterdir()) == []


def test_a_build_reads_related_term_data_without_a_line_and_without_a_final_line_break(
    tiny: Synthetic, tmp_path: Path
) -> None:
    data = tiny.root / "reference" / "related-terms.tsv"
    data.write_text("")
    empty = tmp_path / "empty.duckdb"
    assert build_full(load_manifest(tiny.manifest), empty, workers=1).ok
    assert _rows(empty, "SELECT count(*) FROM ref_related_term") == [(0,)]
    assert _rows(empty, "SELECT count(*) FROM ref_related_term_field") == [(4,)]
    data.write_text(
        "tissue_from_disease\tMONDO:0005061\tUBERON:0002048\ntissue_from_disease\tMONDO:0005148\tUBERON:0000178"
    )
    two = tmp_path / "two.duckdb"
    assert build_full(load_manifest(tiny.manifest), two, workers=1).ok
    assert _rows(two, "SELECT count(*) FROM ref_related_term") == [(2,)]


def test_a_build_counts_a_repeated_line_of_the_related_term_data_once(tiny: Synthetic, tmp_path: Path) -> None:
    data = tiny.root / "reference" / "related-terms.tsv"
    once = tmp_path / "once.duckdb"
    assert build_full(load_manifest(tiny.manifest), once, workers=1).ok
    data.write_text(data.read_text() * 2)
    twice = tmp_path / "twice.duckdb"
    assert build_full(load_manifest(tiny.manifest), twice, workers=1).ok
    rows = _rows(twice, "SELECT * FROM related_term ORDER BY ALL")
    assert rows == _rows(once, "SELECT * FROM related_term ORDER BY ALL")
    assert rows


@pytest.mark.parametrize("content", [b"disease_from_cell_line\tCVCL:0031\tMONDO:\xff\n", None])
def test_a_build_with_related_term_data_that_it_cannot_read_names_the_file_and_writes_no_store(
    tiny: Synthetic, tmp_path: Path, content: bytes | None
) -> None:
    data = tiny.root / "reference" / "related-terms.tsv"
    data.unlink()
    if content is not None:
        data.write_bytes(content)
    out = tmp_path / "out" / "store.duckdb"
    with pytest.raises(BuildError, match=r"related-terms\.tsv"):
        build_full(load_manifest(tiny.manifest), out, workers=1)
    assert not out.parent.exists() or list(out.parent.iterdir()) == []
