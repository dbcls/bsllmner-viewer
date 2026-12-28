import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type * as Client from "~/lib/api/client"
import type { AstNode, Clause } from "~/lib/api/types"

import { wrapper } from "../query"

type Query = Record<string, string | number | boolean>
type Parsed = { ast: AstNode | null; labels: Record<string, string>; selected: Clause[]; keyword: string }

const state = vi.hoisted(() => ({
  parse: { ast: null, labels: {}, selected: [], keyword: "" } as Parsed,
  distributions: [] as Query[],
  selects: [] as { q: string | null; clauses: Clause[] }[],
  /** What each related term field adds to each term, by the name of the field and the term. */
  added: {} as Record<string, Record<string, number>>,
  /** The counts of the related term fields never arrive, or fail. */
  counts: "ok" as "ok" | "pending" | "failed",
  /** Whether the dataset has related term fields. */
  relatedFields: true,
}))

vi.mock("~/lib/api/client", async (importOriginal) => {
  const original = await importOriginal<typeof Client>()
  const { ok, failure } = await import("../query")
  const term = (name: string) => ({ name, kind: "term", operators: ["eq"], sourceField: null, targetField: null })
  const related = (name: string, sourceField: string, targetField: string) => ({ name, kind: "related_term", operators: ["eq"], sourceField, targetField })
  const GET = async (path: string, init?: { params?: { query?: Query } }) => {
    const query = init?.params?.query ?? {}
    if (path === "/api/dataset") {
      return ok({
        datasetVersion: { name: "test" },
        fields: ["cell_line", "disease", "tissue"].map((name) => ({ name, ontologies: [], mappedBiosampleCount: 1 })),
        dslFields: [
          term("cell_line"),
          term("disease"),
          term("tissue"),
          ...(state.relatedFields
            ? [
              related("disease_from_cell_line", "cell_line", "disease"),
              related("tissue_from_cell_line_origin", "cell_line", "tissue"),
              related("tissue_from_cell_line_disease", "cell_line", "tissue"),
              related("tissue_from_disease", "disease", "tissue"),
            ]
            : []),
        ],
        targetAssays: [],
        assays: [],
        organisms: [],
        ontologies: [],
        totals: { biosample: 100, experiment: 0, bioproject: 0 },
      })
    }
    if (path === "/api/dsl/parse") return ok({ q: query["q"], ...state.parse })
    if (path === "/api/distribution") {
      state.distributions.push(query)
      const name = query["related"]
      if (typeof name !== "string") return ok({ field: query["field"], elements: [], total: 0 })
      if (state.counts === "pending") return new Promise(() => undefined)
      if (state.counts === "failed") return failure(500)
      const elements = String(query["elements"])
        .split(",")
        .map((value) => ({ value, label: value, count: 1000, relatedCount: state.added[name]?.[value] ?? 0, clauses: [] }))
      return ok({ field: query["field"], elements, total: 0 })
    }
    return new Promise(() => undefined)
  }
  const POST = async (_path: string, init: { body: { q: string | null; clauses?: Clause[] } }) => {
    state.selects.push({ q: init.body.q, clauses: init.body.clauses ?? [] })
    return ok({ dsl: "answer", ast: null, labels: {}, selected: [], keyword: "" })
  }
  return { ...original, api: { ...original.api, GET, POST } }
})

import { ConditionBar } from "~/features/workspace/condition-bar"
import { ConditionPanel } from "~/features/workspace/condition-panel"
import { useCondition } from "~/features/workspace/use-condition"
import { DEFAULTS } from "~/lib/workspace-state"

const LIVER: Clause = { field: "tissue", value: "UBERON:1" }
const KIDNEY: Clause = { field: "tissue", value: "UBERON:2" }
const LIVER_ORIGIN: Clause = { field: "tissue_from_cell_line_origin", value: "UBERON:1" }
const LIVER_DISEASE: Clause = { field: "tissue_from_disease", value: "UBERON:1" }
const KIDNEY_ORIGIN: Clause = { field: "tissue_from_cell_line_origin", value: "UBERON:2" }
const CANCER: Clause = { field: "disease", value: "MONDO:1" }
const CANCER_CELL_LINE: Clause = { field: "disease_from_cell_line", value: "MONDO:1" }
const LABELS = { "UBERON:1": "liver", "UBERON:2": "kidney", "MONDO:1": "breast cancer", "CVCL:1": "MCF-7" }
const Q = "the condition"

