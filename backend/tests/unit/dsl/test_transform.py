from __future__ import annotations

from bsllmner_viewer.dsl.ast import FreeText, clause, normalize, structurally_equal
from bsllmner_viewer.dsl.parser import parse
from bsllmner_viewer.dsl.serializer import serialize
from bsllmner_viewer.dsl.transform import (
    exclude_dimensions,
    named_values,
    narrow,
    replace_keywords,
    select_element,
    selected_clauses,
)

# The target field of each related term field: a clause on a related term field counts as a clause on its target field.
TARGETS = {
    "disease_from_cell_line": "disease",
    "tissue_from_cell_line_origin": "tissue",
    "tissue_from_disease": "tissue",
}


def _serialized(ast: object) -> str | None:
    return None if ast is None else serialize(ast)  # type: ignore[arg-type]


def test_exclude_dimensions_drops_conjuncts_only_on_the_dimension() -> None:
    ast = parse('library_strategy:ATAC-seq AND disease:"MONDO:1" AND NOT disease:"MONDO:2"')
    assert _serialized(exclude_dimensions(ast, ["disease"])) == "library_strategy:ATAC-seq"


def test_exclude_dimensions_keeps_mixed_conjuncts() -> None:
    ast = parse('(disease:"MONDO:1" OR tissue:"UBERON:1") AND library_strategy:ATAC-seq')
    assert _serialized(exclude_dimensions(ast, ["disease"])) == serialize(ast)
    assert _serialized(exclude_dimensions(ast, ["disease", "tissue"])) == "library_strategy:ATAC-seq"


def test_exclude_dimensions_returns_none_when_everything_is_removed() -> None:
    assert exclude_dimensions(parse('disease:"MONDO:1"'), ["disease"]) is None
    assert exclude_dimensions(None, ["disease"]) is None


def test_exclude_dimensions_treats_status_as_its_own_field() -> None:
    ast = parse('disease:"MONDO:1" AND disease_status:mapped')
    assert _serialized(exclude_dimensions(ast, ["disease"])) == "disease_status:mapped"


def test_select_element_joins_clauses_of_one_field_with_or_and_of_different_fields_with_and() -> None:
    ast = select_element(None, [clause("disease", "A")])
    ast = select_element(ast, [clause("library_strategy", "ATAC-seq")])
    ast = select_element(ast, [clause("disease", "B")])
    assert _serialized(ast) == "(disease:A OR disease:B) AND library_strategy:ATAC-seq"


def test_select_element_removes_a_present_clause() -> None:
    ast = parse("(disease:A OR disease:B) AND library_strategy:ATAC-seq")
    assert _serialized(select_element(ast, [clause("disease", "A")])) == "disease:B AND library_strategy:ATAC-seq"
    assert _serialized(select_element(parse("disease:A"), [clause("disease", "A")])) is None


def test_select_element_ignores_value_kind_when_matching() -> None:
    ast = parse('disease:"MONDO:1"')
    assert select_element(ast, [clause("disease", "MONDO:1", kind="word")]) is None


def test_select_element_does_not_merge_into_negated_or_nested_groups() -> None:
    ast = parse("NOT disease:A")
    assert _serialized(select_element(ast, [clause("disease", "B")])) == "NOT disease:A AND disease:B"
    ast = parse("(disease:A OR tissue:T)")
    assert _serialized(select_element(ast, [clause("disease", "B")])) == "(disease:A OR tissue:T) AND disease:B"


def test_select_element_with_two_clauses_adds_missing_and_removes_when_all_present() -> None:
    cell = [clause("cell_line", "CVCL:1"), clause("library_strategy", "ATAC-seq")]
    ast = select_element(parse('cell_line:"CVCL:1"'), cell)
    assert _serialized(ast) == 'cell_line:"CVCL:1" AND library_strategy:ATAC-seq'
    assert select_element(ast, cell) is None


