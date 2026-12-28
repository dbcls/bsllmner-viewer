"""Related terms in conditions, entries, exports, and aggregations, against the answer that the generator decided.

The expected related terms come from `tests/related_terms_oracle.py`, which computes them from the definitions of the
docs and from what the generator wrote, and not from the store or the api.
"""

from __future__ import annotations

import json
from typing import Any

import pytest
from fastapi.testclient import TestClient

from bsllmner_viewer.dsl.fields import STATUSES
from tests.api_helpers import accessions, count, entry_items
from tests.pbt.api.test_condition_truth import mapped_terms, population_pairs, statuses, with_descendants
from tests.related_terms_oracle import RelatedTerm, synthetic_related_terms
from tests.synthetic import LABELS, ONTOLOGIES, RELATED_TERM_FIELDS, Synthetic

PROBLEM_PREFIX = "https://ddbj.nig.ac.jp/problems/"
FIELD_ORDER = [name for name, _, _ in RELATED_TERM_FIELDS]
TARGET_OF = {name: target for name, _, target in RELATED_TERM_FIELDS}
ONTOLOGY_OF = {"disease": "mondo", "tissue": "uberon"}
CASES = [
    (name, term_id) for name, _, target in RELATED_TERM_FIELDS for term_id, _, _, _ in ONTOLOGIES[ONTOLOGY_OF[target]]
]

MCF7, HEPG2, K562 = "CVCL:0031", "CVCL:0027", "CVCL:0004"
DISEASE, CANCER, BREAST_CANCER, BREAST_DISORDER = "MONDO:0000001", "MONDO:0004992", "MONDO:0007254", "MONDO:0002657"
BREAST_CARCINOMA, LUNG_ADENOCARCINOMA, DIABETES = "MONDO:0004989", "MONDO:0005061", "MONDO:0005148"
ANATOMICAL_STRUCTURE, LIVER, LUNG, BLOOD = "UBERON:0000061", "UBERON:0002107", "UBERON:0002048", "UBERON:0000178"


@pytest.fixture(scope="module")
def related(synthetic: Synthetic) -> set[RelatedTerm]:
    return synthetic_related_terms(synthetic)


def _population(synthetic: Synthetic) -> set[str]:
    return {b for b, _ in population_pairs(synthetic)}


def _having(related: set[RelatedTerm], field: str, term_id: str) -> set[str]:
    """The BioSamples with a related term in the field that is the term or a descendant of the term."""
    below = with_descendants(term_id)
    return {b for b, name, term, _ in related if name == field and term in below}


def _items_of(related: set[RelatedTerm], biosample: str, named: dict[str, list[str]] | None) -> list[dict[str, Any]]:
    """The related terms of a BioSample as the api lists them.

    Without `named`, the list has every related term, as the entry of a BioSample has. With `named`, which gives the
    terms of the clauses of `q` on each related term field in the order of `q`, the list has the related terms that
    satisfy one of these clauses, each with the clauses that it satisfies, as an item of the entry list has.
    """
    rows = sorted((FIELD_ORDER.index(name), term, source) for b, name, term, source in related if b == biosample)
    items: list[dict[str, Any]] = []
    for position, term, source in rows:
        name = FIELD_ORDER[position]
        item: dict[str, Any] = {
            "field": name,
            "termId": term,
            "label": LABELS[term],
            "sourceTermId": source,
            "sourceLabel": LABELS[source],
        }
        if named is not None:
            satisfied = [given for given in named.get(name, []) if term in with_descendants(given)]
            if not satisfied:
                continue
            item["satisfiedClauses"] = [{"field": name, "value": given} for given in satisfied]
        items.append(item)
    return items


class TestDataset:
    def test_dataset_lists_the_related_term_fields_with_their_source_fields_and_their_target_fields(
        self, client: TestClient
    ) -> None:
        fields = client.get("/api/dataset").json()["dslFields"]
        listed = [(f["name"], f["sourceField"], f["targetField"]) for f in fields if f["kind"] == "related_term"]
        assert listed == RELATED_TERM_FIELDS
        assert all(f["operators"] == ["eq"] for f in fields if f["kind"] == "related_term")

    def test_dataset_gives_no_source_field_and_no_target_field_to_a_field_of_another_kind(
        self, client: TestClient
    ) -> None:
        others = [f for f in client.get("/api/dataset").json()["dslFields"] if f["kind"] != "related_term"]
        assert {f["kind"] for f in others} == {"term", "status", "assay", "organism", "date", "bioproject"}
        assert all(f["sourceField"] is None and f["targetField"] is None for f in others)

    def test_dataset_lists_no_related_term_field_of_an_annotation_field_that_the_dataset_does_not_have(
        self, client: TestClient
    ) -> None:
        names = {f["name"] for f in client.get("/api/dataset").json()["dslFields"]}
        assert "cell_type" not in names
        assert not {"cell_type_from_cell_line", "tissue_from_cell_type", "cell_type_from_disease"} & names
        response = client.get("/api/entries/biosample", params={"q": 'cell_type_from_cell_line:"CL:0000066"'})
        assert response.status_code == 400
        assert response.json()["type"] == PROBLEM_PREFIX + "unknown-field"


