from __future__ import annotations

import json
import re
from pathlib import Path

import duckdb
import pytest

from bsllmner_viewer.build.cli import main
from bsllmner_viewer.build.errors import BuildError
from bsllmner_viewer.build.related_terms import RELATED_TERM_FIELDS, fetch_related_terms, write_related_terms
from tests.synthetic import Synthetic
from tests.togoid_fake import FakeTogoId

# The repository root, or `/` in the container where `/app` is `backend/` and `docs/` is mounted at `/docs`.
BUILD_MD = Path(__file__).resolve().parents[4] / "docs" / "build.md"

DISEASE_NCIT = "cellosaurus,ncit_disease,mondo"
DISEASE_ORPHANET = "cellosaurus,orphanet_phenotype,mondo"
TISSUE_ORIGIN = "cellosaurus,TIO_000150,uberon"
TISSUE_DISEASE = "cellosaurus,ncit_disease,ncit_tissue,uberon"
DISEASE_TISSUE = "mondo,uberon"
DISEASE_TISSUE_NCIT = "mondo,ncit_disease,ncit_tissue,uberon"
# The routes of the related term fields whose source field and target field are fields of the synthetic dataset, which
# has no cell type field.
SYNTHETIC_ROUTES = {DISEASE_NCIT, DISEASE_ORPHANET, TISSUE_ORIGIN, TISSUE_DISEASE, DISEASE_TISSUE, DISEASE_TISSUE_NCIT}
# The routes whose source field is the disease field.
DISEASE_ROUTES = {DISEASE_TISSUE, DISEASE_TISSUE_NCIT}


def _relations() -> dict[str, dict[str, list[str]]]:
    return {
        DISEASE_NCIT: {"CVCL:0031": ["MONDO:0004989"], "CVCL:0027": ["MONDO:0004992"]},
        DISEASE_ORPHANET: {"CVCL:0031": ["MONDO:0004989", "MONDO:0007254"]},
        TISSUE_ORIGIN: {"CVCL:0027": ["UBERON:0002107"]},
        TISSUE_DISEASE: {},
        DISEASE_TISSUE: {"MONDO:0005061": ["UBERON:0002048", "UBERON:0000061"]},
        # A pair that the other route of the field also gives, and a disease that only this route gives a tissue to.
        DISEASE_TISSUE_NCIT: {"MONDO:0005061": ["UBERON:0002048"], "MONDO:0005148": ["UBERON:0000178"]},
    }


EXPECTED_LINES = [
    "disease_from_cell_line\tCVCL:0027\tMONDO:0004992",
    "disease_from_cell_line\tCVCL:0031\tMONDO:0004989",
    "disease_from_cell_line\tCVCL:0031\tMONDO:0007254",
    "tissue_from_cell_line_origin\tCVCL:0027\tUBERON:0002107",
    "tissue_from_disease\tMONDO:0005061\tUBERON:0000061",
    "tissue_from_disease\tMONDO:0005061\tUBERON:0002048",
    "tissue_from_disease\tMONDO:0005148\tUBERON:0000178",
]


def _annotation_terms(synthetic: Synthetic, field: str) -> list[str]:
    """The terms of the annotations that a store keeps: for each BioSample, the annotations of its first run."""
    first_run: dict[str, str] = {}
    for run, accession, _ in synthetic.truth.annotations:
        first_run.setdefault(accession, run)
    return sorted(
        {
            term
            for (run, accession, name), rows in synthetic.truth.annotations.items()
            if name == field and first_run[accession] == run
            for _, _, term in rows
            if term is not None
        }
    )


def _files(directory: Path) -> list[str]:
    return sorted(p.name for p in directory.iterdir()) if directory.exists() else []


def test_write_related_terms_writes_one_line_for_each_pair_in_the_order_of_the_fields_and_the_terms(
    synthetic: Synthetic, store_path: Path, tmp_path: Path, togoid_api: FakeTogoId
) -> None:
    cell_lines = _annotation_terms(synthetic, "cell_line")
    assert {"CVCL:0027", "CVCL:0031"} <= set(cell_lines)
    diseases = _annotation_terms(synthetic, "disease")
    assert {"MONDO:0005061", "MONDO:0005148"} <= set(diseases)
    togoid_api.relations = _relations()
    out = tmp_path / "new" / "related-terms.tsv"
    counts = write_related_terms(store_path, out)
    assert out.read_text(encoding="utf-8") == "".join(line + "\n" for line in EXPECTED_LINES)
    assert counts["disease_from_cell_line"] == {"terms": len(cell_lines), "terms_with_related_terms": 2, "lines": 3}
    assert counts["tissue_from_disease"] == {"terms": len(diseases), "terms_with_related_terms": 2, "lines": 3}
    assert counts["tissue_from_cell_line_disease"] == {
        "terms": len(cell_lines),
        "terms_with_related_terms": 0,
        "lines": 0,
    }
    assert list(counts) == [
        "disease_from_cell_line",
        "tissue_from_cell_line_origin",
        "tissue_from_cell_line_disease",
        "tissue_from_disease",
    ]