def test_select_element_keeps_other_conjuncts_intact() -> None:
    ast = parse("title:x AND date_published:[2015-01-01 TO 2020-12-31]")
    out = select_element(ast, [clause("disease", "A")])
    assert out is not None
    assert structurally_equal(out, parse("title:x AND date_published:[2015-01-01 TO 2020-12-31] AND disease:A"))


def test_narrow_adds_every_clause_as_a_new_conjunct() -> None:
    cell = [clause("cell_line", "A"), clause("library_strategy", "RNA-Seq")]
    assert _serialized(narrow(None, cell)) == "cell_line:A AND library_strategy:RNA-Seq"
    assert _serialized(narrow(parse("title:x"), cell)) == "title:x AND cell_line:A AND library_strategy:RNA-Seq"


def test_narrow_does_not_join_a_clause_into_a_group_of_the_same_field() -> None:
    ast = parse("(cell_line:A OR cell_line:B) AND library_strategy:ChIP-Seq")
    out = narrow(ast, [clause("cell_line", "A"), clause("library_strategy", "RNA-Seq")])
    assert _serialized(out) == (
        "(cell_line:A OR cell_line:B) AND library_strategy:ChIP-Seq AND cell_line:A AND library_strategy:RNA-Seq"
    )


def test_narrow_does_not_repeat_a_clause_that_is_already_a_conjunct() -> None:
    ast = parse("cell_line:A AND library_strategy:RNA-Seq")
    assert _serialized(
        narrow(ast, [clause("cell_line", "A", kind="phrase"), clause("library_strategy", "RNA-Seq")])
    ) == _serialized(ast)
    assert (
        _serialized(narrow(parse("NOT cell_line:A"), [clause("cell_line", "A")])) == "NOT cell_line:A AND cell_line:A"
    )


def test_narrow_without_clauses_returns_the_condition() -> None:
    assert narrow(None, []) is None
    assert _serialized(narrow(parse("title:x"), [])) == "title:x"


def test_named_values_reads_top_level_clauses_and_disjunctions_of_the_field() -> None:
    ast = parse('(disease:"MONDO:1" OR disease:"MONDO:2") AND library_strategy:ATAC-seq AND disease:"MONDO:3"')
    assert named_values(ast, "disease") == ["MONDO:1", "MONDO:2", "MONDO:3"]
    assert named_values(ast, "library_strategy") == ["ATAC-seq"]
    assert named_values(ast, "tissue") == []
    assert named_values(None, "disease") == []


def test_named_values_ignores_negated_mixed_and_nested_clauses() -> None:
    assert named_values(parse('NOT disease:"MONDO:1"'), "disease") == []
    assert named_values(parse('disease:"MONDO:1" OR tissue:"UBERON:1"'), "disease") == []
    assert named_values(parse('(disease:"MONDO:1" AND title:x) OR title:y'), "disease") == []
    assert named_values(parse('title:x AND (disease:"MONDO:1" OR NOT disease:"MONDO:2")'), "disease") == []


def test_named_values_ignores_ranges_and_repeated_values() -> None:
    assert named_values(parse("date_published:[2015-01-01 TO 2020-12-31]"), "date_published") == []
    assert named_values(parse('disease:"MONDO:1" AND disease:"MONDO:1"'), "disease") == ["MONDO:1"]


def test_replace_keywords_keeps_non_keyword_conjuncts_and_adds_the_new_ones_last() -> None:
    ast = parse('hypoxia AND disease:"MONDO:1" AND NOT liver AND library_strategy:ATAC-seq')
    out = replace_keywords(ast, [FreeText("breast cancer"), FreeText("cell line", True)])
    assert (
        _serialized(out)
        == 'disease:"MONDO:1" AND NOT liver AND library_strategy:ATAC-seq AND breast cancer AND "cell line"'
    )


