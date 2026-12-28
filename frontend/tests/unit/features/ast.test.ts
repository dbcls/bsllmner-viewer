import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { clauseLabel, clausesOfField, conditionGroups, describeAst, keywordLabel, leafToClause, leaves, relatedClausesOf } from "~/features/workspace/ast"
import type { AstNode, Clause } from "~/lib/api/types"

const leaf = (field: string, value: string): AstNode => ({ field, op: "eq", value })
const range = (from: string, to: string): AstNode => ({ field: "date_published", op: "between", from, to })
const keyword = (value: string, isPhrase = false): AstNode => ({ op: "free_text", value, is_phrase: isPhrase })

/** The clauses that the api names as selected for a condition made only of top-level clauses and same-field disjunctions. */
const allClauses = (ast: AstNode | null): Clause[] => leaves(ast).map(leafToClause)

describe("conditionGroups", () => {
  it("makes one row per top-level conjunct and merges same-field ORs", () => {
    const ast: AstNode = {
      op: "AND",
      rules: [{ op: "OR", rules: [leaf("disease", "A"), leaf("disease", "B")] }, leaf("library_strategy", "ATAC-seq"), range("2015-01-01", "2020-12-31")],
    }
    const groups = conditionGroups(ast, allClauses(ast), "")
    expect(groups.map((g) => g.kind)).toEqual(["clauses", "clauses", "clauses"])
    expect(groups[0]).toMatchObject({ field: "disease", clauses: [{ field: "disease", value: "A" }, { field: "disease", value: "B" }] })
    expect(groups[2]).toMatchObject({ clauses: [{ field: "date_published", from: "2015-01-01", to: "2020-12-31" }] })
  })

  it("renders mixed or negated conjuncts as an expression", () => {
    const ast: AstNode = { op: "AND", rules: [{ op: "NOT", rules: [leaf("disease", "A")] }, { op: "OR", rules: [leaf("disease", "A"), leaf("tissue", "T")] }] }
    const groups = conditionGroups(ast, [], "")
    expect(groups[0]).toEqual({ kind: "expression", node: ast.rules[0] })
    expect(groups[1]).toEqual({ kind: "expression", node: ast.rules[1] })
  })

  it("treats a single selected clause as its own group", () => {
    expect(conditionGroups(leaf("tissue", "T"), [{ field: "tissue", value: "T" }], "")).toEqual([
      { kind: "clauses", field: "tissue", clauses: [{ field: "tissue", value: "T" }], related: [] },
    ])
    expect(conditionGroups(null, [], "")).toEqual([])
  })

  it("shows a conjunct as an expression unless all its clauses are selected", () => {
    const or: AstNode = { op: "OR", rules: [leaf("disease", "A"), leaf("disease", "B")] }
    expect(conditionGroups(or, [{ field: "disease", value: "A" }], "")).toEqual([{ kind: "expression", node: or }])
    expect(conditionGroups(leaf("disease", "A"), [], "")).toEqual([{ kind: "expression", node: leaf("disease", "A") }])
  })

  it("shows the keyword text of the api in one row before the other rows", () => {
    const ast: AstNode = { op: "AND", rules: [leaf("disease", "A"), keyword("cell line", true), keyword("hypoxia organoid")] }
    expect(conditionGroups(ast, [{ field: "disease", value: "A" }], 'hypoxia organoid "cell line"')).toEqual([
      { kind: "keyword", text: 'hypoxia organoid "cell line"' },
      { kind: "clauses", field: "disease", clauses: [{ field: "disease", value: "A" }], related: [] },
    ])
    expect(conditionGroups(keyword("hypoxia"), [], "hypoxia")).toEqual([{ kind: "keyword", text: "hypoxia" }])
  })

  it("leaves a keyword under OR or NOT in an expression row", () => {
    const or: AstNode = { op: "OR", rules: [keyword("hypoxia"), leaf("disease", "A")] }
    expect(conditionGroups(or, [], "")).toEqual([{ kind: "expression", node: or }])
    const not: AstNode = { op: "NOT", rules: [keyword("hypoxia")] }
    expect(conditionGroups({ op: "AND", rules: [leaf("disease", "A"), not] }, [{ field: "disease", value: "A" }], "")[1]).toEqual({ kind: "expression", node: not })
  })
})

