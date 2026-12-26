from __future__ import annotations

from hypothesis import assume, given, settings
from hypothesis import strategies as st

from bsllmner_viewer.dsl.ast import BoolOp, FieldClause, Node, leaves, normalize, structurally_equal
from bsllmner_viewer.dsl.transform import (
    conjuncts,
    contains_clause,
    exclude_dimensions,
    from_conjuncts,
    named_values,
    narrow,
    remove_clause,
    select_element,
    selected_clauses,
)
from tests.strategies import TARGETS, asts, clauses, flat_asts, related_term_clauses


def _dimension(clause: FieldClause) -> str:
    """The field that a clause counts as a clause of: the target field of a related term field."""
    return TARGETS.get(clause.field, clause.field)


def _key(clause: FieldClause) -> tuple[str, str]:
    return (clause.field, str(clause.value))


@settings(max_examples=300)
@given(flat_asts, clauses)
def test_selecting_twice_restores_the_clauses_of_the_condition(ast: Node | None, clause: FieldClause) -> None:
    once = select_element(ast, [clause], TARGETS)
    twice = select_element(once, [clause], TARGETS)
    assert _clause_set(twice) == _clause_set(ast)


@settings(max_examples=300)
@given(flat_asts, clauses)
def test_selecting_adds_or_removes_exactly_that_clause(ast: Node | None, clause: FieldClause) -> None:
    before = _clause_set(ast)
    after = _clause_set(select_element(ast, [clause], TARGETS))
    if contains_clause(ast, clause, TARGETS):
        assert after == before - {_key(clause)}
    else:
        assert after == before | {_key(clause)}


@settings(max_examples=300)
@given(flat_asts, clauses)
def test_clauses_of_one_dimension_share_one_top_level_group(ast: Node | None, clause: FieldClause) -> None:
    out = select_element(ast, [clause], TARGETS)
    groups = [c for c in conjuncts(out) if any(_dimension(leaf) == _dimension(clause) for leaf in leaves(c))]
    assert len(groups) <= 1


@settings(max_examples=300)
@given(flat_asts, related_term_clauses)
def test_a_related_term_clause_is_selected_into_the_group_of_its_target_field(
    ast: Node | None, clause: FieldClause
) -> None:
    # No generated clause has this term, so the clause on the target field is not in the condition yet.
    on_target = FieldClause(TARGETS[clause.field], "phrase", "X:1")
    with_target = select_element(remove_clause(ast, clause, TARGETS), [on_target], TARGETS)
    assert contains_clause(with_target, on_target, TARGETS)
    out = select_element(with_target, [clause], TARGETS)
    holders = [c for c in conjuncts(out) if _key(clause) in {_key(leaf) for leaf in leaves(c)}]
    assert len(holders) == 1
    assert _key(on_target) in {_key(leaf) for leaf in leaves(holders[0])}


@settings(max_examples=200)
@given(flat_asts, clauses)
def test_excluding_a_dimension_leaves_no_clause_on_it_alone(ast: Node | None, clause: FieldClause) -> None:
    out = exclude_dimensions(select_element(ast, [clause], TARGETS), [_dimension(clause)], TARGETS)
    for conj in conjuncts(out):
        dimensions = {_dimension(leaf) for leaf in leaves(conj)}
        assert dimensions != {_dimension(clause)}


@settings(max_examples=200)
@given(st.one_of(st.none(), asts), clauses)
def test_excluding_a_dimension_keeps_the_conjuncts_that_have_a_clause_on_another_dimension_or_a_keyword(
    ast: Node | None, clause: FieldClause
) -> None:
    base = None if ast is None else normalize(ast)
    kept = conjuncts(exclude_dimensions(base, [_dimension(clause)], TARGETS))
    expected = [
        conj
        for conj in conjuncts(base)
        if len(leaves(conj)) < _leaf_count(conj) or any(_dimension(leaf) != _dimension(clause) for leaf in leaves(conj))
    ]
    assert len(kept) == len(expected)
    assert all(structurally_equal(a, b) for a, b in zip(kept, expected, strict=True))


def _leaf_count(node: Node) -> int:
    """The number of clauses and keywords of a tree."""
    return sum(_leaf_count(child) for child in node.children) if isinstance(node, BoolOp) else 1


