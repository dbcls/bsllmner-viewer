"""AST transformations used by aggregations and by element selection.

A clause on a related term field counts as a clause on the target field of the related term field. The functions that
compare the fields of clauses take `targets`, which maps each related term field to its target field. The dimension of
a clause is the target field if the field of the clause is a related term field, and the field of the clause otherwise.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from types import MappingProxyType

from bsllmner_viewer.dsl.ast import BoolOp, FieldClause, FreeText, Node, leaves, or_

type Targets = Mapping[str, str]

NO_TARGETS: Targets = MappingProxyType({})


def conjuncts(ast: Node | None) -> tuple[Node, ...]:
    """Top-level conjuncts: children of a root AND, or the root itself."""
    if ast is None:
        return ()
    if isinstance(ast, BoolOp) and ast.op == "AND":
        return ast.children
    return (ast,)


def from_conjuncts(items: Iterable[Node]) -> Node | None:
    nodes = tuple(items)
    if not nodes:
        return None
    if len(nodes) == 1:
        return nodes[0]
    return BoolOp(op="AND", children=nodes)


def replace_keywords(ast: Node | None, keywords: Iterable[FreeText]) -> Node | None:
    """Replace the keywords among the top-level conjuncts with the given ones, which are added after the others."""
    kept = [item for item in conjuncts(ast) if not isinstance(item, FreeText)]
    return from_conjuncts([*kept, *keywords])


def exclude_dimensions(ast: Node | None, dimensions: Iterable[str], targets: Targets = NO_TARGETS) -> Node | None:
    """Remove every top-level conjunct whose clauses are all on the given dimensions.

    A conjunct with a keyword stays.
    """
    dims = set(dimensions)
    kept = [
        c
        for c in conjuncts(ast)
        if not (leaves(c) and not _has_keyword(c) and all(_dimension(f, targets) in dims for f in leaves(c)))
    ]
    return from_conjuncts(kept)


def _dimension(clause: FieldClause, targets: Targets) -> str:
    return targets.get(clause.field, clause.field)


def _has_keyword(node: Node) -> bool:
    if isinstance(node, FreeText):
        return True
    return isinstance(node, BoolOp) and any(_has_keyword(c) for c in node.children)


def _same_clause(a: FieldClause, b: FieldClause) -> bool:
    return a.field == b.field and a.value == b.value


def _group_dimension(node: Node, targets: Targets) -> str | None:
    """The dimension of a top-level clause, or of a top-level OR of clauses on one dimension, and None for any other
    node."""
    if isinstance(node, FieldClause):
        return _dimension(node, targets)
    if isinstance(node, BoolOp) and node.op == "OR" and all(isinstance(c, FieldClause) for c in node.children):
        dimensions = {_dimension(c, targets) for c in node.children if isinstance(c, FieldClause)}
        return next(iter(dimensions)) if len(dimensions) == 1 else None
    return None


def _group_clauses(node: Node) -> tuple[FieldClause, ...]:
    if isinstance(node, FieldClause):
        return (node,)
    if isinstance(node, BoolOp):
        return tuple(c for c in node.children if isinstance(c, FieldClause))
    return ()


def _find_group(ast: Node | None, dimension: str, targets: Targets) -> int:
    for index, conj in enumerate(conjuncts(ast)):
        if _group_dimension(conj, targets) == dimension:
            return index
    return -1


def selected_clauses(ast: Node | None, targets: Targets = NO_TARGETS) -> list[FieldClause]:
    """The clauses that selecting an element treats as present, in document order.

    These are the top-level clauses and the clauses of a top-level OR on one dimension, outside any NOT.
    """
    return [c for conj in conjuncts(ast) if _group_dimension(conj, targets) is not None for c in _group_clauses(conj)]


def contains_clause(ast: Node | None, clause: FieldClause, targets: Targets = NO_TARGETS) -> bool:
    return any(_same_clause(c, clause) for c in selected_clauses(ast, targets))


def add_clause(ast: Node | None, clause: FieldClause, targets: Targets = NO_TARGETS) -> Node:
    """Join with OR into the first top-level clause group of the same dimension, or add a new conjunct with AND.

    A clause that is already selected is not added again.
    """
    items = list(conjuncts(ast))
    if contains_clause(ast, clause, targets):
        return from_conjuncts(items)  # type: ignore[return-value]
    index = _find_group(ast, _dimension(clause, targets), targets)
    if index < 0:
        items.append(clause)
    else:
        items[index] = BoolOp(op="OR", children=(*_group_clauses(items[index]), clause))
    result = from_conjuncts(items)
    assert result is not None
    return result


def remove_clause(ast: Node | None, clause: FieldClause, targets: Targets = NO_TARGETS) -> Node | None:
    """Remove the clause from every top-level clause group of its dimension, dropping a conjunct that becomes empty."""
    items: list[Node] = []
    for conj in conjuncts(ast):
        if _group_dimension(conj, targets) != _dimension(clause, targets):
            items.append(conj)
            continue
        group = _group_clauses(conj)
        remaining = tuple(c for c in group if not _same_clause(c, clause))
        if len(remaining) == len(group):
            items.append(conj)
        elif len(remaining) == 1:
            items.append(remaining[0])
        elif remaining:
            items.append(BoolOp(op="OR", children=remaining))
    return from_conjuncts(items)


def select_element(ast: Node | None, clauses: Iterable[FieldClause], targets: Targets = NO_TARGETS) -> Node | None:
    """Toggle an element: remove its clauses when all of them are present, otherwise add the missing ones."""
    clause_list = list(clauses)
    if clause_list and all(contains_clause(ast, c, targets) for c in clause_list):
        for c in clause_list:
            ast = remove_clause(ast, c, targets)
        return ast
    for c in clause_list:
        ast = add_clause(ast, c, targets)
    return ast


def narrow(ast: Node | None, clauses: Iterable[FieldClause], targets: Targets = NO_TARGETS) -> Node | None:
    """Add the clauses of each dimension as one top-level conjunct, joined with OR if the dimension has several.

    The clauses of an element on one dimension are alternatives. A conjunct that the condition already has at the top
    level is not repeated.
    """
    groups: dict[str, list[FieldClause]] = {}
    for clause in clauses:
        group = groups.setdefault(_dimension(clause, targets), [])
        if not any(_same_clause(c, clause) for c in group):
            group.append(clause)
    items = list(conjuncts(ast))
    for group in groups.values():
        if not any(_same_group(item, group) for item in items):
            items.append(or_(*group))
    return from_conjuncts(items)


def _same_group(node: Node, group: list[FieldClause]) -> bool:
    """Whether a conjunct is the clause of the group, or the OR of exactly the clauses of the group in any order."""
    if isinstance(node, FieldClause):
        return len(group) == 1 and _same_clause(node, group[0])
    if not (isinstance(node, BoolOp) and node.op == "OR" and len(node.children) == len(group)):
        return False
    return all(
        isinstance(child, FieldClause) and any(_same_clause(child, clause) for clause in group)
        for child in node.children
    )


def named_values(ast: Node | None, dimension: str, targets: Targets = NO_TARGETS) -> list[str]:
    """Values of the selected clauses on a dimension, in document order."""
    values: list[str] = []
    for clause in selected_clauses(ast, targets):
        if _dimension(clause, targets) != dimension:
            continue
        if clause.value_kind in ("word", "phrase") and isinstance(clause.value, str) and clause.value not in values:
            values.append(clause.value)
    return values