describe("conditionGroups with related term fields", () => {
  const targets = { disease_from_cell_line: "disease", tissue_from_cell_line_origin: "tissue", tissue_from_cell_type: "tissue" }

  it("puts a related term clause in the row of its target field, beside the clause of the same term", () => {
    const or: AstNode = { op: "OR", rules: [leaf("disease", "A"), leaf("disease", "B"), leaf("disease_from_cell_line", "A")] }
    const ast: AstNode = { op: "AND", rules: [or, leaf("library_strategy", "RNA-Seq")] }
    expect(conditionGroups(ast, allClauses(ast), "", targets)).toEqual([
      {
        kind: "clauses",
        field: "disease",
        clauses: [{ field: "disease", value: "A" }, { field: "disease", value: "B" }],
        related: [{ field: "disease_from_cell_line", value: "A" }],
      },
      { kind: "clauses", field: "library_strategy", clauses: [{ field: "library_strategy", value: "RNA-Seq" }], related: [] },
    ])
  })

  it("keeps the related term clauses of several fields and several terms of one row", () => {
    const or: AstNode = {
      op: "OR",
      rules: [leaf("tissue_from_cell_type", "B"), leaf("tissue", "A"), leaf("tissue_from_cell_line_origin", "A"), leaf("tissue", "B"), leaf("tissue_from_cell_type", "A")],
    }
    const [group] = conditionGroups(or, allClauses(or), "", targets)
    expect(group).toMatchObject({ kind: "clauses", field: "tissue", clauses: [{ field: "tissue", value: "A" }, { field: "tissue", value: "B" }] })
    const related = group?.kind === "clauses" ? group.related : []
    expect(relatedClausesOf({ field: "tissue", value: "A" }, related, targets)).toEqual([
      { field: "tissue_from_cell_line_origin", value: "A" },
      { field: "tissue_from_cell_type", value: "A" },
    ])
    expect(relatedClausesOf({ field: "tissue", value: "B" }, related, targets)).toEqual([{ field: "tissue_from_cell_type", value: "B" }])
  })

  it("shows a related term clause without the clause of the same term on its target field as an expression", () => {
    const alone = leaf("disease_from_cell_line", "A")
    expect(conditionGroups(alone, allClauses(alone), "", targets)).toEqual([{ kind: "expression", node: alone }])
    const otherTerm: AstNode = { op: "OR", rules: [leaf("disease", "B"), leaf("disease_from_cell_line", "A")] }
    expect(conditionGroups(otherTerm, allClauses(otherTerm), "", targets)).toEqual([{ kind: "expression", node: otherTerm }])
    const otherField: AstNode = { op: "OR", rules: [leaf("tissue", "A"), leaf("disease_from_cell_line", "A")] }
    expect(conditionGroups(otherField, allClauses(otherField), "", targets)).toEqual([{ kind: "expression", node: otherField }])
    const noTerm: AstNode = { op: "OR", rules: [leaf("disease", "no_term"), leaf("disease_from_cell_line", "A")] }
    expect(conditionGroups(noTerm, allClauses(noTerm), "", targets)).toEqual([{ kind: "expression", node: noTerm }])
  })

  it("shows a row with a related term clause as an expression unless all its clauses are selected", () => {
    const or: AstNode = { op: "OR", rules: [leaf("disease", "A"), leaf("disease_from_cell_line", "A")] }
    expect(conditionGroups(or, [{ field: "disease", value: "A" }], "", targets)).toEqual([{ kind: "expression", node: or }])
  })

  it("reads a related term field as any other field before the dataset names the related term fields", () => {
    const or: AstNode = { op: "OR", rules: [leaf("disease", "A"), leaf("disease_from_cell_line", "A")] }
    expect(conditionGroups(or, allClauses(or), "")).toEqual([{ kind: "expression", node: or }])
  })
})

describe("relatedClausesOf", () => {
  const targets = { disease_from_cell_line: "disease", tissue_from_disease: "tissue" }
  const clauses: Clause[] = [
    { field: "disease", value: "A" },
    { field: "disease_from_cell_line", value: "A" },
    { field: "disease_from_cell_line", value: "B" },
    { field: "tissue_from_disease", value: "A" },
    { field: "date_published", from: "2015-01-01", to: "2020-12-31" },
  ]

  it("lists the clauses on the related term fields of the field of a clause with the same term", () => {
    expect(relatedClausesOf({ field: "disease", value: "A" }, clauses, targets)).toEqual([{ field: "disease_from_cell_line", value: "A" }])
    expect(relatedClausesOf({ field: "tissue", value: "A" }, clauses, targets)).toEqual([{ field: "tissue_from_disease", value: "A" }])
    expect(relatedClausesOf({ field: "disease", value: "C" }, clauses, targets)).toEqual([])
  })

  it("lists nothing for a clause without a value", () => {
    expect(relatedClausesOf({ field: "date_published", from: "2015-01-01", to: "2020-12-31" }, clauses, { ...targets, x: "date_published" })).toEqual([])
  })
})

