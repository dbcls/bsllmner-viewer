import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type * as Client from "~/lib/api/client"
import type { Clause } from "~/lib/api/types"

import { renderWithQuery } from "../query"

const state = vi.hoisted(() => ({
  /** Whether the dataset has related term fields. */
  related: true,
  /** The clauses that the page asked a condition for. */
  selects: [] as Clause[][],
}))

vi.mock("~/lib/api/client", async (importOriginal) => {
  const original = await importOriginal<typeof Client>()
  const { ok } = await import("../query")
  const related = (field: string, targetField: string, termId: string, label: string, sourceTermId: string, sourceLabel: string | null) => ({
    field,
    termId,
    label,
    sourceTermId,
    sourceLabel,
    clauses: [
      { field: targetField, value: termId },
      { field, value: termId },
    ],
  })
  const annotation = (field: string, value: string | null, termId: string | null, label: string | null) => ({
    field,
    value,
    status: termId ? "mapped_exact" : "not_stated",
    termId,
    label,
    evidence: [],
    clauses: termId ? [{ field, value: termId }] : [],
  })
  const GET = async (path: string, init?: { params?: { path?: { accession?: string; termId?: string } } }) => {
    if (path === "/api/dataset") {
      const fields = ["cell_line", "cell_type", "tissue", "disease", "drug"]
      const term = (name: string) => ({ name, kind: "term", operators: ["eq"], sourceField: null, targetField: null })
      const relatedField = (name: string, sourceField: string, targetField: string) => ({ name, kind: "related_term", operators: ["eq"], sourceField, targetField })
      return ok({
        fields: fields.map((name) => ({ name, multiValued: name === "drug", ontologies: [], mappedBiosampleCount: 1 })),
        dslFields: [
          ...fields.map(term),
          ...(state.related
            ? [
              relatedField("disease_from_cell_line", "cell_line", "disease"),
              relatedField("tissue_from_cell_line_origin", "cell_line", "tissue"),
              relatedField("tissue_from_cell_line_disease", "cell_line", "tissue"),
              relatedField("cell_type_from_cell_line", "cell_line", "cell_type"),
              relatedField("tissue_from_disease", "disease", "tissue"),
              // No dataset has this field. The field gives terms of a field with several values.
              relatedField("drug_from_cell_line", "cell_line", "drug"),
            ]
            : []),
        ],
        targetAssays: [],
      })
    }
    if (path === "/api/terms/{termId}") {
      const termId = init?.params?.path?.termId ?? ""
      return ok({ termId, label: "a label", ontology: { prefix: "UBERON", name: "Uberon" }, synonyms: ["a synonym"], parents: [{ termId: "P:1", label: "a parent" }], url: `https://example.org/${termId}` })
    }
    return ok({
      identifier: init?.params?.path?.accession,
      type: "biosample",
      title: null,
      organism: null,
      datePublished: null,
      run: "run",
      metadata: [],
      annotations: [
        annotation("cell_line", "HepG2", "CVCL:0027", "Hep-G2"),
        annotation("cell_type", null, null, null),
        annotation("tissue", "liver", "UBERON:0002107", "liver"),
        annotation("disease", null, null, null),
        // A field with two values has two rows.
        annotation("drug", "DMSO", "CHEBI:28262", "dimethyl sulfoxide"),
        annotation("drug", "ethanol", "CHEBI:16236", "ethanol"),
      ],
      relatedTerms: [
        related("disease_from_cell_line", "disease", "MONDO:0018666", "hepatoblastoma", "CVCL:0027", "Hep-G2"),
        // Two related term fields and two annotation terms give the same tissue.
        related("tissue_from_cell_line_origin", "tissue", "UBERON:0002107", "liver", "CVCL:0027", "Hep-G2"),
        related("tissue_from_cell_line_disease", "tissue", "UBERON:0002107", "liver", "CVCL:0027", "Hep-G2"),
        related("tissue_from_cell_line_disease", "tissue", "UBERON:0005409", "alimentary part of gastrointestinal system", "CVCL:0027", "Hep-G2"),
        related("tissue_from_disease", "tissue", "UBERON:0002107", "liver", "MONDO:0002691", null),
        related("cell_type_from_cell_line", "cell_type", "CL:0000066", "epithelial cell", "CVCL:0027", "Hep-G2"),
        related("drug_from_cell_line", "drug", "CHEBI:1", "a drug", "CVCL:0027", "Hep-G2"),
      ],
      experiments: [],
      bioprojects: [],
    })
  }
  const POST = async (_path: string, init: { body: { clauses: Clause[] } }) => {
    state.selects.push(init.body.clauses)
    return ok({ dsl: init.body.clauses.map((clause) => `${clause.field}:"${clause.value}"`).join(" OR "), ast: {}, labels: {} })
  }
  return { ...original, api: { ...original.api, GET, POST } }
})