def test_write_related_terms_asks_each_route_for_the_annotation_terms_of_its_source_field(
    synthetic: Synthetic, store_path: Path, tmp_path: Path, togoid_api: FakeTogoId
) -> None:
    togoid_api.relations = _relations()
    write_related_terms(store_path, tmp_path / "related-terms.tsv")
    cell_lines = _annotation_terms(synthetic, "cell_line")
    assert len(cell_lines) >= 2
    # A request for a field that the dataset does not have, such as the cell type, gets status 400 from the stand-in.
    assert togoid_api.routes() == SYNTHETIC_ROUTES
    for route in SYNTHETIC_ROUTES - DISEASE_ROUTES:
        assert togoid_api.ids(route) == cell_lines
    for route in DISEASE_ROUTES:
        assert togoid_api.ids(route) == _annotation_terms(synthetic, "disease")


def test_write_related_terms_does_not_replace_a_file_and_does_not_ask_the_api(
    store_path: Path, tmp_path: Path, togoid_api: FakeTogoId
) -> None:
    togoid_api.relations = _relations()
    out = tmp_path / "related-terms.tsv"
    out.write_text("kept\n")
    with pytest.raises(BuildError, match="already exists"):
        write_related_terms(store_path, out)
    assert out.read_text() == "kept\n"
    assert togoid_api.requests == []


def test_write_related_terms_with_an_output_directory_that_it_cannot_make_fails_and_does_not_ask_the_api(
    store_path: Path, tmp_path: Path, togoid_api: FakeTogoId
) -> None:
    togoid_api.relations = _relations()
    (tmp_path / "file").write_text("not a directory\n")
    with pytest.raises(BuildError, match="file"):
        write_related_terms(store_path, tmp_path / "file" / "related-terms.tsv")
    assert togoid_api.requests == []


@pytest.mark.parametrize("failing", [DISEASE_TISSUE, DISEASE_TISSUE_NCIT])
def test_write_related_terms_when_the_api_fails_on_one_route_writes_no_file(
    store_path: Path, tmp_path: Path, togoid_api: FakeTogoId, failing: str
) -> None:
    togoid_api.relations = {route: pairs for route, pairs in _relations().items() if route != failing}
    out = tmp_path / "new" / "related-terms.tsv"
    with pytest.raises(BuildError, match=f"rejected the route {re.escape(failing)}: "):
        write_related_terms(store_path, out)
    assert _files(out.parent) == []


def test_fetch_related_terms_asks_every_route_when_the_dataset_has_every_field(togoid_api: FakeTogoId) -> None:
    routes = [route for field in RELATED_TERM_FIELDS for route in field.routes]
    togoid_api.relations = {route: {} for route in routes}
    togoid_api.relations["cl,uberon"] = {"CL:0000182": ["UBERON:0002107"]}
    terms = {"cell_line": ["CVCL:0031"], "disease": ["MONDO:0007254"], "cell_type": ["CL:0000182"], "tissue": []}
    rows, counts = fetch_related_terms(terms)
    assert rows == [("tissue_from_cell_type", "CL:0000182", "UBERON:0002107")]
    assert [request["route"] for request in togoid_api.requests] == routes
    assert list(counts) == [field.name for field in RELATED_TERM_FIELDS]


def test_fetch_related_terms_for_a_source_field_without_terms_sends_no_request(togoid_api: FakeTogoId) -> None:
    rows, counts = fetch_related_terms({"disease": [], "tissue": ["UBERON:0002107"], "drug": ["CHEBI:28748"]})
    assert rows == []
    assert counts == {"tissue_from_disease": {"terms": 0, "terms_with_related_terms": 0, "lines": 0}}
    assert togoid_api.requests == []


@pytest.mark.parametrize("missing", ["disease", "tissue"])
def test_fetch_related_terms_skips_a_field_whose_source_or_target_is_not_a_field_of_the_dataset(
    togoid_api: FakeTogoId, missing: str
) -> None:
    terms = {"disease": ["MONDO:0007254"], "tissue": ["UBERON:0002107"]}
    del terms[missing]
    assert fetch_related_terms(terms) == ([], {})
    assert togoid_api.requests == []