describe("describeAst", () => {
  const labels = { "MONDO:1": "breast cancer", "CVCL:1": "MCF-7" }

  it("names a related term field by its name in words", () => {
    expect(describeAst(leaf("disease_from_cell_line", "MONDO:1"), labels)).toBe("Disease from cell line: breast cancer")
  })

  it("names fields and terms by their labels", () => {
    expect(describeAst(leaf("disease", "MONDO:1"), labels)).toBe("Disease: breast cancer")
    expect(describeAst(leaf("disease", "MONDO:9"), labels)).toBe("Disease: MONDO:9")
    expect(describeAst(range("2015-01-01", "2020-12-31"), labels)).toBe("Publication date: 2015–2020")
  })

  it("keeps NOT and joins the rules of a disjunction over several fields", () => {
    expect(describeAst({ op: "NOT", rules: [leaf("library_strategy", "RNA-Seq")] }, labels)).toBe("NOT Assay: RNA-Seq")
    expect(describeAst({ op: "OR", rules: [leaf("cell_line", "CVCL:1"), keyword("tumor")] }, labels)).toBe("Cell line: MCF-7 OR Keyword: tumor")
  })

  it("parenthesizes a group nested under another operator", () => {
    const nested: AstNode = { op: "NOT", rules: [{ op: "OR", rules: [leaf("disease", "MONDO:1"), leaf("cell_line", "CVCL:1")] }] }
    expect(describeAst(nested, labels)).toBe("NOT (Disease: breast cancer OR Cell line: MCF-7)")
    const mixed: AstNode = { op: "OR", rules: [{ op: "AND", rules: [leaf("disease", "MONDO:1"), keyword("x")] }, keyword("y z", true)] }
    expect(describeAst(mixed, labels)).toBe('(Disease: breast cancer AND Keyword: x) OR Keyword: "y z"')
  })

  it("renders a NOT without a rule and a keyword", () => {
    expect(describeAst({ op: "NOT", rules: [] }, labels)).toBe("NOT")
    expect(describeAst(keyword("tumor"), labels)).toBe("Keyword: tumor")
  })

  it("does not parenthesize a group nested under the same operator", () => {
    const nestedOr: AstNode = { op: "OR", rules: [leaf("disease", "MONDO:1"), { op: "OR", rules: [leaf("cell_line", "CVCL:1"), keyword("x")] }] }
    expect(describeAst(nestedOr, labels)).toBe("Disease: breast cancer OR Cell line: MCF-7 OR Keyword: x")
    const nestedAnd: AstNode = { op: "AND", rules: [{ op: "AND", rules: [leaf("disease", "MONDO:1"), keyword("x")] }, keyword("y")] }
    expect(describeAst(nestedAnd, labels)).toBe("Disease: breast cancer AND Keyword: x AND Keyword: y")
  })
})

describe("clausesOfField", () => {
  const selected: Clause[] = [{ field: "disease", value: "A" }, { field: "date_published", from: "2015-01-01", to: "2020-12-31" }]
  it("lists the selected clauses of one field", () => {
    expect(clausesOfField(selected, "date_published")).toEqual([{ field: "date_published", from: "2015-01-01", to: "2020-12-31" }])
    expect(clausesOfField(selected, "tissue")).toEqual([])
  })
})

describe("clauseLabel", () => {
  it("uses labels, status names, organism names, and year ranges", () => {
    expect(clauseLabel({ field: "disease", value: "MONDO:1" }, { "MONDO:1": "breast cancer" })).toBe("breast cancer")
    expect(clauseLabel({ field: "disease", value: "MONDO:9" }, {})).toBe("MONDO:9")
    expect(clauseLabel({ field: "disease", value: "no_term" }, {})).toBe("No term")
    expect(clauseLabel({ field: "disease_status", value: "no_value" }, {})).toBe("No value")
    expect(clauseLabel({ field: "organism_id", value: "9606" }, { "9606": "Homo sapiens" })).toBe("Homo sapiens")
    expect(clauseLabel({ field: "organism_id", value: "9606" }, {})).toBe("9606")
    expect(clauseLabel({ field: "date_published", from: "2015-01-01", to: "2020-12-31" }, {})).toBe("2015–2020")
    expect(clauseLabel({ field: "date_published", from: "2020-01-01", to: "2020-12-31" }, {})).toBe("2020")
    expect(clauseLabel({ field: "date_published", from: "2021-10-02", to: "2026-10-02" }, {})).toBe("2021-10-02 – 2026-10-02")
  })
})

describe("keywordLabel", () => {
  it("escapes a backslash and a double quote of a phrase as they are typed", () => {
    expect(keywordLabel({ op: "free_text", value: "a\\b", is_phrase: true })).toBe('"a\\\\b"')
    expect(keywordLabel({ op: "free_text", value: 'a"b', is_phrase: true })).toBe('"a\\"b"')
    expect(keywordLabel({ op: "free_text", value: "a\\b", is_phrase: false })).toBe("a\\b")
  })

  it("reads back as the value when the escapes are undone", () => {
    fc.assert(
      fc.property(fc.string(), (value) => {
        const label = keywordLabel({ op: "free_text", value, is_phrase: true })
        expect(label.slice(1, -1).replace(/\\(.)/gs, "$1")).toBe(value)
      }),
    )
  })
})