class TestCondition:
    def test_the_generator_makes_biosamples_with_related_terms_in_every_related_term_field(
        self, synthetic: Synthetic, related: set[RelatedTerm]
    ) -> None:
        population = _population(synthetic)
        assert {name for b, name, _, _ in related if b in population} == set(FIELD_ORDER)

    @pytest.mark.parametrize("negate", [False, True], ids=["plain", "not"])
    @pytest.mark.parametrize(("field", "term_id"), CASES)
    def test_a_related_term_condition_selects_the_biosamples_with_a_related_term_that_is_the_term_or_a_descendant(
        self,
        client: TestClient,
        synthetic: Synthetic,
        related: set[RelatedTerm],
        field: str,
        term_id: str,
        negate: bool,
    ) -> None:
        population = _population(synthetic)
        having = _having(related, field, term_id) & population
        q = f'{field}:"{term_id}"'
        if negate:
            assert accessions(client, "biosample", f"NOT {q}") == sorted(population - having)
        else:
            assert accessions(client, "biosample", q) == sorted(having)

    def test_a_disease_condition_on_the_cell_lines_matches_mcf7_for_its_disease_and_ancestors_and_no_other_disease(
        self, client: TestClient, synthetic: Synthetic
    ) -> None:
        mcf7 = {b for b in _population(synthetic) if MCF7 in mapped_terms(synthetic, b, "cell_line")}
        diseases = {b: mapped_terms(synthetic, b, "disease") for b in mcf7}
        without_disease = {b for b in mcf7 if not diseases[b]}
        # A disease annotation agrees with breast carcinoma if it is that term or one of its ancestors.
        agreeing = {b for b in mcf7 if diseases[b] & {BREAST_CARCINOMA, BREAST_CANCER, BREAST_DISORDER, CANCER}}
        other_disease = {b for b in mcf7 if diseases[b] & {LUNG_ADENOCARCINOMA, DIABETES}}
        assert all((without_disease, agreeing, other_disease)), "the generator makes each kind of MCF-7 BioSample"
        assert without_disease | agreeing | other_disease == mcf7
        for term_id in (BREAST_CARCINOMA, BREAST_CANCER, BREAST_DISORDER, CANCER, DISEASE):
            matched = set(accessions(client, "biosample", f'disease_from_cell_line:"{term_id}"'))
            assert matched & mcf7 == without_disease | agreeing, term_id
        for term_id in (LUNG_ADENOCARCINOMA, DIABETES):
            matched = set(accessions(client, "biosample", f'disease_from_cell_line:"{term_id}"'))
            assert not matched & mcf7, term_id

    def test_a_condition_on_a_term_does_not_match_a_cell_line_whose_disease_is_an_ancestor_of_the_term(
        self, client: TestClient, synthetic: Synthetic
    ) -> None:
        hepg2 = {b for b in _population(synthetic) if HEPG2 in mapped_terms(synthetic, b, "cell_line")}
        assert hepg2 & set(accessions(client, "biosample", f'disease_from_cell_line:"{CANCER}"'))
        for term_id in (BREAST_CANCER, BREAST_CARCINOMA, LUNG_ADENOCARCINOMA):
            assert not hepg2 & set(accessions(client, "biosample", f'disease_from_cell_line:"{term_id}"')), term_id

    def test_a_clause_on_the_target_field_or_on_its_status_does_not_read_a_related_term(
        self, client: TestClient, synthetic: Synthetic, related: set[RelatedTerm]
    ) -> None:
        population = _population(synthetic)
        having = _having(related, "disease_from_cell_line", DISEASE) & population
        without_term = {b for b in having if not mapped_terms(synthetic, b, "disease")}
        assert without_term, "the generator makes BioSamples that have a disease only as a related term"
        related_q = f'disease_from_cell_line:"{DISEASE}"'
        assert accessions(client, "biosample", f"{related_q} AND disease:no_term") == sorted(without_term)
        assert accessions(client, "biosample", f"{related_q} AND NOT disease_status:mapped") == sorted(without_term)
        assert accessions(client, "biosample", f'{related_q} AND NOT disease:"{DISEASE}"') == sorted(without_term)

    def test_a_keyword_does_not_match_the_label_of_a_related_term(
        self, client: TestClient, synthetic: Synthetic, related: set[RelatedTerm]
    ) -> None:
        population = _population(synthetic)
        diabetes = _having(related, "disease_from_cell_line", DIABETES) & population
        without_value = {
            b for b in diabetes if statuses(synthetic, b, "disease") <= {"not_stated", "extraction_failed"}
        }
        assert without_value, "the generator makes K-562 BioSamples without a disease value"
        q = f'disease_from_cell_line:"{DIABETES}" AND disease_status:no_value'
        assert accessions(client, "biosample", q) == sorted(without_value)
        assert count(client, f"({q}) AND diabetes") == 0
        assert count(client, "diabetes") > 0

    def test_a_term_as_an_annotation_or_as_a_related_term_is_the_union_of_the_two_clauses(
        self, client: TestClient, synthetic: Synthetic, related: set[RelatedTerm]
    ) -> None:
        population = _population(synthetic)
        below = with_descendants(BREAST_CANCER)
        annotated = {b for b in population if mapped_terms(synthetic, b, "disease") & below}
        added = (_having(related, "disease_from_cell_line", BREAST_CANCER) & population) - annotated
        assert annotated
        assert added
        q = f'disease:"{BREAST_CANCER}" OR disease_from_cell_line:"{BREAST_CANCER}"'
        assert accessions(client, "biosample", q) == sorted(annotated | added)

    @pytest.mark.parametrize(
        ("value", "slug"),
        [
            ("no_term", "invalid-value"),
            ("cancer", "invalid-value"),
            ('"breast cancer"', "invalid-value"),
            ('""', "missing-value"),
            ("[2020-01-01 TO 2020-12-31]", "invalid-operator-for-field"),
            ("2020-01-01", "invalid-operator-for-field"),
            ("MONDO*", "invalid-operator-for-field"),
        ],
    )
    def test_a_value_of_a_related_term_field_that_is_not_a_term_id_is_rejected(
        self, client: TestClient, value: str, slug: str
    ) -> None:
        q = f"disease_from_cell_line:{value}"
        for path, params in (
            ("/api/entries/biosample", {}),
            ("/api/dsl/parse", {}),
            ("/api/distribution", {"field": "tissue"}),
            ("/api/export/accessions/biosample", {}),
        ):
            response = client.get(path, params={**params, "q": q})
            assert response.status_code == 400, path
            assert response.json()["type"] == PROBLEM_PREFIX + slug, path

    def test_a_well_formed_term_id_that_the_dataset_does_not_have_matches_nothing(self, client: TestClient) -> None:
        assert count(client, 'disease_from_cell_line:"MONDO:9999999"') == 0
        assert count(client, 'NOT disease_from_cell_line:"MONDO:9999999"') == count(client, None)

    def test_a_term_of_another_field_matches_nothing_on_a_related_term_field(self, client: TestClient) -> None:
        assert count(client, f'disease_from_cell_line:"{MCF7}"') == 0
        assert count(client, f'disease_from_cell_line:"{LIVER}"') == 0
        assert count(client, f'tissue_from_cell_line_origin:"{LIVER}"') > 0


