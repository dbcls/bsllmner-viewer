import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type * as Client from "~/lib/api/client"
import type { Clause } from "~/lib/api/types"

import { newQueryClient, renderWithQuery } from "../query"

type Query = Record<string, string | number | boolean>

const state = vi.hoisted(() => ({
  terms: [] as Query[],
  selects: [] as { q: string | null; clauses: Clause[] }[],
  /** The clauses that the parse of the condition of the page names as selected. */
  selected: [] as Clause[],
}))

const RELATED = [
  { name: "disease_from_cell_line", sourceField: "cell_line", targetField: "disease" },
  { name: "tissue_from_cell_line_origin", sourceField: "cell_line", targetField: "tissue" },
  { name: "tissue_from_cell_line_disease", sourceField: "cell_line", targetField: "tissue" },
  { name: "tissue_from_cell_type", sourceField: "cell_type", targetField: "tissue" },
  { name: "tissue_from_disease", sourceField: "disease", targetField: "tissue" },
]
const FIELDS = ["cell_line", "cell_type", "tissue", "disease"]

vi.mock("~/lib/api/client", async (importOriginal) => {
  const original = await importOriginal<typeof Client>()
  const { ok } = await import("../query")
  const GET = async (path: string, init?: { params?: { query?: Query } }) => {
    const query = init?.params?.query ?? {}
    if (path === "/api/dataset") {
      const term = (name: string) => ({ name, kind: "term", operators: ["eq"], sourceField: null, targetField: null })
      return ok({
        datasetVersion: { name: "test" },
        fields: FIELDS.map((name) => ({ name, ontologies: [], mappedBiosampleCount: 1 })),
        dslFields: [...FIELDS.map(term), ...RELATED.map((field) => ({ ...field, kind: "related_term", operators: ["eq"] }))],
        targetAssays: [],
        assays: [],
        organisms: [],
        ontologies: [],
        totals: { biosample: 100, experiment: 0, bioproject: 0 },
      })
    }
    if (path === "/api/dsl/parse") return ok({ q: query["q"], ast: null, labels: {}, selected: state.selected, keyword: "" })
    if (path === "/api/terms") {
      state.terms.push(query)
      const field = typeof query["field"] === "string" ? query["field"] : "tissue"
      const names = typeof query["related"] === "string" ? query["related"].split(",") : []
      // The first two terms get BioSamples from the related term fields of the request, and the third gets none.
      const terms = [1, 2, 3].map((index) => {
        const termId = `${field}:T${index}`
        const added = names.length > 0 && index < 3 ? 1000 * index * names.length : 0
        return {
          field,
          termId,
          label: `${field} term ${index}`,
          ontology: "o",
          path: [],
          descendantCount: 0,
          count: 10 * index + added,
          relatedCount: added,
          matchedSynonym: null,
          clauses: [{ field, value: termId }, ...names.map((name) => ({ field: name, value: termId }))],
        }
      })
      return ok({ field: query["field"] ?? null, query: query["query"] ?? "", populationQ: null, unit: "biosample", terms })
    }
    if (path === "/api/distribution" && query["limit"] === 1) {
      const field = String(query["field"])
      return ok({ field, total: 100, withoutTerm: 7, withoutTermClauses: [{ field, value: "no_term" }], elements: [] })
    }
    // The other requests never answer. The tests read only the dialog and what it sends.
    return new Promise(() => undefined)
  }
  const POST = async (_path: string, init: { body: { q: string | null; clauses?: Clause[] } }) => {
    state.selects.push({ q: init.body.q, clauses: init.body.clauses ?? [] })
    return ok({ dsl: "answer", ast: null, labels: {}, selected: [], keyword: "" })
  }
  return { ...original, api: { ...original.api, GET, POST } }
})

import { TermPicker } from "~/features/workspace/term-picker/term-picker"
import { WorkspacePage } from "~/features/workspace/workspace-page"