const leaf = (clause: Clause): AstNode => ({ field: clause.field, op: "eq", value: clause.value ?? "" })
const or = (...clauses: Clause[]): AstNode => ({ op: "OR", rules: clauses.map(leaf) })
const and = (...rules: AstNode[]): AstNode => ({ op: "AND", rules })

/** The parse of the condition `Q`: every clause of the tree is selected. */
const parsed = (ast: AstNode, selected: Clause[]) => {
  state.parse = { ast, labels: LABELS, selected, keyword: "" }
}

const Workspace = () => {
  const condition = useCondition(Q, vi.fn(), () => ({ ...DEFAULTS, q: Q }))
  return (
    <MemoryRouter>
      <ConditionBar q={Q} condition={condition} onShare={async () => true} onApi={() => undefined} exportMenu={null} />
      <ConditionPanel q={Q} condition={condition} onAddTerm={() => undefined} />
    </MemoryRouter>
  )
}

const open = async () => {
  render(<Workspace />, { wrapper })
  await screen.findAllByRole("button", { name: /^Remove / })
}

const bar = () => within(screen.getByRole("region", { name: "Condition" }))
const panel = () => within(screen.getByRole("complementary"))
const relatedRequests = () => state.distributions.filter((query) => query["related"] !== undefined)

beforeEach(() => {
  state.parse = { ast: null, labels: {}, selected: [], keyword: "" }
  state.distributions = []
  state.selects = []
  state.added = {}
  state.counts = "ok"
  state.relatedFields = true
})

describe("the help of the related term fields in the condition panel", () => {
  const help = () => panel().queryByRole("button", { name: "About related terms" })

  it("is beside the heading of the terms, also before the condition has a term with a switch", async () => {
    const mcf7: Clause = { field: "cell_line", value: "CVCL:1" }
    parsed(leaf(mcf7), [mcf7])
    await open()
    expect(panel().queryByRole("switch")).toBeNull()
    expect(help()?.parentElement?.parentElement).toContainElement(panel().getByRole("heading", { name: "Annotation terms" }))
  })

  it("says what a switch does, with an example on the first related term field of the dataset, and what the number beside a switch counts", async () => {
    parsed(leaf(LIVER), [LIVER])
    await open()
    await userEvent.click(help() as HTMLElement)
    expect([...screen.getByRole("tooltip").children].map((sentence) => sentence.textContent)).toEqual([
      "A term of the condition can have Related switches under it. A Related switch also matches the BioSamples that get the term from their annotation in another field.",
      "For example, Cell lines under a disease term also matches the BioSamples that get the term from their cell line.",
      "The number beside a switch is the count of BioSamples that the switch adds.",
    ])
  })

  it("is not shown for a dataset without related term fields", async () => {
    state.relatedFields = false
    parsed(leaf(LIVER), [LIVER])
    await open()
    expect(panel().getByRole("heading", { name: "Annotation terms" })).toBeInTheDocument()
    expect(help()).toBeNull()
    expect(panel().queryByRole("switch")).toBeNull()
  })
})

