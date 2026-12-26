from __future__ import annotations

import duckdb
import pytest

from bsllmner_viewer.dsl.ast import FreeText, Node, not_
from bsllmner_viewer.dsl.compile import compile_condition
from bsllmner_viewer.dsl.errors import DslError, ErrorType
from bsllmner_viewer.dsl.fields import FieldSet, RelatedTermFieldSpec
from bsllmner_viewer.dsl.parser import parse

FIELDS = FieldSet(("disease",))


def test_compile_none_is_true() -> None:
    assert compile_condition(None, FIELDS).sql == "TRUE"


def test_compile_term_uses_closure_semi_join() -> None:
    pred = compile_condition(parse('disease:"MONDO:1"'), FIELDS)
    assert "annotation_closure" in pred.sql
    assert pred.params == ["disease", "MONDO:1"]


def test_compile_status_group_expands_to_statuses() -> None:
    pred = compile_condition(parse("disease_status:unmapped"), FIELDS)
    assert pred.params == ["disease", "unmapped_no_candidate", "unmapped_rejected"]


def test_compile_boolean_structure_and_parameter_order() -> None:
    pred = compile_condition(parse("NOT organism_id:9606 AND (library_strategy:a OR disease:b)"), FIELDS)
    term = "pn.biosample IN (SELECT biosample FROM annotation_closure WHERE field = ? AND ancestor = ?)"
    assert (
        pred.sql
        == f"(NOT (COALESCE(pn.organism_id = ?, FALSE)) AND (COALESCE(pn.library_strategy = ?, FALSE) OR {term}))"
    )
    assert pred.params == [9606, "a", "disease", "b"]


def test_compile_date_range_and_bioproject() -> None:
    pred = compile_condition(parse("date_published:[2015-01-01 TO 2020-12-31] AND bioproject:PRJNA1"), FIELDS)
    assert pred.params == ["2015-01-01", "2020-12-31", "PRJNA1"]


_TEXT = "pn.biosample IN (SELECT biosample FROM searchable_text WHERE {})"


def test_compile_keyword_matches_the_searchable_text_with_like_patterns() -> None:
    pred = compile_condition(parse("hypoxia"), FIELDS)
    assert pred.sql == "(" + _TEXT.format("(text LIKE ?)") + ")"
    assert pred.params == ["% hypoxia%"]


def test_compile_keyword_requires_every_word() -> None:
    pred = compile_condition(parse("breast cancer"), FIELDS)
    assert pred.sql == "(" + _TEXT.format("(text LIKE ?) AND (text LIKE ?)") + ")"
    assert pred.params == ["% breast %", "% cancer%"]


def test_compile_keyword_word_with_symbols_accepts_either_form() -> None:
    pred = compile_condition(parse("IL-4"), FIELDS)
    assert pred.sql == "(" + _TEXT.format("(text LIKE ? OR text LIKE ?)") + ")"
    assert pred.params == ["% il 4 %", "% il4 %"]


def test_compile_keyword_phrase_is_one_pattern() -> None:
    pred = compile_condition(parse('"breast cancer"'), FIELDS)
    assert pred.params == ["% breast cancer %"]


@pytest.mark.parametrize(
    ("word", "sql"),
    [
        ("SAMN1", "pn.biosample = ?"),
        ("srx1", "pn.experiment = ?"),
        ("err1", "pn.experiment IN (SELECT experiment FROM sra_run WHERE accession = ?)"),
        ("PRJNA1", "pn.biosample IN (SELECT biosample FROM biosample_bioproject WHERE bioproject = ?)"),
    ],
)
def test_compile_keyword_accession_word_is_compared_with_the_accession_in_upper_case(word: str, sql: str) -> None:
    pred = compile_condition(parse(word), FIELDS)
    assert pred.sql == f"({sql})"
    assert pred.params == [word.upper()]


def test_compile_keyword_accession_and_text_words_are_both_required() -> None:
    pred = compile_condition(parse("liver SAMN1"), FIELDS)
    assert pred.sql == "(pn.biosample = ? AND " + _TEXT.format("(text LIKE ?)") + ")"
    assert pred.params == ["SAMN1", "% liver %"]


