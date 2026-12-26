from __future__ import annotations

import pytest

from bsllmner_viewer.dsl.fields import FieldSet, RelatedTermFieldSpec

RELATED = [
    RelatedTermFieldSpec("disease_from_cell_line", "cell_line", "disease"),
    RelatedTermFieldSpec("tissue_from_cell_line_origin", "cell_line", "tissue"),
    RelatedTermFieldSpec("tissue_from_disease", "disease", "tissue"),
]
FIELDS = FieldSet(("cell_line", "disease", "tissue"), related_term_fields=RELATED)


def test_field_set_has_a_related_term_field_with_its_source_field_and_its_target_field() -> None:
    field = FIELDS.get("tissue_from_disease")
    assert field is not None
    assert (field.kind, field.source_field, field.target_field) == ("related_term", "disease", "tissue")
    assert field.operators == ("eq",)
    assert "tissue_from_disease" in FIELDS


def test_field_set_lists_the_related_term_fields_after_the_annotation_fields_and_before_the_fixed_fields() -> None:
    assert FIELDS.names() == (
        "cell_line",
        "cell_line_status",
        "disease",
        "disease_status",
        "tissue",
        "tissue_status",
        "disease_from_cell_line",
        "tissue_from_cell_line_origin",
        "tissue_from_disease",
        "library_strategy",
        "organism_id",
        "date_published",
        "bioproject",
    )


def test_field_set_gives_the_related_term_fields_of_a_target_field_in_the_order_of_the_dataset() -> None:
    assert [f.name for f in FIELDS.related_term_fields()] == [spec.name for spec in RELATED]
    assert [f.name for f in FIELDS.related_term_fields("tissue")] == [
        "tissue_from_cell_line_origin",
        "tissue_from_disease",
    ]
    assert FIELDS.related_term_fields("cell_line") == ()
    assert FIELDS.related_term_fields("library_strategy") == ()


def test_field_set_maps_only_the_related_term_fields_to_their_target_fields() -> None:
    assert dict(FIELDS.targets) == {
        "disease_from_cell_line": "disease",
        "tissue_from_cell_line_origin": "tissue",
        "tissue_from_disease": "tissue",
    }
    assert dict(FieldSet(("disease",)).targets) == {}


def test_field_set_without_related_term_fields_has_no_field_of_that_kind() -> None:
    fields = FieldSet(("cell_line", "disease"))
    assert fields.get("disease_from_cell_line") is None
    assert fields.related_term_fields() == ()


@pytest.mark.parametrize(
    "spec",
    [
        RelatedTermFieldSpec("disease", "cell_line", "disease"),
        RelatedTermFieldSpec("disease_status", "cell_line", "disease"),
        RelatedTermFieldSpec("bioproject", "cell_line", "disease"),
        RelatedTermFieldSpec("disease_from_cell_line", "cell_type", "disease"),
        RelatedTermFieldSpec("disease_from_cell_line", "cell_line", "cell_type"),
        RelatedTermFieldSpec("disease_from_cell_line", "cell_line", "disease_status"),
    ],
)
def test_field_set_rejects_a_related_term_field_with_a_taken_name_or_a_field_that_is_not_an_annotation_field(
    spec: RelatedTermFieldSpec,
) -> None:
    with pytest.raises(ValueError, match=spec.name):
        FieldSet(("cell_line", "disease"), related_term_fields=[spec])


def test_field_set_rejects_two_related_term_fields_with_the_same_name() -> None:
    twice = [RelatedTermFieldSpec("disease_from_cell_line", "cell_line", "disease")] * 2
    with pytest.raises(ValueError, match="disease_from_cell_line"):
        FieldSet(("cell_line", "disease"), related_term_fields=twice)
