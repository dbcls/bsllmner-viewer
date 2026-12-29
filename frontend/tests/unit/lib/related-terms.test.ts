import { describe, expect, it } from "vitest"

import {
  relatedFieldLabel,
  relatedFields,
  relatedFieldsOf,
  relatedFromText,
  relatedMarkText,
  relatedOrigin,
  relatedSwitchExample,
  relatedTargets,
  relatedTermClauses,
  relatedTermsIn,
} from "~/lib/related-terms"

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

/** A related term of a BioSample as the api gives it. The label of a term is its ID in lower case. */
const given = (field: string, termId: string, sourceTermId: string) => ({ field, termId, label: termId.toLowerCase(), sourceTermId, sourceLabel: sourceTermId.toLowerCase() })

describe("relatedTermsIn", () => {
  it("lists the related terms of the field, and not those of another field, in the order of the api", () => {
    const terms = [given("disease_from_cell_line", "MONDO:2", "CVCL:1"), given("tissue_from_cell_line_disease", "UBERON:9", "CVCL:1"), given("tissue_from_disease", "UBERON:3", "MONDO:7")]
    expect(relatedTermsIn(terms, all, "tissue").map((term) => term.termId)).toEqual(["UBERON:9", "UBERON:3"])
    expect(relatedTermsIn(terms, all, "disease")).toEqual([{ termId: "MONDO:2", label: "mondo:2", origins: [terms[0]] }])
    expect(relatedTermsIn(terms, all, "cell_type")).toEqual([])
  })

  it("lists a term that two related term fields give once, with both as its origins", () => {
    const terms = [given("tissue_from_cell_line_origin", "UBERON:1", "CVCL:1"), given("tissue_from_cell_line_disease", "UBERON:1", "CVCL:1"), given("tissue_from_cell_line_disease", "UBERON:2", "CVCL:1")]
    const groups = relatedTermsIn(terms, all, "tissue")
    expect(groups.map((term) => [term.termId, term.origins.map((origin) => origin.field)])).toEqual([
      ["UBERON:1", ["tissue_from_cell_line_origin", "tissue_from_cell_line_disease"]],
      ["UBERON:2", ["tissue_from_cell_line_disease"]],
    ])
  })

  it("lists a term that two annotation terms give once, with both as its origins", () => {
    const terms = [given("tissue_from_cell_line_origin", "UBERON:1", "CVCL:1"), given("tissue_from_disease", "UBERON:1", "MONDO:7")]
    expect(relatedTermsIn(terms, all, "tissue")).toEqual([{ termId: "UBERON:1", label: "uberon:1", origins: terms }])
  })

  it("lists nothing for a related term field that the dataset does not describe, and before the dataset is known", () => {
    expect(relatedTermsIn([given("ortholog", "NCBIGene:1", "NCBIGene:2")], all, "knockout_gene")).toEqual([])
    expect(relatedTermsIn([given("disease_from_cell_line", "MONDO:2", "CVCL:1")], [], "disease")).toEqual([])
  })
})