@settings(max_examples=300)
@given(st.one_of(st.none(), asts), st.lists(clauses, max_size=4))
def test_narrowing_keeps_every_conjunct_and_adds_the_clauses_of_each_dimension_as_one_conjunct(
    ast: Node | None, added: list[FieldClause]
) -> None:
    out = conjuncts(narrow(ast, added, TARGETS))
    before = conjuncts(ast)
    assert all(structurally_equal(a, b) for a, b in zip(out, before, strict=False))
    groups: dict[str, set[tuple[str, str]]] = {}
    for clause in added:
        groups.setdefault(_dimension(clause), set()).add(_key(clause))
    for group in groups.values():
        holders = [c for c in out if {_key(leaf) for leaf in leaves(c)} == group and _is_alternatives(c)]
        assert holders, group
    assert len(out) <= len(before) + len(groups)


def _is_alternatives(node: Node) -> bool:
    """Whether a node is a clause, or an OR of clauses."""
    if isinstance(node, FieldClause):
        return True
    return isinstance(node, BoolOp) and node.op == "OR" and all(isinstance(c, FieldClause) for c in node.children)


@settings(max_examples=300)
@given(st.one_of(st.none(), asts), st.lists(clauses, max_size=4))
def test_narrowing_twice_equals_narrowing_once(ast: Node | None, added: list[FieldClause]) -> None:
    once = narrow(ast, added, TARGETS)
    twice = narrow(once, added, TARGETS)
    assert (once is None) == (twice is None)
    if once is not None:
        assert twice is not None
        assert structurally_equal(twice, once)


@settings(max_examples=300)
@given(flat_asts, clauses)
def test_a_selected_word_or_phrase_clause_is_a_named_value_of_its_dimension(
    ast: Node | None, clause: FieldClause
) -> None:
    out = select_element(ast, [clause], TARGETS)
    named = named_values(out, _dimension(clause), TARGETS)
    if contains_clause(out, clause, TARGETS) and clause.value_kind in ("word", "phrase"):
        assert clause.value in named


@settings(max_examples=200)
@given(st.one_of(st.none(), asts), clauses)
def test_excluding_a_dimension_removes_every_named_value_of_it(ast: Node | None, clause: FieldClause) -> None:
    combined = from_conjuncts([*conjuncts(ast), clause])
    assert combined is not None
    dimension = _dimension(clause)
    assert named_values(exclude_dimensions(normalize(combined), [dimension], TARGETS), dimension, TARGETS) == []


def _keys(ast: Node | None) -> set[tuple[str, str]]:
    return {_key(c) for c in selected_clauses(ast, TARGETS)}


@settings(max_examples=300)
@given(st.one_of(st.none(), asts), clauses)
def test_toggling_a_selected_clause_removes_it_from_the_selected_clauses(ast: Node | None, extra: FieldClause) -> None:
    base = from_conjuncts([*conjuncts(None if ast is None else normalize(ast)), extra, extra])
    assert base is not None
    base = normalize(base)
    for chosen in selected_clauses(base, TARGETS):
        result = select_element(base, [chosen], TARGETS)
        assert _key(chosen) not in _keys(result)
        assert _keys(result) == _keys(base) - {_key(chosen)}


@settings(max_examples=300)
@given(st.one_of(st.none(), asts), clauses)
def test_toggling_an_unselected_clause_adds_it_to_the_selected_clauses(ast: Node | None, clause: FieldClause) -> None:
    base = None if ast is None else normalize(ast)
    assume(_key(clause) not in _keys(base))
    assert _key(clause) in _keys(select_element(base, [clause], TARGETS))


@settings(max_examples=300)
@given(st.one_of(st.none(), asts), clauses)
def test_contains_clause_agrees_with_the_selected_clauses(ast: Node | None, clause: FieldClause) -> None:
    base = None if ast is None else normalize(ast)
    assert contains_clause(base, clause, TARGETS) == (_key(clause) in _keys(base))


@settings(max_examples=200)
@given(asts, clauses)
def test_selected_clauses_are_clauses_of_the_condition_outside_any_not(ast: Node, clause: FieldClause) -> None:
    negated = BoolOp(op="NOT", children=(clause,))
    assert selected_clauses(negated, TARGETS) == []
    base = normalize(ast)
    assert all(c in leaves(base) for c in selected_clauses(base, TARGETS))


@settings(max_examples=300)
@given(st.one_of(st.none(), asts))
def test_the_target_fields_change_the_selected_clauses_only_of_a_conjunct_with_a_related_term_clause(
    ast: Node | None,
) -> None:
    for conj in conjuncts(None if ast is None else normalize(ast)):
        with_targets = selected_clauses(conj, TARGETS)
        without_targets = selected_clauses(conj)
        if any(leaf.field in TARGETS for leaf in leaves(conj)):
            assert all(c in with_targets for c in without_targets)
        else:
            assert with_targets == without_targets


def _clause_set(ast: Node | None) -> set[tuple[str, str]]:
    if ast is None:
        return set()
    return {_key(leaf) for leaf in leaves(ast)}
