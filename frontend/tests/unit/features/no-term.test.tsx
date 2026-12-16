import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type * as Client from "~/lib/api/client"
import type { Clause } from "~/lib/api/types"

import { renderWithQuery } from "../query"

const net = vi.hoisted(() => ({ withoutTerm: 40, selected: [] as Clause[], posts: [] as { q: string | null; clauses: Clause[] }[] }))
const VERSION = { name: "test", createdAt: "2026-10-03T00:00:00Z", model: "m", digest: "0000000000000000" }

vi.mock("~/lib/api/client", async (importOriginal) => {
  const original = await importOriginal<typeof Client>()
  const { ok } = await import("../query")
  const GET = async (path: string, init?: { params?: { query?: { q?: string; field?: string } } }) => {
    const field = init?.params?.query?.field ?? "disease"
    switch (path) {
      case "/api/dataset":
        return ok({
          datasetVersion: VERSION,
          version: {},
          targetAssays: [],
          assays: [],
          fields: [{ name: "disease", multiValued: false, ontologies: ["MONDO"], mappedBiosampleCount: 1 }],
          dslFields: [{ name: "disease", kind: "term" }],
          statuses: {},
          totals: { biosample: 100, experiment: 100, bioproject: 100 },
          organisms: [],
          ontologies: [],
        })
      case "/api/dsl/parse":
        return ok({ q: init?.params?.query?.q, ast: net.selected.map((c) => ({ field: c.field, op: "eq", value: c.value }))[0] ?? null, labels: { "MONDO:1": "breast cancer" }, selected: net.selected, keyword: "" })
      case "/api/entries/{type}":
        return ok({ items: [], pagination: { page: 1, perPage: 20, total: 0 } })
      case "/api/projects":
        return ok({ datasetVersion: VERSION, q: null, populationQ: null, facetSelfExclude: false, sort: "biosampleCount:desc", pagination: { page: 1, perPage: 1, total: 0 }, items: [] })
      case "/api/distribution": {
        const element = { value: "MONDO:1", label: "breast cancer", clauses: [{ field, value: "MONDO:1" }], count: 60 }
        return ok({ datasetVersion: VERSION, q: null, unit: "biosample", field, total: 100, withoutTerm: net.withoutTerm, withoutTermClauses: [{ field, value: "no_term" }], elements: [element] })
      }
      default:
        throw new Error(`unexpected request ${path}`)
    }
  }
  const POST = async (_path: string, init: { body: { q: string | null; clauses: Clause[] } }) => {
    net.posts.push(init.body)
    net.selected = init.body.clauses
    return ok({ dsl: "disease:no_term", ast: null, labels: {}, selected: init.body.clauses, keyword: "" })
  }
  return { ...original, api: { ...original.api, GET, POST } }
})

import { WorkspacePage } from "~/features/workspace/workspace-page"

const NO_TERM: Clause = { field: "disease", value: "no_term" }

beforeEach(() => {
  net.withoutTerm = 40
  net.selected = []
  net.posts = []
})

const open = (q?: string) =>
  renderWithQuery(
    <MemoryRouter initialEntries={[`/entries?tab=distribution${q ? `&q=${encodeURIComponent(q)}` : ""}`]}>
      <WorkspacePage />
    </MemoryRouter>,
  )

const row = () => screen.findByRole("button", { name: /^No term\s*40 \(40%\)$/ })

describe("the No term row of a Distribution card", () => {
  it("adds the clause that the api gives for the part without a term, and then is pressed under the same name", async () => {
    open()
    expect(await row()).toHaveAttribute("aria-pressed", "false")
    expect(screen.queryByText("✓ in condition")).toBeNull()
    await userEvent.click(await row())
    expect(net.posts).toEqual([expect.objectContaining({ q: null, clauses: [NO_TERM] })])
    await waitFor(async () => expect(await row()).toHaveAttribute("aria-pressed", "true"))
    expect(within(await row()).getByText("✓ in condition")).toBeInTheDocument()
  })

  it("is not a button when the part is empty and not selected", async () => {
    net.withoutTerm = 0
    open()
    expect(await screen.findByText("0 (0%)")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /No term/ })).toBeNull()
  })

  it("stays a button when the part is empty and selected, so that it can be removed", async () => {
    net.withoutTerm = 0
    net.selected = [NO_TERM]
    open("disease:no_term")
    expect(await screen.findByRole("button", { name: /^No term\s*0 \(0%\)$/ })).toHaveAttribute("aria-pressed", "true")
  })
})

describe("the chip of a condition on no_term", () => {
  it("names the part and has no term ID, unlike the chip of a term", async () => {
    net.selected = [NO_TERM]
    const { unmount } = open("disease:no_term")
    const chips = await screen.findAllByRole("button", { name: "Remove No term" })
    expect(chips.length).toBeGreaterThan(0)
    expect(screen.queryByText("no_term")).toBeNull()
    unmount()
    net.selected = [{ field: "disease", value: "MONDO:1" }]
    open('disease:"MONDO:1"')
    expect(await screen.findByText("MONDO:1")).toBeInTheDocument()
  })
})
