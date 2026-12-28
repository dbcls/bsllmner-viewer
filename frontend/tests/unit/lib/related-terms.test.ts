import { describe, expect, it } from "vitest"

import { relatedFieldLabel, relatedFields, relatedFieldsOf, relatedMarkText, relatedTargets } from "~/lib/related-terms"

type DslField = { name: string; kind: string; operators: string[]; sourceField: string | null; targetField: string | null }

const plain = (name: string, kind: string): DslField => ({ name, kind, operators: ["eq"], sourceField: null, targetField: null })
const related = (name: string, sourceField: string, targetField: string): DslField => ({ name, kind: "related_term", operators: ["eq"], sourceField, targetField })

/** The fields of a dataset with every related term field of the build package, in the order of the api. */
const DSL_FIELDS: DslField[] = [
  plain("cell_line", "term"),
  plain("cell_line_status", "status"),
  plain("disease", "term"),
  plain("tissue", "term"),
  plain("library_strategy", "assay"),
  related("disease_from_cell_line", "cell_line", "disease"),
  related("tissue_from_cell_line_origin", "cell_line", "tissue"),
  related("tissue_from_cell_line_disease", "cell_line", "tissue"),
  related("cell_type_from_cell_line", "cell_line", "cell_type"),
  related("tissue_from_cell_type", "cell_type", "tissue"),
  related("tissue_from_disease", "disease", "tissue"),
  related("cell_type_from_disease", "disease", "cell_type"),
]

const dataset = { dslFields: DSL_FIELDS } as Parameters<typeof relatedFields>[0]
const all = relatedFields(dataset)
const labelsOf = (target: string) => relatedFieldsOf(all, target).map(relatedFieldLabel)

describe("relatedFields", () => {
  it("lists the related term fields of the dataset in the order of the dataset", () => {
    expect(all.map((field) => field.name)).toEqual(DSL_FIELDS.filter((field) => field.kind === "related_term").map((field) => field.name))
    expect(all[0]).toEqual({ name: "disease_from_cell_line", sourceField: "cell_line", targetField: "disease" })
  })

  it("lists nothing before the dataset is known, and for a dataset description without related term fields", () => {
    expect(relatedFields(undefined)).toEqual([])
    expect(relatedFields({ dslFields: [{ name: "disease", kind: "term", operators: ["eq"] }] } as unknown as Parameters<typeof relatedFields>[0])).toEqual([])
  })

  it("gives the target field of each related term field", () => {
    expect(relatedTargets(all)).toMatchObject({ disease_from_cell_line: "disease", tissue_from_cell_line_origin: "tissue", cell_type_from_disease: "cell_type" })
    expect(Object.keys(relatedTargets(all))).toHaveLength(7)
  })
})

describe("relatedFieldLabel", () => {
  it("names a related term field by the annotations that the field reads, in the plural", () => {
    expect(labelsOf("disease")).toEqual(["Cell lines"])
    expect(labelsOf("cell_type")).toEqual(["Cell lines", "Diseases"])
  })

  it("adds the suffix of the field name when two fields read the same annotations for the same field", () => {
    expect(labelsOf("tissue")).toEqual(["Cell lines (origin)", "Cell lines (disease)", "Cell types", "Diseases"])
  })

  it("writes a suffix of several words with spaces", () => {
    expect(relatedFieldLabel({ name: "tissue_from_cell_line_first_site", sourceField: "cell_line", targetField: "tissue" })).toBe("Cell lines (first site)")
  })

  it("names a field whose name does not have the form of the build package by its source field", () => {
    expect(relatedFieldLabel({ name: "ortholog", sourceField: "knockout_gene", targetField: "knockout_gene" })).toBe("Knockout genes")
  })
})

describe("relatedMarkText", () => {
  it("lists the names of the fields in lower case after Related", () => {
    expect(relatedMarkText(relatedFieldsOf(all, "tissue").filter((field) => field.name !== "tissue_from_cell_line_disease" && field.name !== "tissue_from_disease"))).toBe(
      "Related: cell lines (origin), cell types",
    )
    expect(relatedMarkText(relatedFieldsOf(all, "disease"))).toBe("Related: cell lines")
  })
})