beforeEach(() => {
  state.terms = []
  state.selects = []
  state.selected = []
})

const dialog = () => within(screen.getByRole("dialog", { name: "Add a term" }))
const switches = () => dialog().queryAllByRole("switch")
const flip = (name: string) => userEvent.click(dialog().getByText(name, { exact: true }))
const chooseField = async (name: string) => {
  await userEvent.click(dialog().getByRole("combobox", { name: "Field" }))
  await userEvent.click(screen.getByRole("option", { name }))
}
/** The row of a found term, by the label of the term. */
const row = async (label: string) => (await dialog().findByText(label)).closest("button") as HTMLElement
const lastTerms = () => state.terms.at(-1) ?? {}

describe("the switches of the related term fields in the Add term dialog", () => {
  const renderPicker = (isSelected: (clauses: Clause[]) => boolean = () => false, onPick: (clauses: Clause[]) => void = vi.fn()) =>
    renderWithQuery(<TermPicker open onClose={vi.fn()} fields={FIELDS} related={RELATED} q="drug:X" isSelected={isSelected} onPick={onPick} />)

  it("shows no switch while it searches every field, and the switches of a chosen field, all off", async () => {
    renderPicker()
    await row("tissue term 1")
    expect(switches()).toHaveLength(0)
    expect(dialog().queryByRole("group", { name: "Related" })).toBeNull()
    await chooseField("Tissue")
    const group = within(await dialog().findByRole("group", { name: "Related" }))
    expect(group.getAllByRole("switch").map((element) => [element.closest("label")?.textContent, (element as HTMLInputElement).checked])).toEqual([
      ["Cell lines (origin)", false],
      ["Cell lines (disease)", false],
      ["Cell types", false],
      ["Diseases", false],
    ])
    await chooseField("Disease")
    await waitFor(() => expect(switches().map((element) => element.closest("label")?.textContent)).toEqual(["Cell lines"]))
  })

  it("shows no switch for a field without a related term field", async () => {
    renderPicker()
    await chooseField("Cell line")
    await row("cell_line term 1")
    expect(switches()).toHaveLength(0)
    expect(dialog().queryByText("Related:")).toBeNull()
  })

  it("has a help beside the switches, and none where it shows no switch", async () => {
    const help = () => dialog().queryByRole("button", { name: "About related terms" })
    renderPicker()
    await row("tissue term 1")
    expect(help()).toBeNull()
    await chooseField("Tissue")
    await waitFor(() => expect(help()).not.toBeNull())
    await chooseField("Cell line")
    await waitFor(() => expect(help()).toBeNull())
  })

  it("says in the help what a switch does, with an example on the first switch of the chosen field, and what a picked term gets", async () => {
    renderPicker()
    await chooseField("Tissue")
    await userEvent.click(await dialog().findByRole("button", { name: "About related terms" }))
    const bubble = dialog().getByRole("tooltip")
    expect([...bubble.children].map((sentence) => sentence.textContent)).toEqual([
      "A Related switch also matches the BioSamples that get the term from their annotation in another field.",
      "For example, Cell lines (origin) under a tissue term also matches the BioSamples that get the term from their cell line.",
      "A term that you pick has the switches that are on. +N is the count of BioSamples that these switches add to the term.",
    ])
    // The dialog cuts what leaves it, and the help is at its right edge, so the bubble ends at the right edge of the help.
    expect(bubble).toHaveClass("right-0")
  })

  it("searches without related term fields while every switch is off", async () => {
    renderPicker()
    await chooseField("Tissue")
    await row("tissue term 1")
    for (const query of state.terms) expect(query).not.toHaveProperty("related")
    expect((await row("tissue term 1")).textContent).not.toContain("+")
  })

  it("searches with the related term fields that are on, in the order of the dataset, and without one that is turned off again", async () => {
    renderPicker()
    await chooseField("Tissue")
    await flip("Cell types")
    await waitFor(() => expect(lastTerms()).toMatchObject({ field: "tissue", related: "tissue_from_cell_type", q: "drug:X", facetSelfExclude: true }))
    await flip("Cell lines (origin)")
    await waitFor(() => expect(lastTerms()["related"]).toBe("tissue_from_cell_line_origin,tissue_from_cell_type"))
    await flip("Cell types")
    await waitFor(() => expect(lastTerms()["related"]).toBe("tissue_from_cell_line_origin"))
    await flip("Cell lines (origin)")
    await waitFor(() => expect(lastTerms()).not.toHaveProperty("related"))
  })

  it("shows what the related term fields add before the count of a term, and only the count of a term that they add nothing to", async () => {
    renderPicker()
    await chooseField("Tissue")
    await flip("Cell types")
    await waitFor(async () => expect(await row("tissue term 1")).toHaveTextContent(/tissue:T1\+1,0001,010$/))
    expect(await row("tissue term 2")).toHaveTextContent(/tissue:T2\+2,0002,020$/)
    expect(await row("tissue term 3")).toHaveTextContent(/tissue:T330$/)
  })

  it("picks a term with the clauses on the related term fields that are on", async () => {
    const onPick = vi.fn()
    renderPicker(undefined, onPick)
    await chooseField("Tissue")
    await flip("Cell types")
    await flip("Diseases")
    await waitFor(() => expect(lastTerms()["related"]).toBe("tissue_from_cell_type,tissue_from_disease"))
    await waitFor(async () => expect(await row("tissue term 2")).toHaveTextContent("+4,000"))
    await userEvent.click(await row("tissue term 2"))
    expect(onPick).toHaveBeenCalledExactlyOnceWith([
      { field: "tissue", value: "tissue:T2" },
      { field: "tissue_from_cell_type", value: "tissue:T2" },
      { field: "tissue_from_disease", value: "tissue:T2" },
    ])
  })

  it("picks the BioSamples without a term with their own clause, whatever switches are on", async () => {
    const onPick = vi.fn()
    renderPicker(undefined, onPick)
    await chooseField("Tissue")
    await flip("Cell types")
    await userEvent.click(await dialog().findByRole("button", { name: /No term.*7/ }))
    expect(onPick).toHaveBeenCalledExactlyOnceWith([{ field: "tissue", value: "no_term" }])
  })

  it("marks a term as in the condition only while the condition has every clause of the term", async () => {
    // The condition has the first tissue term, without a clause on a related term field.
    renderPicker((clauses) => clauses.every((clause) => clause.field === "tissue" && clause.value === "tissue:T1"))
    await chooseField("Tissue")
    expect(await row("tissue term 1")).toHaveTextContent("✓ in condition")
    await flip("Cell types")
    await waitFor(async () => expect(await row("tissue term 1")).toHaveTextContent("+1,000"))
    expect(dialog().queryByText("✓ in condition")).toBeNull()
  })

  it("turns the switches off when the field changes", async () => {
    renderPicker()
    await chooseField("Tissue")
    await flip("Diseases")
    await waitFor(() => expect(lastTerms()["related"]).toBe("tissue_from_disease"))
    await chooseField("Disease")
    await row("disease term 1")
    expect(lastTerms()).not.toHaveProperty("related")
    await chooseField("Tissue")
    await row("tissue term 1")
    expect(switches().every((element) => !(element as HTMLInputElement).checked)).toBe(true)
    expect(lastTerms()).toMatchObject({ field: "tissue" })
    expect(lastTerms()).not.toHaveProperty("related")
  })

  it("starts with every field and no switch whenever the dialog opens again", async () => {
    const picker = (open: boolean) => <TermPicker open={open} onClose={vi.fn()} fields={FIELDS} related={RELATED} q={null} isSelected={() => false} onPick={vi.fn()} />
    const { rerender } = renderWithQuery(picker(true))
    await chooseField("Tissue")
    await flip("Cell types")
    await waitFor(() => expect(lastTerms()["related"]).toBe("tissue_from_cell_type"))
    rerender(picker(false))
    rerender(picker(true))
    await waitFor(() => expect(lastTerms()).not.toHaveProperty("field"))
    expect(switches()).toHaveLength(0)
    // The field that was chosen before has its switches off again.
    await chooseField("Tissue")
    await row("tissue term 1")
    expect(switches()).toHaveLength(4)
    expect(switches().every((element) => !(element as HTMLInputElement).checked)).toBe(true)
    expect(lastTerms()).not.toHaveProperty("related")
  })
})