def test_compile_keyword_under_not_and_or_keeps_the_parameter_order() -> None:
    pred = compile_condition(parse("NOT ab OR organism_id:9606 AND bc"), FIELDS)
    assert pred.sql.count("?") == len(pred.params)
    assert pred.params == ["% ab%", 9606, "% bc%"]
    assert pred.sql.startswith("(NOT (")


def test_compile_keyword_without_a_letter_or_a_digit_raises_invalid_value() -> None:
    for node in (FreeText("--"), FreeText("", is_phrase=True)):
        with pytest.raises(DslError) as info:
            compile_condition(node, FIELDS)
        assert info.value.type is ErrorType.invalid_value


@pytest.mark.parametrize(
    "dsl",
    [
        "organism_id:9606",
        "library_strategy:RNA-Seq",
        "date_published:2020-01-01",
        "date_published:[2020-01-01 TO 2021-12-31]",
    ],
)
def test_compile_clause_on_a_column_that_can_be_null_and_its_negation_cover_the_population(dsl: str) -> None:
    con = duckdb.connect()
    con.execute(
        "CREATE TABLE population "
        "(biosample VARCHAR, organism_id INTEGER, library_strategy VARCHAR, date_published DATE)"
    )
    con.execute(
        "INSERT INTO population VALUES ('a', 9606, 'RNA-Seq', '2020-01-01'), ('b', 10090, 'ATAC-seq', '2022-05-05'), "
        "('c', NULL, NULL, NULL)"
    )

    def total(ast: Node) -> int:
        pred = compile_condition(ast, FIELDS)
        row = con.execute(f"SELECT count(*) FROM population pn WHERE {pred.sql}", pred.params).fetchone()
        assert row is not None
        return int(row[0])

    ast = parse(dsl)
    assert total(ast) + total(not_(ast)) == 3
    assert total(ast) == 1


def test_compile_keyword_tables_reads_the_keyword_from_a_temp_table_and_moves_the_parameters_to_it() -> None:
    pred = compile_condition(parse("breast cancer"), FIELDS, keyword_tables=True)
    (table,) = pred.tables
    assert table.name.startswith("keyword_")
    assert table.sql == "SELECT biosample FROM searchable_text WHERE " + "(text LIKE ?) AND (text LIKE ?)"
    assert table.params == ("% breast %", "% cancer%")
    assert pred.sql == f"(pn.biosample IN (SELECT biosample FROM {table.name}))"
    assert pred.params == []


def test_compile_keyword_tables_names_a_keyword_by_its_text() -> None:
    a = compile_condition(parse("liver"), FIELDS, keyword_tables=True).tables[0]
    b = compile_condition(parse("liver"), FIELDS, keyword_tables=True).tables[0]
    c = compile_condition(parse("lung"), FIELDS, keyword_tables=True).tables[0]
    assert a == b
    assert a.name != c.name


def test_compile_keyword_tables_makes_one_table_for_a_repeated_keyword() -> None:
    pred = compile_condition(parse("liver AND organism_id:9606 OR NOT liver"), FIELDS, keyword_tables=True)
    assert len(pred.tables) == 1
    assert pred.sql.count(pred.tables[0].name) == 2
    assert pred.params == [9606]


def test_compile_keyword_tables_makes_a_table_for_each_different_keyword() -> None:
    pred = compile_condition(parse("liver OR lung"), FIELDS, keyword_tables=True)
    assert len({t.name for t in pred.tables}) == 2


def test_compile_keyword_tables_keeps_the_accession_word_in_the_predicate() -> None:
    pred = compile_condition(parse("liver SAMN1"), FIELDS, keyword_tables=True)
    (table,) = pred.tables
    assert pred.sql == f"(pn.biosample = ? AND pn.biosample IN (SELECT biosample FROM {table.name}))"
    assert pred.params == ["SAMN1"]
    assert compile_condition(parse("SAMN1"), FIELDS, keyword_tables=True).tables == []