def test_replace_keywords_replaces_every_old_top_level_keyword() -> None:
    assert _serialized(replace_keywords(parse('a AND "b c" AND d'), [FreeText("x")])) == "x"
    assert _serialized(replace_keywords(parse("a b"), [FreeText("x"), FreeText("y", True)])) == 'x AND "y"'


def test_replace_keywords_with_an_empty_list_removes_the_keywords() -> None:
    assert _serialized(replace_keywords(parse("a AND disease:x AND b"), [])) == "disease:x"
    assert replace_keywords(parse("a AND b"), []) is None
    assert replace_keywords(None, []) is None


def test_replace_keywords_on_no_condition_gives_the_keywords() -> None:
    assert _serialized(replace_keywords(None, [FreeText("a")])) == "a"
    assert _serialized(replace_keywords(None, [FreeText("a"), FreeText("b c", True)])) == 'a AND "b c"'


def test_replace_keywords_does_not_touch_nested_keywords() -> None:
    ast = normalize(parse("(a OR disease:x) AND NOT b AND (c AND d) AND e"))
    out = replace_keywords(ast, [FreeText("z")])
    assert _serialized(out) == "(a OR disease:x) AND NOT b AND z"


def test_replace_keywords_replaces_keywords_of_a_nested_and_group_once_normalized() -> None:
    ast = normalize(parse("a AND (b AND disease:x)"))
    assert _serialized(replace_keywords(ast, [FreeText("z")])) == "disease:x AND z"


def test_replace_keywords_on_a_condition_that_is_an_or_of_keywords_adds_the_new_ones_with_and() -> None:
    out = replace_keywords(parse("a OR b"), [FreeText("z")])
    assert _serialized(out) == "(a OR b) AND z"
    assert structurally_equal(parse(_serialized(out) or ""), out)  # type: ignore[arg-type]


def test_exclude_dimensions_keeps_a_keyword_conjunct() -> None:
    ast = parse('hypoxia AND disease:"MONDO:1"')
    assert _serialized(exclude_dimensions(ast, ["disease"])) == "hypoxia"


def test_exclude_dimensions_keeps_a_conjunct_that_mixes_a_keyword_and_a_clause_of_the_dimension() -> None:
    ast = parse('(hypoxia OR disease:"MONDO:1") AND library_strategy:ATAC-seq')
    assert _serialized(exclude_dimensions(ast, ["disease"])) == serialize(ast)
    negated = parse('NOT (hypoxia AND disease:"MONDO:1")')
    assert _serialized(exclude_dimensions(negated, ["disease"])) == serialize(negated)


def test_select_element_ignores_keywords_when_joining_clauses() -> None:
    ast = parse("hypoxia AND disease:A")
    assert _serialized(select_element(ast, [clause("disease", "B")])) == "hypoxia AND (disease:A OR disease:B)"
    assert _serialized(select_element(ast, [clause("disease", "A")])) == "hypoxia"


def test_narrow_adds_a_clause_that_is_only_inside_a_group_with_a_keyword() -> None:
    assert _serialized(narrow(parse("a OR disease:A"), [clause("disease", "A")])) == "(a OR disease:A) AND disease:A"


def test_select_element_removes_a_clause_from_a_later_group_of_the_same_field() -> None:
    ast = parse('disease:"MONDO:0007254" AND disease:"MONDO:0005148"')
    assert _serialized(select_element(ast, [clause("disease", "MONDO:0005148")])) == 'disease:"MONDO:0007254"'
    assert _serialized(select_element(ast, [clause("disease", "MONDO:0007254")])) == 'disease:"MONDO:0005148"'


def test_select_element_removes_a_clause_from_the_second_or_group_of_a_field() -> None:
    ast = parse("(disease:A OR disease:B) AND tissue:T AND (disease:C OR disease:D)")
    assert (
        _serialized(select_element(ast, [clause("disease", "D")]))
        == "(disease:A OR disease:B) AND tissue:T AND disease:C"
    )