class TestParseAndSelect:
    def test_parse_returns_the_label_of_the_term_of_a_related_term_clause_and_the_clause_as_selected(
        self, client: TestClient
    ) -> None:
        q = f'(disease:"{CANCER}" OR disease_from_cell_line:"{BREAST_CANCER}") AND library_strategy:RNA-Seq'
        body = client.get("/api/dsl/parse", params={"q": q}).json()
        assert body["labels"] == {CANCER: "cancer", BREAST_CANCER: "breast cancer"}
        assert body["selected"] == [
            {"field": "disease", "value": CANCER},
            {"field": "disease_from_cell_line", "value": BREAST_CANCER},
            {"field": "library_strategy", "value": "RNA-Seq"},
        ]
        assert body["ast"]["rules"][0]["rules"][1] == {
            "field": "disease_from_cell_line",
            "op": "eq",
            "value": BREAST_CANCER,
        }

    def test_select_joins_a_related_term_clause_to_the_clauses_on_its_target_field_and_removes_it_again(
        self, client: TestClient
    ) -> None:
        q: str | None = None
        for clause in (
            {"field": "disease", "value": "MONDO:1"},
            {"field": "library_strategy", "value": "ATAC-seq"},
            {"field": "disease", "value": "MONDO:2"},
            {"field": "disease_from_cell_line", "value": "MONDO:1"},
        ):
            q = client.post("/api/dsl/select", json={"q": q, "clauses": [clause]}).json()["dsl"]
        assert q == (
            '(disease:"MONDO:1" OR disease:"MONDO:2" OR disease_from_cell_line:"MONDO:1") AND library_strategy:ATAC-seq'
        )
        switch = {"field": "disease_from_cell_line", "value": "MONDO:1"}
        body = client.post("/api/dsl/select", json={"q": q, "clauses": [switch]}).json()
        assert body["dsl"] == '(disease:"MONDO:1" OR disease:"MONDO:2") AND library_strategy:ATAC-seq'
        assert switch not in body["selected"]

    def test_select_of_a_term_with_its_related_term_clauses_removes_all_of_them(self, client: TestClient) -> None:
        q = '(disease:"MONDO:1" OR disease:"MONDO:2" OR disease_from_cell_line:"MONDO:1") AND organism_id:9606'
        element = [{"field": "disease", "value": "MONDO:1"}, {"field": "disease_from_cell_line", "value": "MONDO:1"}]
        body = client.post("/api/dsl/select", json={"q": q, "clauses": element}).json()
        assert body["dsl"] == 'disease:"MONDO:2" AND organism_id:9606'

    def test_select_narrow_joins_the_clauses_of_one_dimension_with_or(self, client: TestClient) -> None:
        cell = [
            {"field": "disease", "value": "MONDO:1"},
            {"field": "disease_from_cell_line", "value": "MONDO:1"},
            {"field": "library_strategy", "value": "RNA-Seq"},
        ]
        body = client.post(
            "/api/dsl/select", json={"q": "library_strategy:ChIP-Seq", "clauses": cell, "mode": "narrow"}
        ).json()
        assert body["dsl"] == (
            'library_strategy:ChIP-Seq AND (disease:"MONDO:1" OR disease_from_cell_line:"MONDO:1") '
            "AND library_strategy:RNA-Seq"
        )

    def test_select_rejects_a_related_term_clause_with_the_slug_that_the_condition_gets(
        self, client: TestClient
    ) -> None:
        for value, slug in (("no_term", "invalid-value"), ("", "missing-value")):
            clause = {"field": "disease_from_cell_line", "value": value}
            response = client.post("/api/dsl/select", json={"q": None, "clauses": [clause]})
            assert response.status_code == 400
            assert response.json()["type"] == PROBLEM_PREFIX + slug