describe("relatedOrigin", () => {
  const origin = (field: string, source: string) => relatedOrigin({ field, termId: "T:1", label: "t", sourceTermId: "S:1", sourceLabel: source }, all)

  it("names the annotation term by its source field, with its label and its ID", () => {
    expect(origin("disease_from_cell_line", "MCF-7")).toMatchObject({ fromName: "From cell line", sourceLabel: "MCF-7", sourceId: "S:1" })
    expect(origin("tissue_from_cell_type", "hepatocyte").fromName).toBe("From cell type")
    expect(origin("cell_type_from_disease", "leukemia").fromName).toBe("From disease")
  })

  it("shows the ID of an annotation term without a label in place of the label", () => {
    const withoutLabel = relatedOrigin({ field: "disease_from_cell_line", termId: "T:1", label: "t", sourceTermId: "CVCL:0031", sourceLabel: null }, all)
    expect(withoutLabel).toMatchObject({ sourceLabel: "CVCL:0031", relation: "CVCL:0031 is a model of this disease" })
  })

  // The sentences that each related term field of the current dataset has. They are written here so that a change of a sentence fails the test.
  it.each([
    ["disease_from_cell_line", "MCF-7", "MCF-7 is a model of this disease", "Cellosaurus, through TogoID"],
    ["tissue_from_cell_line_origin", "Hep-G2", "Hep-G2 was derived from this tissue", "Cellosaurus, through TogoID"],
    ["tissue_from_cell_line_disease", "MCF-7", "The disease of MCF-7 is observed in this tissue", "Cellosaurus, through TogoID"],
    ["cell_type_from_cell_line", "Hep-G2", "Hep-G2 was derived from this cell type", "Cellosaurus, through TogoID"],
    ["tissue_from_cell_type", "hepatocyte", "hepatocyte is part of this tissue", "Cell Ontology, through TogoID"],
    ["tissue_from_disease", "breast cancer", "breast cancer occurs in this tissue", "Mondo and NCI Thesaurus, through TogoID"],
    ["cell_type_from_disease", "leukemia", "leukemia occurs in this cell type", "Mondo, through TogoID"],
  ])("says what the annotation term is to a related term of %s, and where the relation comes from", (field, source, relation, database) => {
    expect(origin(field, source)).toMatchObject({ relation, source: database })
  })

  it("has a meaning for every related term field of the build package", () => {
    for (const field of all) expect(origin(field.name, "x"), field.name).toHaveProperty("relation")
  })

  it("leaves out the relation and its source for a related term field without a meaning, and still names the source field", () => {
    const fields = [{ name: "knockout_gene_from_ortholog", sourceField: "knockout_gene", targetField: "knockout_gene" }]
    const unknown = relatedOrigin({ field: "knockout_gene_from_ortholog", termId: "T:1", label: "t", sourceTermId: "S:1", sourceLabel: "Trp53" }, fields)
    expect(unknown).toEqual({ fromName: "From knockout gene", sourceLabel: "Trp53", sourceId: "S:1", conditions: [] })
  })

  it("does not read the meaning of a field from the prototype of the table", () => {
    const fields = [{ name: "constructor", sourceField: "cell_line", targetField: "disease" }]
    expect(relatedOrigin({ field: "constructor", termId: "T:1", label: "t", sourceTermId: "S:1", sourceLabel: "s" }, fields)).not.toHaveProperty("relation")
  })

  it("names the row From alone before the dataset is known", () => {
    expect(relatedOrigin({ field: "disease_from_cell_line", termId: "T:1", label: "t", sourceTermId: "S:1", sourceLabel: "s" }, []).fromName).toBe("From")
  })

  it("says for each clause that the related term satisfies whether its term is the related term or an upper term, by the label of the condition", () => {
    const term = {
      field: "disease_from_cell_line",
      termId: "MONDO:0004953",
      label: "invasive ductal breast carcinoma",
      sourceTermId: "CVCL:0031",
      sourceLabel: "MCF-7",
      satisfiedClauses: [
        { field: "disease_from_cell_line", value: "MONDO:0007254" },
        { field: "disease_from_cell_line", value: "MONDO:0004953" },
        { field: "disease_from_cell_line", value: "MONDO:0004992" },
      ],
    }
    const labels = { "MONDO:0007254": "breast cancer", "MONDO:0004953": "invasive ductal breast carcinoma" }
    expect(relatedOrigin(term, all, labels).conditions).toEqual([
      { term: "breast cancer", note: "is an upper term" },
      { term: "invasive ductal breast carcinoma", note: "is the same term" },
      // The parse of the condition has no label for this term, so the ID stands for it.
      { term: "MONDO:0004992", note: "is an upper term" },
    ])
  })

  it("has no condition for a related term of the page of a BioSample, which has no condition", () => {
    expect(origin("disease_from_cell_line", "MCF-7").conditions).toEqual([])
  })
})

describe("relatedTermClauses", () => {
  it("joins the clauses of the origins of a term, with the clause on the target field once", () => {
    const liver = { field: "tissue", value: "UBERON:1" }
    const origin = { field: "tissue_from_cell_line_origin", value: "UBERON:1" }
    const disease = { field: "tissue_from_cell_line_disease", value: "UBERON:1" }
    expect(relatedTermClauses([{ clauses: [liver, origin] }, { clauses: [liver, disease] }])).toEqual([liver, origin, disease])
    expect(relatedTermClauses([{ clauses: [liver, origin] }])).toEqual([liver, origin])
    expect(relatedTermClauses([])).toEqual([])
  })

  it("keeps two clauses that differ only in the field or only in the value", () => {
    const clauses = [
      { field: "tissue", value: "UBERON:1" },
      { field: "tissue", value: "UBERON:2" },
      { field: "tissue_from_disease", value: "UBERON:1" },
    ]
    expect(relatedTermClauses([{ clauses }])).toEqual(clauses)
  })
})

describe("relatedFromText", () => {
  it("names the annotation term by its label, or by its ID without a label", () => {
    expect(relatedFromText({ sourceTermId: "CVCL:0031", sourceLabel: "MCF-7" })).toBe("From MCF-7")
    expect(relatedFromText({ sourceTermId: "CVCL:0031", sourceLabel: null })).toBe("From CVCL:0031")
  })
})

describe("relatedSwitchExample", () => {
  const example = (name: string) => relatedSwitchExample(all.find((field) => field.name === name) as (typeof all)[number])

  it("names the switch, the field of the term, and the field that gives the term, as the screen names them", () => {
    expect(example("disease_from_cell_line")).toBe("For example, Cell lines under a disease term also matches the BioSamples that get the term from their cell line.")
    expect(example("tissue_from_cell_line_origin")).toBe("For example, Cell lines (origin) under a tissue term also matches the BioSamples that get the term from their cell line.")
    expect(example("cell_type_from_disease")).toBe("For example, Diseases under a cell type term also matches the BioSamples that get the term from their disease.")
  })
})