def test_narrow_joins_two_clauses_of_one_field_with_or() -> None:
    out = narrow(parse("title:x"), [clause("disease", "A"), clause("disease", "B"), clause("disease", "A")])
    assert _serialized(out) == "title:x AND (disease:A OR disease:B)"


def test_exclude_dimensions_removes_a_related_term_clause_with_the_clauses_on_its_target_field() -> None:
    ast = parse("(disease:A OR disease_from_cell_line:A) AND disease_from_cell_line:B AND library_strategy:ATAC-seq")
    assert _serialized(exclude_dimensions(ast, ["disease"], TARGETS)) == "library_strategy:ATAC-seq"
    assert _serialized(exclude_dimensions(ast, ["cell_line"], TARGETS)) == serialize(ast)
    assert _serialized(exclude_dimensions(ast, ["tissue"], TARGETS)) == serialize(ast)


def test_exclude_dimensions_keeps_a_conjunct_with_related_term_clauses_of_two_target_fields() -> None:
    ast = parse("(disease_from_cell_line:A OR tissue_from_cell_line_origin:T) AND NOT tissue_from_disease:T")
    assert _serialized(exclude_dimensions(ast, ["disease"], TARGETS)) == serialize(ast)
    assert _serialized(exclude_dimensions(ast, ["tissue"], TARGETS)) == (
        "disease_from_cell_line:A OR tissue_from_cell_line_origin:T"
    )
    assert exclude_dimensions(ast, ["disease", "tissue"], TARGETS) is None


def test_exclude_dimensions_without_the_target_fields_treats_a_related_term_field_as_its_own_field() -> None:
    ast = parse("(disease:A OR disease_from_cell_line:A) AND library_strategy:ATAC-seq")
    assert _serialized(exclude_dimensions(ast, ["disease"])) == serialize(ast)


def test_select_element_joins_a_related_term_clause_with_or_to_the_clauses_on_its_target_field() -> None:
    ast = select_element(None, [clause("disease", "A")], TARGETS)
    ast = select_element(ast, [clause("library_strategy", "ATAC-seq")], TARGETS)
    ast = select_element(ast, [clause("disease", "B")], TARGETS)
    ast = select_element(ast, [clause("disease_from_cell_line", "A")], TARGETS)
    assert _serialized(ast) == "(disease:A OR disease:B OR disease_from_cell_line:A) AND library_strategy:ATAC-seq"
    ast = select_element(ast, [clause("disease_from_cell_line", "A")], TARGETS)
    assert _serialized(ast) == "(disease:A OR disease:B) AND library_strategy:ATAC-seq"


def test_select_element_joins_a_clause_on_the_target_field_to_a_related_term_clause() -> None:
    ast = parse("disease_from_cell_line:A AND tissue_from_disease:T")
    assert _serialized(select_element(ast, [clause("disease", "B")], TARGETS)) == (
        "(disease_from_cell_line:A OR disease:B) AND tissue_from_disease:T"
    )
    assert _serialized(select_element(ast, [clause("tissue_from_cell_line_origin", "T")], TARGETS)) == (
        "disease_from_cell_line:A AND (tissue_from_disease:T OR tissue_from_cell_line_origin:T)"
    )


def test_select_element_does_not_join_a_related_term_clause_to_the_clauses_on_its_source_field() -> None:
    ast = select_element(parse("cell_line:C"), [clause("disease_from_cell_line", "A")], TARGETS)
    assert _serialized(ast) == "cell_line:C AND disease_from_cell_line:A"


def test_select_element_of_a_term_with_its_related_term_clauses_adds_the_missing_and_removes_all_when_present() -> None:
    element = [clause("disease", "A"), clause("disease_from_cell_line", "A")]
    ast = parse("(disease:A OR disease:B) AND library_strategy:ATAC-seq")
    both = select_element(ast, element, TARGETS)
    assert _serialized(both) == "(disease:A OR disease:B OR disease_from_cell_line:A) AND library_strategy:ATAC-seq"
    assert _serialized(select_element(both, element, TARGETS)) == "disease:B AND library_strategy:ATAC-seq"
    assert select_element(parse("disease:A OR disease_from_cell_line:A"), element, TARGETS) is None