ENTRY_CONDITIONS: list[tuple[str, dict[str, list[str]]]] = [
    (f'disease_from_cell_line:"{CANCER}"', {"disease_from_cell_line": [CANCER]}),
    (f'disease:"{CANCER}" OR disease_from_cell_line:"{BREAST_CANCER}"', {"disease_from_cell_line": [BREAST_CANCER]}),
    (
        f'tissue_from_disease:"{ANATOMICAL_STRUCTURE}" OR tissue_from_cell_line_origin:"{ANATOMICAL_STRUCTURE}" '
        f'OR disease_from_cell_line:"{DISEASE}"',
        {
            "tissue_from_disease": [ANATOMICAL_STRUCTURE],
            "tissue_from_cell_line_origin": [ANATOMICAL_STRUCTURE],
            "disease_from_cell_line": [DISEASE],
        },
    ),
    (
        f'tissue_from_cell_line_origin:"{LIVER}" OR tissue_from_cell_line_origin:"{BLOOD}"',
        {"tissue_from_cell_line_origin": [LIVER, BLOOD]},
    ),
    (
        f'library_strategy:RNA-Seq AND (cell_line:no_term OR (tissue_from_disease:"{LUNG}" AND organism_id:9606))',
        {"tissue_from_disease": [LUNG]},
    ),
    (f'NOT disease_from_cell_line:"{CANCER}"', {"disease_from_cell_line": [CANCER]}),
    # A related term that satisfies two clauses, and the same clause twice.
    (
        f'disease_from_cell_line:"{BREAST_CANCER}" OR disease_from_cell_line:"{DISEASE}" '
        f'OR (library_strategy:RNA-Seq AND disease_from_cell_line:"{BREAST_CANCER}") '
        f'OR disease_from_cell_line:"{CANCER}"',
        {"disease_from_cell_line": [BREAST_CANCER, DISEASE, CANCER]},
    ),
    # The same term on two related term fields: a related term satisfies only the clause on its own field.
    (
        f'tissue_from_cell_line_origin:"{LIVER}" OR tissue_from_disease:"{LIVER}"',
        {"tissue_from_cell_line_origin": [LIVER], "tissue_from_disease": [LIVER]},
    ),
    ("library_strategy:RNA-Seq", {}),
]


class TestEntries:
    @pytest.mark.parametrize(("q", "named"), ENTRY_CONDITIONS, ids=[q for q, _ in ENTRY_CONDITIONS])
    def test_an_entry_item_lists_exactly_the_related_terms_that_satisfy_a_clause_of_q_on_a_related_term_field(
        self, client: TestClient, related: set[RelatedTerm], q: str, named: dict[str, list[str]]
    ) -> None:
        items = entry_items(client, q)
        assert items
        for item in items:
            assert item["relatedTerms"] == _items_of(related, item["identifier"], named), item["identifier"]

    def test_an_entry_item_of_a_condition_on_a_related_term_field_has_a_related_term_that_satisfies_the_clause(
        self, client: TestClient
    ) -> None:
        items = entry_items(client, f'disease_from_cell_line:"{BREAST_CANCER}"')
        assert items
        for item in items:
            assert [t["field"] for t in item["relatedTerms"]] == ["disease_from_cell_line"]
            assert item["relatedTerms"][0]["termId"] in with_descendants(BREAST_CANCER)
        assert all(not item["relatedTerms"] for item in entry_items(client, f'disease:"{BREAST_CANCER}"'))

    def test_a_related_term_of_an_entry_item_has_the_clauses_of_q_that_it_satisfies_in_the_order_of_q(
        self, client: TestClient, synthetic: Synthetic
    ) -> None:
        q = (
            f'disease_from_cell_line:"{CANCER}" OR disease_from_cell_line:"{LUNG_ADENOCARCINOMA}" '
            f'OR disease_from_cell_line:"{BREAST_CARCINOMA}" OR disease_from_cell_line:"{DIABETES}"'
        )
        # The disease of each cell line in the related term data, and the terms of `q` that are that disease or one
        # of its ancestors. No cell line has lung adenocarcinoma.
        expected = {
            MCF7: (BREAST_CARCINOMA, [CANCER, BREAST_CARCINOMA]),
            HEPG2: (CANCER, [CANCER]),
            K562: (DIABETES, [DIABETES]),
        }
        seen: set[str] = set()
        for item in entry_items(client, q):
            assert item["relatedTerms"], item["identifier"]
            for term in item["relatedTerms"]:
                disease, satisfied = expected[term["sourceTermId"]]
                assert term["termId"] == disease
                assert term["satisfiedClauses"] == [
                    {"field": "disease_from_cell_line", "value": given} for given in satisfied
                ]
                seen.add(term["sourceTermId"])
        assert seen == set(expected)

    def test_every_satisfied_clause_of_a_related_term_alone_matches_the_biosample_of_the_item(
        self, client: TestClient
    ) -> None:
        q = (
            f'disease:"{DIABETES}" OR disease_from_cell_line:"{CANCER}" OR tissue_from_disease:"{LIVER}" '
            f'OR tissue_from_disease:"{ANATOMICAL_STRUCTURE}" OR tissue_from_cell_line_origin:"{BLOOD}"'
        )
        matches: dict[str, set[str]] = {}
        checked = 0
        for item in entry_items(client, q):
            for term in item["relatedTerms"]:
                assert term["satisfiedClauses"], item["identifier"]
                for clause in term["satisfiedClauses"]:
                    assert clause["field"] == term["field"]
                    alone = f'{clause["field"]}:"{clause["value"]}"'
                    if alone not in matches:
                        matches[alone] = set(accessions(client, "biosample", alone))
                    assert item["identifier"] in matches[alone], (item["identifier"], alone)
                    checked += 1
        assert len(matches) == 4
        assert checked > len(matches)

    def test_an_entry_item_without_a_condition_has_no_related_terms(self, client: TestClient) -> None:
        assert all(item["relatedTerms"] == [] for item in entry_items(client, None))

    def test_the_entry_of_a_biosample_lists_every_related_term_with_the_clauses_of_its_term_and_its_field(
        self, client: TestClient, synthetic: Synthetic, related: set[RelatedTerm]
    ) -> None:
        population = _population(synthetic)
        with_related = 0
        for accession in synthetic.accessions:
            body = client.get(f"/api/entries/biosample/{accession}").json()
            expected = _items_of(related, accession, None)
            assert [{k: v for k, v in term.items() if k != "clauses"} for term in body["relatedTerms"]] == expected
            assert all("satisfiedClauses" not in term for term in body["relatedTerms"])
            for term in body["relatedTerms"]:
                target, name, term_id = TARGET_OF[term["field"]], term["field"], term["termId"]
                assert term["clauses"] == [{"field": target, "value": term_id}, {"field": name, "value": term_id}]
                selected = client.post("/api/dsl/select", json={"q": None, "clauses": term["clauses"]}).json()
                assert selected["dsl"] == f'{target}:"{term_id}" OR {name}:"{term_id}"'
                assert selected["selected"] == term["clauses"]
                assert count(client, f"({selected['dsl']}) AND {accession}") == (1 if accession in population else 0)
            with_related += bool(expected)
        assert 0 < with_related < len(synthetic.accessions)

    def test_the_clauses_of_a_related_term_of_an_entry_are_the_clauses_of_the_element_of_its_term_with_its_field(
        self, client: TestClient, synthetic: Synthetic, related: set[RelatedTerm]
    ) -> None:
        checked: set[tuple[str, str]] = set()
        for accession in sorted({b for b, _, _, _ in related}):
            for term in client.get(f"/api/entries/biosample/{accession}").json()["relatedTerms"]:
                case = (term["field"], term["termId"])
                if case in checked:
                    continue
                checked.add(case)
                params = {"field": TARGET_OF[term["field"]], "elements": term["termId"], "related": term["field"]}
                element = client.get("/api/distribution", params=params).json()["elements"][0]
                assert term["clauses"] == element["clauses"]
        assert {name for name, _ in checked} == set(FIELD_ORDER)

    def test_a_related_term_of_an_entry_agrees_with_the_annotation_terms_of_its_target_field(
        self, client: TestClient, synthetic: Synthetic
    ) -> None:
        checked = 0
        for accession in synthetic.accessions:
            body = client.get(f"/api/entries/biosample/{accession}").json()
            for term in body["relatedTerms"]:
                target = TARGET_OF[term["field"]]
                annotated = {a["termId"] for a in body["annotations"] if a["field"] == target and a["termId"]}
                agrees = any(
                    term["termId"] in with_descendants(other) or other in with_descendants(term["termId"])
                    for other in annotated
                )
                assert not annotated or agrees, (accession, term)
                checked += bool(annotated)
        assert checked > 0