describe("the switches of the related term fields in the condition panel", () => {
  it("shows a switch under a term for each related term field of the field of the term, on when the condition has its clause", async () => {
    parsed(and(or(LIVER, LIVER_ORIGIN), leaf(CANCER)), [LIVER, LIVER_ORIGIN, CANCER])
    await open()
    await waitFor(() => expect(panel().getAllByRole("switch")).toHaveLength(4))
    expect(panel().getByRole("switch", { name: "Cell lines (origin) for liver" })).toBeChecked()
    expect(panel().getByRole("switch", { name: "Cell lines (disease) for liver" })).not.toBeChecked()
    expect(panel().getByRole("switch", { name: "Diseases for liver" })).not.toBeChecked()
    expect(panel().getByRole("switch", { name: "Cell lines for breast cancer" })).not.toBeChecked()
    expect(panel().getAllByText("Related")).toHaveLength(2)
  })

  it("shows the switches of each term of a field under that term", async () => {
    parsed(or(LIVER, KIDNEY, KIDNEY_ORIGIN), [LIVER, KIDNEY, KIDNEY_ORIGIN])
    await open()
    await waitFor(() => expect(panel().getAllByRole("switch")).toHaveLength(6))
    expect(panel().getByRole("switch", { name: "Cell lines (origin) for liver" })).not.toBeChecked()
    expect(panel().getByRole("switch", { name: "Cell lines (origin) for kidney" })).toBeChecked()
    const names = panel().getAllByRole("switch").map((element) => element.getAttribute("aria-label"))
    expect(names.slice(0, 3).every((name) => name?.endsWith("for liver"))).toBe(true)
    expect(names.slice(3).every((name) => name?.endsWith("for kidney"))).toBe(true)
  })

  it("shows no switch for a term of a field without a related term field, and for the BioSamples without a term", async () => {
    const mcf7: Clause = { field: "cell_line", value: "CVCL:1" }
    const noTerm: Clause = { field: "disease", value: "no_term" }
    parsed(and(leaf(mcf7), leaf(noTerm)), [mcf7, noTerm])
    await open()
    expect(panel().getByRole("button", { name: "Remove Cell line: MCF-7" })).toBeInTheDocument()
    expect(panel().getByRole("button", { name: "Remove Disease: No term" })).toBeInTheDocument()
    expect(panel().queryByRole("switch")).toBeNull()
    expect(panel().queryByText("Related")).toBeNull()
    expect(relatedRequests()).toEqual([])
  })

  it("asks what each related term field adds to every term of the field in one request, in BioSamples and with self-exclusion", async () => {
    parsed(or(LIVER, KIDNEY), [LIVER, KIDNEY])
    await open()
    await waitFor(() => expect(relatedRequests()).toHaveLength(3))
    expect(relatedRequests()).toEqual(
      ["tissue_from_cell_line_origin", "tissue_from_cell_line_disease", "tissue_from_disease"].map((related) => ({
        field: "tissue",
        q: Q,
        unit: "biosample",
        facetSelfExclude: true,
        elements: "UBERON:1,UBERON:2",
        related,
      })),
    )
  })

  it("shows the related count of the api for the term beside each switch, as the description of the switch", async () => {
    state.added = { tissue_from_cell_line_origin: { "UBERON:1": 26930, "UBERON:2": 7 }, tissue_from_disease: { "UBERON:1": 7483 } }
    parsed(or(LIVER, KIDNEY, LIVER_ORIGIN), [LIVER, KIDNEY, LIVER_ORIGIN])
    await open()
    await waitFor(() => expect(panel().getByRole("switch", { name: "Cell lines (origin) for liver" })).toHaveAccessibleDescription("+26,930"))
    expect(panel().getByRole("switch", { name: "Cell lines (origin) for kidney" })).toHaveAccessibleDescription("+7")
    expect(panel().getByRole("switch", { name: "Diseases for liver" })).toHaveAccessibleDescription("+7,483")
    expect(panel().getByRole("switch", { name: "Diseases for kidney" })).toHaveAccessibleDescription("+0")
  })

  it("shows a dash in place of a count that could not be loaded, and nothing to read while a count loads", async () => {
    state.counts = "failed"
    parsed(leaf(CANCER), [CANCER])
    await open()
    await waitFor(() => expect(panel().getByRole("switch", { name: "Cell lines for breast cancer" })).toHaveAccessibleDescription("–"))
  })

  it("keeps the switch usable while its count loads", async () => {
    state.counts = "pending"
    parsed(leaf(CANCER), [CANCER])
    await open()
    const toggle = await panel().findByRole("switch", { name: "Cell lines for breast cancer" })
    expect(toggle).toHaveAccessibleDescription("")
    await userEvent.click(toggle)
    await waitFor(() => expect(state.selects).toEqual([{ q: Q, clauses: [CANCER_CELL_LINE] }]))
  })

  it("toggles the clause on the related term field with the term, through the select of the api", async () => {
    parsed(or(LIVER, LIVER_ORIGIN), [LIVER, LIVER_ORIGIN])
    await open()
    await userEvent.click(await panel().findByRole("switch", { name: "Diseases for liver" }))
    await waitFor(() => expect(state.selects).toHaveLength(1))
    await userEvent.click(panel().getByRole("switch", { name: "Cell lines (origin) for liver" }))
    await waitFor(() => expect(state.selects).toHaveLength(2))
    expect(state.selects.map((select) => select.clauses)).toEqual([[LIVER_DISEASE], [LIVER_ORIGIN]])
  })

  it("removes the related term clauses of a term together with the term", async () => {
    parsed(or(LIVER, KIDNEY, LIVER_ORIGIN, KIDNEY_ORIGIN, LIVER_DISEASE), [LIVER, KIDNEY, LIVER_ORIGIN, KIDNEY_ORIGIN, LIVER_DISEASE])
    await open()
    await userEvent.click(panel().getByRole("button", { name: "Remove Tissue: liver" }))
    await waitFor(() => expect(state.selects).toHaveLength(1))
    expect(state.selects[0]?.clauses).toEqual([LIVER, LIVER_ORIGIN, LIVER_DISEASE])
  })
})