@pytest.mark.parametrize("route", [DISEASE_TISSUE, DISEASE_TISSUE_NCIT])
@pytest.mark.parametrize("target", ["0002107", "UBERON:", "UBERON:0002107\tx", "UBERON 0002107", ""])
def test_fetch_related_terms_with_a_target_id_that_is_not_a_curie_fails(
    togoid_api: FakeTogoId, target: str, route: str
) -> None:
    togoid_api.relations = {each: {} for each in DISEASE_ROUTES}
    togoid_api.relations[route] = {"MONDO:0007254": ["UBERON:0000310", target]}
    with pytest.raises(BuildError, match="is not a CURIE"):
        fetch_related_terms({"disease": ["MONDO:0007254"], "tissue": []})


def test_fetch_related_terms_does_not_ask_for_an_annotation_term_that_is_not_a_curie(togoid_api: FakeTogoId) -> None:
    togoid_api.relations = {DISEASE_TISSUE: {"MONDO:0007254": ["UBERON:0000310"]}, DISEASE_TISSUE_NCIT: {}}
    rows, counts = fetch_related_terms({"disease": ["MONDO:0007254", "no colon", "a b:c"], "tissue": []})
    assert rows == [("tissue_from_disease", "MONDO:0007254", "UBERON:0000310")]
    for route in DISEASE_ROUTES:
        assert togoid_api.ids(route) == ["MONDO:0007254"]
    assert counts["tissue_from_disease"]["terms"] == 1


def test_cli_related_terms_writes_the_file_and_prints_the_counts_of_each_field(
    store_path: Path, tmp_path: Path, togoid_api: FakeTogoId, capsys: pytest.CaptureFixture[str]
) -> None:
    togoid_api.relations = _relations()
    out = tmp_path / "related-terms.tsv"
    assert main(["related-terms", "--store", str(store_path), "--out", str(out)]) == 0
    assert out.read_text(encoding="utf-8").splitlines() == EXPECTED_LINES
    printed = json.loads(capsys.readouterr().out)
    assert printed["tissue_from_disease"]["lines"] == 3
    assert sum(count["lines"] for count in printed.values()) == len(EXPECTED_LINES)


def test_cli_related_terms_when_the_api_fails_exits_with_status_1_and_writes_no_file(
    store_path: Path, tmp_path: Path, togoid_api: FakeTogoId, capsys: pytest.CaptureFixture[str]
) -> None:
    togoid_api.relations = _relations()
    togoid_api.failures = [503] * 4
    out = tmp_path / "new" / "related-terms.tsv"
    assert main(["related-terms", "--store", str(store_path), "--out", str(out)]) == 1
    err = capsys.readouterr().err
    assert err.startswith("error: the TogoID API did not answer"), err
    assert "Traceback" not in err
    assert _files(out.parent) == []


@pytest.mark.parametrize("store", ["missing", "not_duckdb", "empty_duckdb"])
def test_cli_related_terms_with_a_store_that_it_cannot_read_reports_an_error_and_does_not_ask_the_api(
    tmp_path: Path, togoid_api: FakeTogoId, capsys: pytest.CaptureFixture[str], store: str
) -> None:
    path = tmp_path / f"{store}.duckdb"
    if store == "not_duckdb":
        path.write_text("not a store")
    elif store == "empty_duckdb":
        duckdb.connect(str(path)).close()
    out = tmp_path / "new" / "related-terms.tsv"
    assert main(["related-terms", "--store", str(path), "--out", str(out)]) == 1
    err = capsys.readouterr().err
    assert err.startswith("error: "), err
    assert "Traceback" not in err
    assert str(path) in err
    assert togoid_api.requests == []
    assert _files(out.parent) == []


def test_the_names_of_the_related_term_fields_follow_their_target_field_and_their_source_field() -> None:
    names = [field.name for field in RELATED_TERM_FIELDS]
    assert len(set(names)) == len(names)
    for field in RELATED_TERM_FIELDS:
        assert field.source_field != field.target_field
        assert re.fullmatch(f"{field.target_field}_from_{field.source_field}(_[a-z]+)?", field.name), field.name
        assert field.routes


@pytest.mark.skipif(not BUILD_MD.is_file(), reason="docs/ is not available")
def test_the_table_of_related_term_fields_of_the_docs_is_the_definition_of_the_code() -> None:
    rows = re.findall(
        r"^\| `(\w+_from_\w+)` \| `(\w+)` \| `(\w+)` \| [^|]+ \| ([^|]+) \|$",
        BUILD_MD.read_text(encoding="utf-8"),
        re.M,
    )
    documented = [
        (name, source, target, tuple(re.findall(r"`([^`]+)`", routes))) for name, source, target, routes in rows
    ]
    assert documented == [(f.name, f.source_field, f.target_field, f.routes) for f in RELATED_TERM_FIELDS]