def _tsv_rows(client: TestClient, q: str) -> list[dict[str, str]]:
    lines = client.get("/api/export/entries/biosample", params={"format": "tsv", "q": q}).text.splitlines()
    head = lines[0].split("\t")
    return [dict(zip(head, line.split("\t"), strict=True)) for line in lines[1:]]


def _related_cells(cell: str) -> list[list[str]]:
    """The parts of the cells of a column that are related terms: the last part is the name of a related term field."""
    cells = [part.split("|") for part in cell.split(";")] if cell else []
    assert all(len(parts) == 4 for parts in cells)
    assert all(parts[3] in STATUSES or parts[3] in FIELD_ORDER for parts in cells)
    return [parts for parts in cells if parts[3] in FIELD_ORDER]


class TestExport:
    def test_tsv_has_the_related_terms_of_an_item_after_the_annotations_in_the_column_of_the_target_field(
        self, client: TestClient
    ) -> None:
        q = (
            f'disease:"{CANCER}" OR disease_from_cell_line:"{CANCER}" '
            f'OR tissue_from_cell_line_origin:"{ANATOMICAL_STRUCTURE}" OR tissue_from_disease:"{ANATOMICAL_STRUCTURE}"'
        )
        items = {item["identifier"]: item for item in entry_items(client, q)}
        rows = _tsv_rows(client, q)
        assert [row["identifier"] for row in rows] == list(items)
        seen: set[str] = set()
        for row in rows:
            item = items[row["identifier"]]
            for column in ("cell_line", "disease", "tissue", "drug", "chip_antigen"):
                cells = [part.split("|") for part in row[column].split(";")] if row[column] else []
                annotations = len(item["annotations"][column])
                assert [parts[3] for parts in cells[:annotations]] == [a["status"] for a in item["annotations"][column]]
                expected = [
                    [t["sourceTermId"], t["termId"], t["label"], t["field"]]
                    for t in item["relatedTerms"]
                    if TARGET_OF[t["field"]] == column
                ]
                assert cells[annotations:] == expected, (row["identifier"], column)
                seen |= {parts[3] for parts in expected}
        assert seen == {"disease_from_cell_line", "tissue_from_cell_line_origin", "tissue_from_disease"}

    def test_tsv_of_a_condition_without_a_related_term_clause_has_no_related_term(self, client: TestClient) -> None:
        rows = _tsv_rows(client, f'disease:"{CANCER}" OR cell_line:"{MCF7}"')
        assert rows
        for row in rows:
            for column in ("cell_line", "disease", "tissue", "drug", "chip_antigen"):
                assert _related_cells(row[column]) == []

    def test_tsv_related_term_cell_of_mcf7_has_the_cell_line_the_disease_its_label_and_the_related_term_field(
        self, client: TestClient
    ) -> None:
        rows = _tsv_rows(client, f'disease_from_cell_line:"{BREAST_CANCER}"')
        assert rows
        for row in rows:
            assert _related_cells(row["disease"]) == [
                [MCF7, BREAST_CARCINOMA, "breast carcinoma", "disease_from_cell_line"]
            ]
            assert _related_cells(row["tissue"]) == []

    def test_ndjson_lines_are_the_items_of_the_entry_list_with_their_related_terms(self, client: TestClient) -> None:
        q = f'tissue_from_disease:"{ANATOMICAL_STRUCTURE}" OR disease_from_cell_line:"{CANCER}"'
        response = client.get("/api/export/entries/biosample", params={"format": "ndjson", "q": q})
        lines = [json.loads(line) for line in response.text.splitlines()]
        assert lines == entry_items(client, q)
        assert any(len(line["relatedTerms"]) > 1 for line in lines)


def _element(body: dict[str, Any], value: str, key: str = "elements") -> dict[str, Any]:
    return next(e for e in body[key] if e["value"] == value)


