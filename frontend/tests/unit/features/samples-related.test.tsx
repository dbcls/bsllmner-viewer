import { fireEvent, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type * as Client from "~/lib/api/client"
import { DEFAULTS } from "~/lib/workspace-state"

import { renderWithQuery } from "../query"

const state = vi.hoisted(() => ({
  /** Whether the dataset has related term fields. */
  related: true,
  /** The IDs of the terms whose details the screen asked for. */
  termRequests: [] as string[],
}))

vi.mock("~/lib/api/client", async (importOriginal) => {
  const original = await importOriginal<typeof Client>()
  const { ok } = await import("../query")
  const base = { title: "t", organism: null, libraryStrategy: [], bioprojects: [], datePublished: null }
  const related = (field: string, termId: string, label: string, sourceTermId: string, sourceLabel: string, satisfied: string[]) => ({
    field,
    termId,
    label,
    sourceTermId,
    sourceLabel,
    satisfiedClauses: satisfied.map((value) => ({ field, value })),
  })
  const mapped = (value: string, termId: string, label: string) => ({ value, termId, label, status: "mapped_exact" })
  const GET = async (path: string, init?: { params?: { path?: { termId?: string } } }) => {
    if (path === "/api/entries/{type}") {
      const items = [
        // Two related term fields give the same tissue, from the same cell line.
        {
          ...base,
          identifier: "SAMD1",
          annotations: { cell_line: [mapped("HepG2", "CVCL:0027", "Hep-G2")], tissue: [], disease: [] },
          relatedTerms: [
            related("tissue_from_cell_line_origin", "UBERON:0002107", "liver", "CVCL:0027", "Hep-G2", ["UBERON:0002107"]),
            related("tissue_from_cell_line_disease", "UBERON:0002107", "liver", "CVCL:0027", "Hep-G2", ["UBERON:0002107"]),
          ],
        },
        // An annotation and a related term in one field. The related term satisfies two clauses of the condition.
        {
          ...base,
          identifier: "SAMD2",
          annotations: { cell_line: [mapped("MCF7", "CVCL:0031", "MCF-7")], tissue: [], disease: [mapped("adenocarcinoma", "MONDO:0004970", "adenocarcinoma")] },
          relatedTerms: [related("disease_from_cell_line", "MONDO:0004953", "invasive ductal breast carcinoma", "CVCL:0031", "MCF-7", ["MONDO:0007254", "MONDO:0004992"])],
        },
        { ...base, identifier: "SAMD3", annotations: { cell_line: [], tissue: [mapped("liver", "UBERON:0002107", "liver")], disease: [] }, relatedTerms: [] },
      ]
      return ok({ items, pagination: { page: 1, perPage: 20, total: 3 } })
    }
    if (path === "/api/terms/{termId}") {
      const termId = init?.params?.path?.termId ?? ""
      state.termRequests.push(termId)
      return ok({ termId, label: "a label", ontology: { prefix: "UBERON", name: "Uberon" }, synonyms: ["a synonym"], parents: [{ termId: "P:1", label: "a parent" }], url: `https://example.org/${termId}` })
    }
    const field = (name: string) => ({ name, multiValued: false, ontologies: [], mappedBiosampleCount: 1 })
    const term = (name: string) => ({ name, kind: "term", operators: ["eq"], sourceField: null, targetField: null })
    const relatedField = (name: string, sourceField: string, targetField: string) => ({ name, kind: "related_term", operators: ["eq"], sourceField, targetField })
    const fields = ["cell_line", "tissue", "disease"]
    return ok({
      fields: fields.map(field),
      dslFields: [
        ...fields.map(term),
        ...(state.related
          ? [
            relatedField("disease_from_cell_line", "cell_line", "disease"),
            relatedField("tissue_from_cell_line_origin", "cell_line", "tissue"),
            relatedField("tissue_from_cell_line_disease", "cell_line", "tissue"),
          ]
          : []),
      ],
      totals: { biosample: 3 },
      ontologies: [],
      targetAssays: [],
    })
  }
  return { ...original, api: { ...original.api, GET } }
})

import { SamplesTab } from "~/features/workspace/samples/samples-tab"

/** The labels of the terms of the condition, as its parse gives them. The condition has no label for cancer. */
const LABELS = { "UBERON:0002107": "liver", "MONDO:0007254": "breast cancer" }

const renderTab = () =>
  renderWithQuery(
    <MemoryRouter initialEntries={["/entries"]}>
      <Routes>
        <Route path="/entries" element={<SamplesTab state={DEFAULTS} labels={LABELS} onPage={vi.fn()} onPastEnd={vi.fn()} onPerPage={vi.fn()} search="" />} />
        <Route path="/entries/:accession" element={<p>the sample page</p>} />
      </Routes>
    </MemoryRouter>,
  )

/** The cell of a field in the row of a BioSample. The columns before the annotation fields are six. */
const cell = async (accession: string, field: "cell_line" | "tissue" | "disease") => {
  const row = (await screen.findByText(accession)).closest("tr") as HTMLElement
  return within(row).getAllByRole("cell")[6 + ["cell_line", "tissue", "disease"].indexOf(field)] as HTMLElement
}

/** Rests the pointer on a related term until its panel opens. */
const hover = async (term: HTMLElement) => {
  fireEvent.mouseEnter(term)
  return within(await screen.findByRole("dialog"))
}

beforeEach(() => {
  state.related = true
  state.termRequests = []
})

describe("the related terms in the Samples table", () => {
  it("names the mark of a related term in the legend and in its help", async () => {
    renderTab()
    await screen.findByText("SAMD1")
    const legend = (screen.getByText("Status:").parentElement as HTMLElement).textContent
    expect(legend).toBe("Status:Unique matchLLM selectedNo candidateRejectedRelated term")
    await userEvent.click(screen.getByRole("button", { name: "About annotation status" }))
    expect(screen.getByRole("tooltip")).toHaveTextContent("Related term The BioSample gets the term from its annotation in another field. A cell shows the related terms that the condition matches.")
  })

  it("has no mark of a related term in the legend or in its help for a dataset without related term fields", async () => {
    state.related = false
    renderTab()
    await screen.findByText("SAMD1")
    expect((screen.getByText("Status:").parentElement as HTMLElement).textContent).toBe("Status:Unique matchLLM selectedNo candidateRejected")
    await userEvent.click(screen.getByRole("button", { name: "About annotation status" }))
    expect(screen.getByRole("tooltip")).not.toHaveTextContent("Related term")
  })

  it("shows a related term in the column of its target field, with the mark of a related term", async () => {
    renderTab()
    const tissue = await cell("SAMD1", "tissue")
    expect(within(tissue).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["liver"])
    expect(within(tissue).getByRole("img", { name: "Related term" })).toBeInTheDocument()
    expect((await cell("SAMD1", "disease")).textContent).toBe("")
    expect(within(await cell("SAMD1", "cell_line")).queryByRole("img", { name: "Related term" })).toBeNull()
  })

  it("shows a term that two related term fields give once", async () => {
    renderTab()
    expect(within(await cell("SAMD1", "tissue")).getAllByText("liver")).toHaveLength(1)
  })

  it("shows the related terms of a field after its annotations", async () => {
    renderTab()
    const disease = await cell("SAMD2", "disease")
    expect(within(disease).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["adenocarcinoma", "invasive ductal breast carcinoma"])
    expect(within(disease).getAllByRole("img").map((mark) => mark.getAttribute("aria-label"))).toEqual(["Unique match", "Related term"])
  })

  it("shows nothing of a related term in a row without one", async () => {
    renderTab()
    const tissue = await cell("SAMD3", "tissue")
    expect(within(tissue).getAllByRole("img").map((mark) => mark.getAttribute("aria-label"))).toEqual(["Unique match"])
  })

  it("shows no related term for a dataset without related term fields", async () => {
    state.related = false
    renderTab()
    expect((await cell("SAMD1", "tissue")).textContent).toBe("")
    expect(within(await cell("SAMD2", "disease")).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["adenocarcinoma"])
  })

  it("opens a panel on a related term that says where the term comes from and which terms of the condition it satisfies", async () => {
    renderTab()
    const panel = await hover(within(await cell("SAMD2", "disease")).getByText("invasive ductal breast carcinoma"))
    const rows = (name: string) => panel.getAllByText(name).map((element) => element.nextElementSibling?.textContent)
    expect(rows("From cell line")).toEqual(["MCF-7 CVCL:0031"])
    expect(rows("Relation")).toEqual(["MCF-7 is a model of this disease"])
    // The condition has no label for the second term, so its ID stands for it.
    expect(rows("Condition")).toEqual(["breast cancer is an upper termMONDO:0004992 is an upper term"])
    expect(rows("Source")).toEqual(["Cellosaurus, through TogoID"])
    expect(panel.getByText("MONDO:0004953")).toBeInTheDocument()
  })

  it("lists every related term field that gives the term in the panel", async () => {
    renderTab()
    const panel = await hover(within(await cell("SAMD1", "tissue")).getByText("liver"))
    const rows = (name: string) => panel.getAllByText(name).map((element) => element.nextElementSibling?.textContent)
    expect(rows("From cell line")).toEqual(["Hep-G2 CVCL:0027", "Hep-G2 CVCL:0027"])
    expect(rows("Relation")).toEqual(["Hep-G2 was derived from this tissue", "The disease of Hep-G2 is observed in this tissue"])
    expect(rows("Condition")).toEqual(["liver is the same term", "liver is the same term"])
  })

  it("asks for the details of a related term only when its panel opens, and shows the link to the site of its ontology without the synonyms and the parent terms", async () => {
    renderTab()
    const term = within(await cell("SAMD1", "tissue")).getByText("liver")
    expect(state.termRequests).toEqual([])
    const panel = await hover(term)
    expect(await panel.findByRole("link", { name: /Uberon/ })).toHaveAttribute("href", "https://example.org/UBERON:0002107")
    expect(state.termRequests).toEqual(["UBERON:0002107"])
    expect(panel.queryByText("Synonyms")).toBeNull()
    expect(panel.queryByText("Parent terms")).toBeNull()
  })

  it("gives a related term no title, because its panel shows the whole label", async () => {
    renderTab()
    const term = within(await cell("SAMD2", "disease")).getByText("invasive ductal breast carcinoma")
    expect(term.closest("[title]")).toBeNull()
  })

  it("opens the sample page for a click on a related term, and not for a click in its panel", async () => {
    renderTab()
    const term = within(await cell("SAMD1", "tissue")).getByText("liver")
    const panel = await hover(term)
    await userEvent.click(panel.getAllByText("Relation")[0] as HTMLElement)
    expect(screen.queryByText("the sample page")).toBeNull()
    await userEvent.click(term)
    expect(await screen.findByText("the sample page")).toBeInTheDocument()
  })
})