import { SamplePage } from "~/features/sample/sample-page"

const renderSample = async () => {
  renderWithQuery(
    <MemoryRouter initialEntries={["/entries/SAMD1"]}>
      <SamplePage accession="SAMD1" />
    </MemoryRouter>,
  )
  await screen.findByText("“HepG2”")
}

/** The rows of the Annotations card of a field, by the name of the field: a field with several values has several rows. */
const rowsOf = (name: string) => screen.getAllByText(name, { exact: true }).map((label) => label.parentElement as HTMLElement)
const rowOf = (name: string) => rowsOf(name)[0] as HTMLElement
/** The marks of the related terms of a row: the chips that name an annotation term. */
const marks = (row: HTMLElement) => within(row).queryAllByText(/^From /).map((mark) => mark.textContent)

beforeEach(() => {
  state.related = true
  state.selects = []
})

describe("the related terms on the page of a BioSample", () => {
  it("shows a related term in the row of its target field, with the annotation term that gives it", async () => {
    await renderSample()
    const disease = rowOf("Disease")
    expect(within(disease).getByRole("button", { name: "hepatoblastoma MONDO:0018666" })).toBeInTheDocument()
    expect(marks(disease)).toEqual(["From Hep-G2"])
    // A related term has no extracted value, so the row has no arrow from a value to the term.
    expect(disease).not.toHaveTextContent("→")
    expect(within(rowOf("Cell type")).getByRole("button", { name: "epithelial cell CL:0000066" })).toBeInTheDocument()
  })

  it("shows the related terms of a field under the annotation of the field", async () => {
    await renderSample()
    const tissue = rowOf("Tissue")
    expect(within(tissue).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "liver UBERON:0002107",
      "liver UBERON:0002107",
      "alimentary part of gastrointestinal system UBERON:0005409",
    ])
    expect(tissue).toHaveTextContent(/^Tissue“liver”→liver UBERON:0002107Unique matchliver UBERON:0002107From/)
  })

  it("shows a term that several related term fields give once, with one mark for each annotation term that gives it", async () => {
    await renderSample()
    // The cell line gives liver through two related term fields, and the disease, which has no label, gives it too.
    expect(marks(rowOf("Tissue"))).toEqual(["From Hep-G2", "From MONDO:0002691", "From Hep-G2"])
  })

  it("puts the first related term of a field without a value on the line of the field name", async () => {
    await renderSample()
    const name = screen.getByText("Disease", { exact: true })
    expect(name.nextElementSibling).toHaveTextContent(/^hepatoblastoma MONDO:0018666From Hep-G2$/)
    expect(name.parentElement?.children).toHaveLength(2)
  })

  it("shows no related term in the row of a field that no related term field gives", async () => {
    await renderSample()
    expect(marks(rowOf("Cell line"))).toEqual([])
    expect(within(rowOf("Cell line")).getAllByRole("button")).toHaveLength(1)
  })

  it("shows the related terms of a field with several values once, under the last value", async () => {
    await renderSample()
    const [first, last] = rowsOf("Drug")
    expect(rowsOf("Drug")).toHaveLength(2)
    expect(first).toHaveTextContent(/^Drug“DMSO”→dimethyl sulfoxide CHEBI:28262Unique match$/)
    expect(last).toHaveTextContent(/^Drug“ethanol”→ethanol CHEBI:16236Unique matcha drug CHEBI:1From Hep-G2$/)
  })

  it("shows no related term for a dataset without related term fields", async () => {
    state.related = false
    await renderSample()
    expect(screen.queryByText(/^From /)).toBeNull()
    expect(screen.queryByText("hepatoblastoma")).toBeNull()
    expect(rowOf("Tissue")).toHaveTextContent(/^Tissue“liver”→liver UBERON:0002107Unique match$/)
  })

  it("opens the panel of a related term with where the term comes from before the details of the term", async () => {
    await renderSample()
    await userEvent.click(within(rowOf("Disease")).getByRole("button", { name: "hepatoblastoma MONDO:0018666" }))
    const panel = within(await screen.findByRole("dialog"))
    await panel.findByText("Synonyms")
    const names = ["From cell line", "Relation", "Source", "Synonyms", "Parent terms"]
    expect(names.map((name) => panel.getByText(name).nextElementSibling?.textContent)).toEqual([
      "Hep-G2 CVCL:0027",
      "Hep-G2 is a model of this disease",
      "Cellosaurus, through TogoID",
      "a synonym",
      "a parent",
    ])
    // The page of a BioSample has no condition for the related term to satisfy.
    expect(panel.queryByText("Condition")).toBeNull()
  })

  it("lists every related term field and annotation term that gives the term in its panel", async () => {
    await renderSample()
    await userEvent.click(within(rowOf("Tissue")).getAllByRole("button", { name: "liver UBERON:0002107" })[1] as HTMLElement)
    const panel = within(await screen.findByRole("dialog"))
    expect(panel.getAllByText(/^From /).map((name) => `${name.textContent}: ${name.nextElementSibling?.textContent}`)).toEqual([
      "From cell line: Hep-G2 CVCL:0027",
      "From cell line: Hep-G2 CVCL:0027",
      "From disease: MONDO:0002691 MONDO:0002691",
    ])
    expect(panel.getAllByText("Relation").map((name) => name.nextElementSibling?.textContent)).toEqual([
      "Hep-G2 was derived from this tissue",
      "The disease of Hep-G2 is observed in this tissue",
      "MONDO:0002691 occurs in this tissue",
    ])
  })

  it("links a related term to the BioSamples of the clauses that the api gives for it: the clause on the field, and the clause on each related term field", async () => {
    await renderSample()
    await userEvent.click(within(rowOf("Tissue")).getAllByRole("button", { name: "liver UBERON:0002107" })[1] as HTMLElement)
    const link = await within(await screen.findByRole("dialog")).findByRole("link", { name: /Show BioSamples with this term/ })
    const liver = "UBERON:0002107"
    expect(state.selects.at(-1)).toEqual([
      { field: "tissue", value: liver },
      { field: "tissue_from_cell_line_origin", value: liver },
      { field: "tissue_from_cell_line_disease", value: liver },
      { field: "tissue_from_disease", value: liver },
    ])
    await waitFor(() => expect(new URLSearchParams((link.getAttribute("href") ?? "").split("?")[1]).get("q")).toContain('tissue_from_disease:"UBERON:0002107"'))
  })

  it("links the term of an annotation to the BioSamples of the clause of the annotation alone", async () => {
    await renderSample()
    await userEvent.click(within(rowOf("Tissue")).getAllByRole("button", { name: "liver UBERON:0002107" })[0] as HTMLElement)
    const panel = within(await screen.findByRole("dialog"))
    await panel.findByRole("link", { name: /Show BioSamples with this term/ })
    expect(state.selects.at(-1)).toEqual([{ field: "tissue", value: "UBERON:0002107" }])
    expect(panel.queryByText(/^From /)).toBeNull()
  })

  it("says what the mark of a related term means in the help of the card, only for a dataset with related term fields", async () => {
    await renderSample()
    await userEvent.click(screen.getByRole("button", { name: "About annotation status" }))
    expect(screen.getByRole("tooltip")).toHaveTextContent("Related term The BioSample gets the term from its annotation in another field. The mark names the term of that annotation.")
  })

  it("leaves the mark of a related term out of the help for a dataset without related term fields", async () => {
    state.related = false
    await renderSample()
    await userEvent.click(screen.getByRole("button", { name: "About annotation status" }))
    expect(screen.getByRole("tooltip")).not.toHaveTextContent("Related term")
  })
})