class TestAggregations:
    def test_an_element_of_a_term_that_q_names_on_a_related_term_field_has_that_clause_and_counts_what_the_term_matches(
        self, client: TestClient
    ) -> None:
        q = (
            f'(disease:"{BREAST_CANCER}" OR disease_from_cell_line:"{BREAST_CANCER}" OR disease:"{DIABETES}") '
            "AND library_strategy:RNA-Seq"
        )
        params = {"field": "disease", "q": q, "facetSelfExclude": "true"}
        body = client.get("/api/distribution", params=params).json()
        assert body["populationQ"] == "library_strategy:RNA-Seq"
        breast = _element(body, BREAST_CANCER)
        assert breast["clauses"] == [
            {"field": "disease", "value": BREAST_CANCER},
            {"field": "disease_from_cell_line", "value": BREAST_CANCER},
        ]
        annotated = count(client, f'library_strategy:RNA-Seq AND disease:"{BREAST_CANCER}"')
        either = count(
            client,
            f'library_strategy:RNA-Seq AND (disease:"{BREAST_CANCER}" OR disease_from_cell_line:"{BREAST_CANCER}")',
        )
        assert either > annotated > 0
        assert (breast["count"], breast["relatedCount"]) == (either, either - annotated)
        for element in body["elements"]:
            if element["value"] != BREAST_CANCER:
                assert element["clauses"] == [{"field": "disease", "value": element["value"]}]
                assert element["relatedCount"] == 0
                assert element["count"] == count(client, f'library_strategy:RNA-Seq AND disease:"{element["value"]}"')

    def test_a_related_term_clause_of_q_outside_the_selected_clauses_gives_no_clause_to_an_element(
        self, client: TestClient
    ) -> None:
        for q in (
            f'NOT disease_from_cell_line:"{CANCER}"',
            f'disease_from_cell_line:"{CANCER}" OR library_strategy:RNA-Seq',
            f'tissue_from_disease:"{LIVER}"',
        ):
            body = client.get("/api/distribution", params={"field": "disease", "q": q, "elements": CANCER}).json()
            assert body["elements"][0]["clauses"] == [{"field": "disease", "value": CANCER}], q
            assert body["elements"][0]["relatedCount"] == 0, q

    def test_related_gives_every_element_the_clauses_on_exactly_the_named_fields_whatever_q_has(
        self, client: TestClient
    ) -> None:
        q = f'tissue:"{LIVER}" OR tissue_from_cell_line_origin:"{LIVER}"'
        params = {
            "field": "tissue",
            "q": q,
            "facetSelfExclude": "true",
            "related": "tissue_from_disease,tissue_from_cell_line_disease",
        }
        body = client.get("/api/distribution", params=params).json()
        assert body["populationQ"] is None
        assert len(body["elements"]) > 1
        for element in body["elements"]:
            value = element["value"]
            assert element["clauses"] == [
                {"field": "tissue", "value": value},
                {"field": "tissue_from_cell_line_disease", "value": value},
                {"field": "tissue_from_disease", "value": value},
            ]
            either = count(
                client,
                f'tissue:"{value}" OR tissue_from_cell_line_disease:"{value}" OR tissue_from_disease:"{value}"',
            )
            assert element["count"] == either
            assert element["relatedCount"] == either - count(client, f'tissue:"{value}"')
        assert any(element["relatedCount"] > 0 for element in body["elements"])

    def test_related_count_is_what_one_related_term_field_adds_to_the_annotations_of_a_term(
        self, client: TestClient, synthetic: Synthetic, related: set[RelatedTerm]
    ) -> None:
        population = _population(synthetic)
        checked = 0
        for name, _, target in RELATED_TERM_FIELDS:
            terms = [term_id for term_id, _, _, _ in ONTOLOGIES[ONTOLOGY_OF[target]]]
            params = {"field": target, "elements": ",".join(terms), "related": name}
            body = client.get("/api/distribution", params=params).json()
            for element in body["elements"]:
                below = with_descendants(element["value"])
                annotated = {b for b in population if mapped_terms(synthetic, b, target) & below}
                added = (_having(related, name, element["value"]) & population) - annotated
                assert element["relatedCount"] == len(added), (name, element["value"])
                assert element["count"] == len(annotated) + len(added), (name, element["value"])
                checked += bool(added)
        assert checked >= len(RELATED_TERM_FIELDS)

    def test_the_count_without_a_term_does_not_count_related_terms(self, client: TestClient) -> None:
        plain = client.get("/api/distribution", params={"field": "disease"}).json()
        with_related = client.get(
            "/api/distribution", params={"field": "disease", "related": "disease_from_cell_line"}
        ).json()
        assert with_related["withoutTerm"] == plain["withoutTerm"] == count(client, "disease:no_term")
        assert with_related["total"] == plain["total"]

    def test_default_elements_include_a_term_that_q_names_only_on_a_related_term_field(
        self, client: TestClient
    ) -> None:
        q = f'disease_from_cell_line:"{DIABETES}" AND tissue_from_disease:"{BLOOD}"'
        body = client.get("/api/distribution", params={"field": "disease", "q": q, "limit": 1}).json()
        assert DIABETES in {e["value"] for e in body["elements"]}
        assert _element(body, DIABETES)["clauses"] == [
            {"field": "disease", "value": DIABETES},
            {"field": "disease_from_cell_line", "value": DIABETES},
        ]
        tissue = client.get("/api/distribution", params={"field": "tissue", "q": q, "limit": 1}).json()
        assert BLOOD in {e["value"] for e in tissue["elements"]}
        source = f'disease_from_cell_line:"{DIABETES}"'
        cell_line = client.get("/api/distribution", params={"field": "cell_line", "q": source, "limit": 1}).json()
        assert [e["value"] for e in cell_line["elements"]] == [K562]

    def test_self_exclusion_removes_a_related_term_clause_with_the_dimension_of_its_target_field(
        self, client: TestClient
    ) -> None:
        q = f'disease_from_cell_line:"{CANCER}" AND tissue_from_disease:"{LIVER}" AND library_strategy:RNA-Seq'
        self_exclude = {"q": q, "facetSelfExclude": "true"}
        without_disease = f'tissue_from_disease:"{LIVER}" AND library_strategy:RNA-Seq'
        without_tissue = f'disease_from_cell_line:"{CANCER}" AND library_strategy:RNA-Seq'
        for path, params, key, expected in (
            ("/api/distribution", {"field": "disease"}, "populationQ", without_disease),
            ("/api/distribution", {"field": "tissue"}, "populationQ", without_tissue),
            ("/api/distribution", {"field": "cell_line"}, "populationQ", q),
            ("/api/crosstab", {"row": "disease", "col": "tissue"}, "populationQ", "library_strategy:RNA-Seq"),
            ("/api/trend", {"field": "disease"}, "populationQ", without_disease),
            ("/api/trend", {"field": "disease"}, "totalPopulationQ", q),
            ("/api/terms", {"field": "tissue"}, "populationQ", without_tissue),
            ("/api/terms/children", {"field": "disease", "termId": CANCER}, "populationQ", without_disease),
            ("/api/projects", {}, "populationQ", q),
        ):
            assert client.get(path, params={**self_exclude, **params}).json()[key] == expected, (path, params)

    def test_crosstab_rows_and_columns_have_the_related_term_clauses_of_their_own_dimension(
        self, client: TestClient
    ) -> None:
        params = {
            "row": "disease",
            "col": "tissue",
            "rowElements": f"{CANCER},{DIABETES}",
            "colElements": f"{LIVER},{BLOOD}",
            "related": "tissue_from_cell_line_origin,disease_from_cell_line",
        }
        body = client.get("/api/crosstab", params=params).json()
        for row in body["rows"]:
            assert [c["field"] for c in row["clauses"]] == ["disease", "disease_from_cell_line"]
        for col in body["cols"]:
            assert [c["field"] for c in col["clauses"]] == ["tissue", "tissue_from_cell_line_origin"]
        cells = {(c["row"], c["col"]): c["count"] for c in body["cells"]}
        for (row, col), n in cells.items():
            q = (
                f'(disease:"{row}" OR disease_from_cell_line:"{row}") '
                f'AND (tissue:"{col}" OR tissue_from_cell_line_origin:"{col}")'
            )
            assert n == count(client, q), (row, col)
        plain = client.get("/api/crosstab", params={k: v for k, v in params.items() if k != "related"}).json()
        assert sum(cells.values()) > sum(c["count"] for c in plain["cells"])

    def test_trend_series_and_points_have_the_related_term_clauses_of_the_term(self, client: TestClient) -> None:
        params = {"field": "disease", "elements": CANCER, "related": "disease_from_cell_line"}
        body = client.get("/api/trend", params=params).json()
        series = body["series"][0]
        assert [c["field"] for c in series["clauses"]] == ["disease", "disease_from_cell_line"]
        point = next(p for p in series["points"] if p["count"] > 0)
        assert [c["field"] for c in point["clauses"]] == ["disease", "disease_from_cell_line", "date_published"]
        narrowed = client.post(
            "/api/dsl/select", json={"q": None, "clauses": point["clauses"], "mode": "narrow"}
        ).json()
        assert point["count"] == count(client, narrowed["dsl"])
        plain = client.get("/api/trend", params={"field": "disease", "elements": CANCER}).json()
        assert sum(p["count"] for p in series["points"]) > sum(p["count"] for p in plain["series"][0]["points"])

    def test_term_search_hits_have_the_related_term_clauses_of_the_request_or_of_q(self, client: TestClient) -> None:
        params: dict[str, Any] = {"field": "disease", "query": "cancer", "related": "disease_from_cell_line"}
        hits = client.get("/api/terms", params=params).json()["terms"]
        assert len(hits) > 1
        for hit in hits:
            term_id = hit["termId"]
            assert hit["clauses"] == [
                {"field": "disease", "value": term_id},
                {"field": "disease_from_cell_line", "value": term_id},
            ]
            either = count(client, f'disease:"{term_id}" OR disease_from_cell_line:"{term_id}"')
            assert (hit["count"], hit["relatedCount"]) == (either, either - count(client, f'disease:"{term_id}"'))
        q = f'disease:"{BREAST_CANCER}" OR disease_from_cell_line:"{BREAST_CANCER}"'
        named = client.get(
            "/api/terms", params={"field": "disease", "query": "cancer", "q": q, "facetSelfExclude": "true"}
        ).json()["terms"]
        by_term = {hit["termId"]: hit for hit in named}
        assert [c["field"] for c in by_term[BREAST_CANCER]["clauses"]] == ["disease", "disease_from_cell_line"]
        assert by_term[BREAST_CANCER]["relatedCount"] > 0
        assert by_term[CANCER]["clauses"] == [{"field": "disease", "value": CANCER}]
        assert by_term[CANCER]["relatedCount"] == 0

    def test_term_search_of_every_field_gives_each_hit_the_named_related_term_fields_of_its_own_field(
        self, client: TestClient
    ) -> None:
        params: dict[str, str | int] = {
            "query": "",
            "limit": 100,
            "related": "disease_from_cell_line,tissue_from_disease",
        }
        hits = client.get("/api/terms", params=params).json()["terms"]
        expected = {"disease": ["disease", "disease_from_cell_line"], "tissue": ["tissue", "tissue_from_disease"]}
        assert {"disease", "tissue", "cell_line"} <= {hit["field"] for hit in hits}
        for hit in hits:
            assert [c["field"] for c in hit["clauses"]] == expected.get(hit["field"], [hit["field"]])

    def test_child_terms_are_the_children_with_an_annotation_and_have_the_related_term_clauses_of_q(
        self, client: TestClient
    ) -> None:
        q = f'disease_from_cell_line:"{BREAST_CANCER}" OR disease:"{LUNG_ADENOCARCINOMA}"'
        params = {"field": "disease", "termId": CANCER, "q": q, "facetSelfExclude": "true"}
        children = {c["value"]: c for c in client.get("/api/terms/children", params=params).json()["children"]}
        assert set(children) == {BREAST_CANCER, LUNG_ADENOCARCINOMA}
        assert [c["field"] for c in children[BREAST_CANCER]["clauses"]] == ["disease", "disease_from_cell_line"]
        either = count(client, f'disease:"{BREAST_CANCER}" OR disease_from_cell_line:"{BREAST_CANCER}"')
        assert children[BREAST_CANCER]["count"] == either
        assert children[BREAST_CANCER]["relatedCount"] == either - count(client, f'disease:"{BREAST_CANCER}"') > 0
        assert children[LUNG_ADENOCARCINOMA]["clauses"] == [{"field": "disease", "value": LUNG_ADENOCARCINOMA}]


