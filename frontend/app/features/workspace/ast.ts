import type { AstNode, Clause } from "~/lib/api/types"
import { rangeLabel } from "~/lib/date-range"
import { fieldLabel, fieldOfStatusField, NO_TERM, NO_TERM_LABEL, organismLabel, statusLabel } from "~/lib/labels"

export type Leaf = Extract<AstNode, { field: string }>

export const isLeaf = (node: AstNode): node is Leaf => "field" in node

export const isBool = (node: AstNode): node is Extract<AstNode, { rules: AstNode[] }> => "rules" in node

export type Keyword = Extract<AstNode, { op: "free_text" }>

export const isKeyword = (node: AstNode): node is Keyword => node.op === "free_text"

/** A keyword as it is typed: a phrase in double quotes, words as they are. */
export const keywordLabel = (node: Keyword): string => (node.is_phrase ? `"${node.value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"` : node.value)

/** Top-level conjuncts of a condition. */
export const conjuncts = (ast: AstNode | null): AstNode[] => {
  if (!ast) return []
  if (isBool(ast) && ast.op === "AND") return ast.rules
  return [ast]
}

export const leaves = (node: AstNode | null): Leaf[] => {
  if (!node) return []
  if (isLeaf(node)) return [node]
  if (isBool(node)) return node.rules.flatMap(leaves)
  return []
}

export const leafToClause = (leaf: Leaf): Clause =>
  leaf.op === "between" ? { field: leaf.field, from: leaf.from, to: leaf.to } : { field: leaf.field, value: leaf.value }

export const sameClause = (a: Clause, b: Clause): boolean =>
  a.field === b.field && a.value === b.value && a.from === b.from && a.to === b.to

/** The clauses of a field among the selected clauses. */
export const clausesOfField = (selected: Clause[], field: string): Clause[] => selected.filter((clause) => clause.field === field)

/**
 * The clauses among `clauses` on the related term fields of the field of a clause, with the term of the clause: what the
 * term also matches through. `targets` gives the target field of each related term field.
 */
export const relatedClausesOf = (clause: Clause, clauses: readonly Clause[], targets: Record<string, string>): Clause[] =>
  clause.value === undefined ? [] : clauses.filter((other) => targets[other.field] === clause.field && other.value === clause.value)

export type ConditionGroup =
  | { kind: "keyword"; text: string }
  | { kind: "clauses"; field: string; clauses: Clause[]; related: Clause[] }
  | { kind: "expression"; node: AstNode }

/**
 * Rows shown by the visual condition: the keywords in one row first, then one row per other top-level conjunct. A
 * conjunct is a row of chips only when its clauses are all selected, because a chip removes its clause by toggling it.
 * `targets` gives the target field of each related term field. A clause on a related term field belongs to the chip of
 * the same term on its target field (`related`), so a conjunct with a related term clause is a row of chips only when
 * the conjunct also has that chip.
 */
export const conditionGroups = (ast: AstNode | null, selected: Clause[], keyword: string, targets: Record<string, string> = {}): ConditionGroup[] => {
  const keywordRow: ConditionGroup[] = keyword ? [{ kind: "keyword", text: keyword }] : []
  return [...keywordRow, ...conjuncts(ast).filter((node) => !isKeyword(node)).map((node) => nonKeywordGroup(node, selected, targets))]
}

/**
 * A top-level clause or a disjunction of clauses on one field, when all of them are selected, or any other expression.
 * A clause on a related term field counts as a clause on its target field.
 */
const nonKeywordGroup = (node: AstNode, selected: Clause[], targets: Record<string, string>): ConditionGroup => {
  const expression: ConditionGroup = { kind: "expression", node }
  const all = isLeaf(node) ? [leafToClause(node)] : disjunction(node)
  if (all === null) return expression
  const clauses = all.filter((clause) => !Object.hasOwn(targets, clause.field))
  const related = all.filter((clause) => Object.hasOwn(targets, clause.field))
  const field = clauses[0]?.field
  if (field === undefined || !clauses.every((clause) => clause.field === field)) return expression
  if (!related.every((other) => clauses.some((clause) => relatedClausesOf(clause, [other], targets).length > 0))) return expression
  return all.every((clause) => selected.some((s) => sameClause(s, clause))) ? { kind: "clauses", field, clauses, related } : expression
}

/** The clauses of a disjunction of clauses, or null for any other node. */
const disjunction = (node: AstNode): Clause[] | null =>
  isBool(node) && node.op === "OR" && node.rules.every(isLeaf) ? node.rules.filter(isLeaf).map(leafToClause) : null

/** A readable rendering of a part of a condition, with field names and term labels in place of identifiers. */
export const describeAst = (node: AstNode, labels: Record<string, string>, parentOp: string | null = null): string => {
  if (isLeaf(node)) {
    const clause = leafToClause(node)
    return `${groupLabel(clause.field)}: ${clauseLabel(clause, labels)}`
  }
  if (isKeyword(node)) return `Keyword: ${keywordLabel(node)}`
  if (!isBool(node)) return ""
  if (node.op === "NOT") {
    const child = node.rules[0]
    if (!child) return "NOT"
    return isBool(child) ? `NOT (${describeAst(child, labels)})` : `NOT ${describeAst(child, labels)}`
  }
  const text = node.rules.map((rule) => describeAst(rule, labels, node.op)).join(` ${node.op} `)
  return parentOp !== null && parentOp !== node.op ? `(${text})` : text
}

/** Short display label of a clause value. */
export const clauseLabel = (clause: Clause, labels: Record<string, string>): string => {
  if (clause.from !== undefined && clause.to !== undefined) return rangeLabel({ from: clause.from, to: clause.to })
  const value = clause.value ?? ""
  if (fieldOfStatusField(clause.field) !== null) return statusLabel(value)
  if (clause.field === "organism_id") return organismLabel(value, labels[value])
  if (value === NO_TERM) return NO_TERM_LABEL
  return labels[value] ?? value
}

/** Row label of a clause group in the visual condition. */
export const groupLabel = (field: string): string => {
  if (field === "date_published") return "Publication date"
  return fieldLabel(field)
}