def test_select_element_removes_only_the_related_term_clause_of_the_same_field_and_term() -> None:
    ast = parse("disease:A OR disease_from_cell_line:A OR disease_from_cell_line:B")
    assert _serialized(select_element(ast, [clause("disease_from_cell_line", "B")], TARGETS)) == (
        "disease:A OR disease_from_cell_line:A"
    )
    assert _serialized(select_element(ast, [clause("disease", "A")], TARGETS)) == (
        "disease_from_cell_line:A OR disease_from_cell_line:B"
    )


def test_selected_clauses_include_the_related_term_clauses_of_a_group_only_with_the_target_fields() -> None:
    ast = parse("(disease:A OR disease_from_cell_line:A) AND NOT disease_from_cell_line:B AND tissue_from_disease:T")
    assert [(c.field, c.value) for c in selected_clauses(ast, TARGETS)] == [
        ("disease", "A"),
        ("disease_from_cell_line", "A"),
        ("tissue_from_disease", "T"),
    ]
    assert [(c.field, c.value) for c in selected_clauses(ast)] == [("tissue_from_disease", "T")]


def test_selected_clauses_leave_out_a_group_with_related_term_clauses_of_two_target_fields() -> None:
    ast = parse("disease_from_cell_line:A OR tissue_from_disease:T")
    assert selected_clauses(ast, TARGETS) == []


def test_narrow_joins_the_clauses_of_one_dimension_with_or_and_adds_the_dimensions_with_and() -> None:
    cell = [clause("disease", "A"), clause("disease_from_cell_line", "A"), clause("library_strategy", "RNA-Seq")]
    assert _serialized(narrow(parse("library_strategy:ChIP-Seq"), cell, TARGETS)) == (
        "library_strategy:ChIP-Seq AND (disease:A OR disease_from_cell_line:A) AND library_strategy:RNA-Seq"
    )
    assert _serialized(narrow(None, cell[:2], TARGETS)) == "disease:A OR disease_from_cell_line:A"


def test_narrow_does_not_repeat_the_alternatives_of_a_dimension_that_are_already_a_conjunct_in_any_order() -> None:
    cell = [clause("disease", "A"), clause("disease_from_cell_line", "A")]
    ast = parse("(disease_from_cell_line:A OR disease:A) AND library_strategy:RNA-Seq")
    assert _serialized(narrow(ast, cell, TARGETS)) == _serialized(ast)
    wider = parse("disease:A OR disease_from_cell_line:A OR disease:B")
    assert _serialized(narrow(wider, cell, TARGETS)) == (
        "(disease:A OR disease_from_cell_line:A OR disease:B) AND (disease:A OR disease_from_cell_line:A)"
    )
    assert _serialized(narrow(parse("disease:A"), cell, TARGETS)) == (
        "disease:A AND (disease:A OR disease_from_cell_line:A)"
    )


def test_named_values_of_a_dimension_include_the_values_of_its_related_term_clauses() -> None:
    ast = parse(
        '(disease:"MONDO:1" OR disease_from_cell_line:"MONDO:2") AND disease_from_cell_line:"MONDO:3" '
        'AND tissue_from_disease:"UBERON:1" AND NOT disease_from_cell_line:"MONDO:4"'
    )
    assert named_values(ast, "disease", TARGETS) == ["MONDO:1", "MONDO:2", "MONDO:3"]
    assert named_values(ast, "tissue", TARGETS) == ["UBERON:1"]
    assert named_values(ast, "cell_line", TARGETS) == []
    assert named_values(ast, "disease_from_cell_line", TARGETS) == []
    assert named_values(ast, "disease") == []