def test_compile_keyword_tables_without_a_keyword_has_no_table() -> None:
    assert compile_condition(parse("organism_id:9606"), FIELDS, keyword_tables=True).tables == []
    assert compile_condition(None, FIELDS, keyword_tables=True).tables == []
    assert compile_condition(parse("liver"), FIELDS).tables == []


RELATED_FIELDS = FieldSet(
    ("cell_line", "disease", "tissue"),
    related_term_fields=[
        RelatedTermFieldSpec("disease_from_cell_line", "cell_line", "disease"),
        RelatedTermFieldSpec("tissue_from_cell_line_origin", "cell_line", "tissue"),
    ],
)


def test_compile_related_term_names_the_related_term_field_and_the_term() -> None:
    pred = compile_condition(parse('disease_from_cell_line:"MONDO:1"'), RELATED_FIELDS)
    assert "related_term" in pred.sql
    assert "annotation" not in pred.sql
    assert pred.params == ["disease_from_cell_line", "MONDO:1"]


@pytest.mark.parametrize(
    ("dsl", "expected"),
    [
        ('disease_from_cell_line:"MONDO:1"', {"a", "b"}),
        ('disease_from_cell_line:"MONDO:2"', {"a"}),
        ('disease_from_cell_line:"MONDO:3"', {"b"}),
        ('disease_from_cell_line:"MONDO:4"', set()),
        ('disease_from_cell_line:"MONDO:9"', set()),
        ('tissue_from_cell_line_origin:"MONDO:2"', {"c"}),
        ('disease_from_cell_line:"MONDO:2" OR disease:"MONDO:4"', {"a", "d"}),
    ],
)
def test_compile_related_term_matches_a_related_term_of_the_field_that_is_the_term_or_a_descendant_and_no_annotation(
    dsl: str, expected: set[str]
) -> None:
    con = duckdb.connect()
    con.execute("CREATE TABLE population (biosample VARCHAR)")
    con.execute("INSERT INTO population VALUES ('a'), ('b'), ('c'), ('d')")
    con.execute("CREATE TABLE related_term (biosample VARCHAR, field VARCHAR, term_id VARCHAR, source_term_id VARCHAR)")
    con.execute(
        "INSERT INTO related_term VALUES ('a', 'disease_from_cell_line', 'MONDO:2', 'CVCL:1'), "
        "('b', 'disease_from_cell_line', 'MONDO:3', 'CVCL:2'), "
        "('c', 'tissue_from_cell_line_origin', 'MONDO:2', 'CVCL:1')"
    )
    con.execute("CREATE TABLE term_closure (ancestor VARCHAR, descendant VARCHAR, depth INTEGER)")
    con.execute(
        "INSERT INTO term_closure VALUES ('MONDO:1', 'MONDO:1', 0), ('MONDO:2', 'MONDO:2', 0), "
        "('MONDO:3', 'MONDO:3', 0), ('MONDO:4', 'MONDO:4', 0), ('MONDO:1', 'MONDO:2', 1), ('MONDO:1', 'MONDO:3', 1), "
        "('MONDO:2', 'MONDO:4', 1), ('MONDO:1', 'MONDO:4', 2)"
    )
    # `d` has MONDO:4 only as an annotation term, which a clause on a related term field does not read.
    con.execute("CREATE TABLE annotation_closure (biosample VARCHAR, field VARCHAR, ancestor VARCHAR)")
    con.execute(
        "INSERT INTO annotation_closure VALUES ('d', 'disease', 'MONDO:4'), ('d', 'disease', 'MONDO:2'), "
        "('d', 'disease', 'MONDO:1')"
    )

    def matched(ast: Node) -> set[str]:
        pred = compile_condition(ast, RELATED_FIELDS)
        rows = con.execute(f"SELECT pn.biosample FROM population pn WHERE {pred.sql}", pred.params).fetchall()
        return {str(row[0]) for row in rows}

    ast = parse(dsl)
    assert matched(ast) == expected
    assert matched(not_(ast)) == {"a", "b", "c", "d"} - expected