describe("a term picked in the Add term dialog of the workspace", () => {
  const T1: Clause = { field: "tissue", value: "tissue:T1" }
  const T1_ORIGIN: Clause = { field: "tissue_from_cell_line_origin", value: "tissue:T1" }
  const T1_CELL_TYPE: Clause = { field: "tissue_from_cell_type", value: "tissue:T1" }
  const Q = "the condition"

  const open = async () => {
    render(
      <QueryClientProvider client={newQueryClient()}>
        <MemoryRouter initialEntries={[`/entries?q=${encodeURIComponent(Q)}`]}>
          <WorkspacePage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await userEvent.click(await screen.findByRole("button", { name: "Add term" }))
    await chooseField("Tissue")
  }
  const sent = () => state.selects.at(-1)?.clauses ?? []
  const byField = (a: Clause, b: Clause) => a.field.localeCompare(b.field)

  it("goes into the condition with the clauses on the related term fields that are on", async () => {
    await open()
    await flip("Cell types")
    await waitFor(async () => expect(await row("tissue term 1")).toHaveTextContent("+1,000"))
    await userEvent.click(await row("tissue term 1"))
    await waitFor(() => expect(state.selects).toHaveLength(1))
    expect(state.selects[0]).toEqual({ q: Q, clauses: [T1, T1_CELL_TYPE] })
  })

  it("gets the clause of a switch that is on when the condition has the term without that clause", async () => {
    state.selected = [T1, T1_ORIGIN]
    await open()
    await flip("Cell types")
    await waitFor(async () => expect(await row("tissue term 1")).toHaveTextContent("+1,000"))
    expect(await row("tissue term 1")).not.toHaveTextContent("✓ in condition")
    await userEvent.click(await row("tissue term 1"))
    await waitFor(() => expect(state.selects).toHaveLength(1))
    expect(sent()).toEqual([T1, T1_CELL_TYPE])
  })

  it("leaves the condition with every clause on a related term field with the term, also one whose switch is off in the dialog", async () => {
    state.selected = [T1, T1_ORIGIN, T1_CELL_TYPE]
    await open()
    await flip("Cell types")
    await waitFor(async () => expect(await row("tissue term 1")).toHaveTextContent("✓ in condition"))
    await userEvent.click(await row("tissue term 1"))
    await waitFor(() => expect(state.selects).toHaveLength(1))
    expect([...sent()].sort(byField)).toEqual([T1, T1_ORIGIN, T1_CELL_TYPE].sort(byField))
  })

  it("leaves the condition alone, without the clauses of another term on the related term fields", async () => {
    const T2_ORIGIN: Clause = { field: "tissue_from_cell_line_origin", value: "tissue:T2" }
    state.selected = [T1, T1_ORIGIN, { field: "tissue", value: "tissue:T2" }, T2_ORIGIN]
    await open()
    await waitFor(async () => expect(await row("tissue term 1")).toHaveTextContent("✓ in condition"))
    await userEvent.click(await row("tissue term 1"))
    await waitFor(() => expect(state.selects).toHaveLength(1))
    expect([...sent()].sort(byField)).toEqual([T1, T1_ORIGIN].sort(byField))
  })
})