class TestErrors:
    @pytest.mark.parametrize(
        ("path", "params"),
        [
            ("/api/distribution", {"field": "disease_from_cell_line"}),
            ("/api/crosstab", {"row": "tissue_from_disease", "col": "disease"}),
            ("/api/crosstab", {"row": "disease", "col": "tissue_from_cell_line_origin"}),
            ("/api/trend", {"field": "disease_from_cell_line"}),
            ("/api/terms", {"field": "disease_from_cell_line"}),
            ("/api/terms/children", {"field": "disease_from_cell_line", "termId": CANCER}),
        ],
    )
    def test_a_related_term_field_cannot_be_a_dimension(
        self, client: TestClient, path: str, params: dict[str, str]
    ) -> None:
        response = client.get(path, params=params)
        assert response.status_code == 400
        body = response.json()
        assert body["type"] == PROBLEM_PREFIX + "invalid-dimension"
        assert "disease_from_cell_line" not in body["detail"].split(";", 1)[1]

    @pytest.mark.parametrize(
        ("path", "params"),
        [
            ("/api/distribution", {"field": "disease", "related": "tissue_from_disease"}),
            ("/api/distribution", {"field": "disease", "related": "disease_from_cell_line,tissue_from_disease"}),
            ("/api/distribution", {"field": "disease", "related": "disease"}),
            ("/api/distribution", {"field": "disease", "related": "disease_status"}),
            ("/api/distribution", {"field": "cell_line", "related": "disease_from_cell_line"}),
            ("/api/distribution", {"field": "library_strategy", "related": "disease_from_cell_line"}),
            ("/api/crosstab", {"row": "disease", "col": "cell_line", "related": "tissue_from_disease"}),
            ("/api/trend", {"field": "tissue", "related": "disease_from_cell_line"}),
            ("/api/trend", {"related": "disease_from_cell_line"}),
            ("/api/terms", {"field": "tissue", "related": "disease_from_cell_line"}),
            ("/api/terms", {"related": "library_strategy"}),
        ],
    )
    def test_related_with_a_field_that_is_not_a_related_term_field_of_a_dimension_is_an_invalid_dimension(
        self, client: TestClient, path: str, params: dict[str, str]
    ) -> None:
        response = client.get(path, params=params)
        assert response.status_code == 400
        assert response.json()["type"] == PROBLEM_PREFIX + "invalid-dimension"

    @pytest.mark.parametrize("path", ["/api/distribution", "/api/trend", "/api/terms"])
    def test_related_with_a_field_that_the_dataset_does_not_have_is_an_unknown_field(
        self, client: TestClient, path: str
    ) -> None:
        for name in ("nofield", "cell_type_from_cell_line", "Disease_from_cell_line"):
            response = client.get(path, params={"field": "disease", "related": f"disease_from_cell_line,{name}"})
            assert response.status_code == 400, name
            assert response.json()["type"] == PROBLEM_PREFIX + "unknown-field", name

    def test_related_with_a_field_name_over_the_length_limit_is_unprocessable(self, client: TestClient) -> None:
        response = client.get("/api/distribution", params={"field": "disease", "related": "x" * 257})
        assert response.status_code == 422
        assert "x" * 20 not in response.json()["detail"]
        at_limit = client.get("/api/distribution", params={"field": "disease", "related": "x" * 256})
        assert at_limit.json()["type"] == PROBLEM_PREFIX + "unknown-field"

    def test_an_empty_related_is_an_omitted_related_and_a_repeated_field_counts_once(self, client: TestClient) -> None:
        q = f'disease:"{CANCER}" OR disease_from_cell_line:"{CANCER}"'
        omitted = client.get("/api/distribution", params={"field": "disease", "q": q}).json()
        for empty in ("", ",", " , "):
            assert client.get("/api/distribution", params={"field": "disease", "q": q, "related": empty}).json() == (
                omitted
            )
        once = client.get("/api/distribution", params={"field": "disease", "related": "disease_from_cell_line"})
        twice = client.get(
            "/api/distribution",
            params={"field": "disease", "related": "disease_from_cell_line, disease_from_cell_line"},
        )
        assert twice.json() == once.json()

    def test_children_do_not_take_related(self, client: TestClient) -> None:
        params = {"field": "disease", "termId": CANCER, "related": "disease_from_cell_line"}
        assert client.get("/api/terms/children", params=params).status_code == 422