describe("the terms with related term clauses in the condition bar", () => {
  it("shows one chip for a term, marked with the related term fields that the condition has for the term", async () => {
    parsed(and(or(LIVER, KIDNEY, LIVER_ORIGIN, LIVER_DISEASE), or(CANCER, CANCER_CELL_LINE)), [LIVER, KIDNEY, LIVER_ORIGIN, LIVER_DISEASE, CANCER, CANCER_CELL_LINE])
    await open()
    await waitFor(() => expect(bar().getByText("Related: cell lines (origin), diseases")).toBeInTheDocument())
    expect(bar().getByText("Related: cell lines")).toBeInTheDocument()
    expect(bar().getAllByRole("button", { name: /^Remove / }).map((button) => button.getAttribute("aria-label"))).toEqual(["Remove liver", "Remove kidney", "Remove breast cancer"])
    expect(bar().getAllByText(/^Related: /)).toHaveLength(2)
    expect(bar().queryByText("Expression")).toBeNull()
  })

  it("draws the mark in the chip of its term, beside the label and not in the label, whose overflow would clip the border of the mark", async () => {
    parsed(and(or(LIVER, KIDNEY, LIVER_ORIGIN), leaf(CANCER)), [LIVER, KIDNEY, LIVER_ORIGIN, CANCER])
    await open()
    const mark = await bar().findByText("Related: cell lines (origin)")
    const remove = bar().getByRole("button", { name: "Remove liver" })
    // The chip of the term holds the label, the mark, and the remove button, in this order.
    expect(mark.parentElement).toBe(remove.parentElement)
    expect(mark.previousElementSibling).toHaveTextContent(/^liver UBERON:1$/)
    expect(mark.nextElementSibling).toBe(remove)
    expect(mark.closest(".truncate")).toBeNull()
  })

  it("removes the related term clauses of a term together with the chip of the term", async () => {
    parsed(or(LIVER, KIDNEY, LIVER_ORIGIN, KIDNEY_ORIGIN), [LIVER, KIDNEY, LIVER_ORIGIN, KIDNEY_ORIGIN])
    await open()
    await waitFor(() => expect(bar().getAllByText(/^Related: /)).toHaveLength(2))
    await userEvent.click(bar().getByRole("button", { name: "Remove kidney" }))
    await waitFor(() => expect(state.selects).toHaveLength(1))
    expect(state.selects[0]?.clauses).toEqual([KIDNEY, KIDNEY_ORIGIN])
  })

  it("shows a related term clause without the clause of the term as an expression, and no switch for it", async () => {
    parsed(and(leaf(LIVER), leaf(CANCER_CELL_LINE)), [LIVER, CANCER_CELL_LINE])
    await open()
    await waitFor(() => expect(bar().getByText("Expression")).toBeInTheDocument())
    expect(bar().getByText("Disease from cell line: breast cancer")).toBeInTheDocument()
    expect(bar().queryByText(/^Related: /)).toBeNull()
    expect(panel().queryByRole("button", { name: /breast cancer/ })).toBeNull()
    await waitFor(() => expect(panel().getAllByRole("switch")).toHaveLength(3))
  })
})
