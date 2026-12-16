import { act, fireEvent, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type * as Client from "~/lib/api/client"

import { renderWithQuery } from "../query"

type TermsQuery = { query?: string; field?: string; facetSelfExclude?: boolean }

const state = vi.hoisted(() => ({ releaseSlow: undefined as (() => void) | undefined, releaseDisease: undefined as (() => void) | undefined, requests: [] as string[], queries: [] as TermsQuery[], distributions: [] as (TermsQuery & { q?: string; unit?: string })[] }))

vi.mock("~/lib/api/client", async (importOriginal) => {
  const original = await importOriginal<typeof Client>()
  const { ok } = await import("../query")
  const GET = async (path: string, init: { params: { query: TermsQuery } }) => {
    if (path === "/api/distribution") {
      const field = init.params.query.field ?? ""
      state.distributions.push(init.params.query)
      // The count of "disease" answers only when the test releases it, as a slow network would.
      if (field === "disease") {
        await new Promise<void>((resolve) => {
          state.releaseDisease = resolve
        })
      }
      return ok({ field, total: 100, withoutTerm: field === "disease" ? 34 : 12, withoutTermClauses: [{ field, value: "no_term" }], elements: [] })
    }
    const query = init.params.query.query ?? ""
    state.requests.push(query)
    state.queries.push(init.params.query)
    const field = init.params.query.field ?? null
    // The search for "slow" answers only when the test releases it, as a slow network would.
    if (query === "slow") {
      await new Promise<void>((resolve) => {
        state.releaseSlow = resolve
      })
    }
    const terms = Array.from({ length: 30 }, (_, index) => ({
      field: field ?? "tissue",
      termId: `T:${field ?? "all"}:${query}:${index}`,
      label: `${field ?? "all"} ${query} ${index}`,
      ontology: "uberon",
      path: [],
      descendantCount: 0,
      count: 30 - index,
      matchedSynonym: null,
      clauses: [{ field: field ?? "tissue", value: `T:${field ?? "all"}:${query}:${index}` }],
    }))
    const data = { field, query, populationQ: null, unit: "biosample", terms }
    return ok(data)
  }
  return { ...original, api: { ...original.api, GET } }
})

import { TermPicker } from "~/features/workspace/term-picker/term-picker"
import type { Clause } from "~/lib/api/types"

/** The wait after the last keystroke that the search promises. It is written here so that a change of the wait fails the test. */
const DEBOUNCE_MS = 200

beforeEach(() => {
  state.requests = []
  state.queries = []
  state.distributions = []
  state.releaseSlow = undefined
  state.releaseDisease = undefined
})

const renderPicker = (isSelected: (clauses: Clause[]) => boolean = () => false, onPick: (clauses: Clause[]) => void = vi.fn()) => {
  renderWithQuery(
    <TermPicker open onClose={vi.fn()} fields={["tissue", "disease"]} q="drug:X" isSelected={isSelected} onPick={onPick} />,
  )
  const list = screen.getByRole("dialog").querySelector<HTMLElement>(".max-h-picker-list")
  if (!list) throw new Error("no result list")
  return list
}

describe("TermPicker", () => {
  it("searches terms with self-exclusion", async () => {
    renderPicker()
    await screen.findByText("all 0")
    fireEvent.change(screen.getByRole("textbox", { name: "Search terms by label, synonym, or ID" }), { target: { value: "liver" } })
    await screen.findByText((_, element) => element?.textContent === "all liver 0")
    expect(state.queries.length).toBeGreaterThanOrEqual(2)
    for (const query of state.queries) expect(query).toHaveProperty("facetSelfExclude", true)
  })

  it("opens with the focus in the search box", () => {
    renderPicker()
    expect(screen.getByRole("textbox", { name: "Search terms by label, synonym, or ID" })).toHaveFocus()
  })

  it("searches every field again when the dialog opens again after a field was chosen", async () => {
    const user = userEvent.setup()
    const picker = (open: boolean) => <TermPicker open={open} onClose={vi.fn()} fields={["tissue", "disease"]} q={null} isSelected={() => false} onPick={vi.fn()} />
    const { rerender } = renderWithQuery(picker(true))
    await user.click(screen.getByRole("combobox", { name: "Field" }))
    await user.click(screen.getByRole("option", { name: "Tissue" }))
    await screen.findByText("tissue 0")
    rerender(picker(false))
    rerender(picker(true))
    expect(await screen.findByText("all 0")).toBeInTheDocument()
    expect(screen.queryByText("tissue 0")).toBeNull()
  })

  it("shows the results of another field from the top", async () => {
    const user = userEvent.setup()
    const list = renderPicker()
    await screen.findByText("all 0")
    list.scrollTop = 200

    await user.click(screen.getByRole("combobox", { name: "Field" }))
    await user.click(screen.getByRole("option", { name: "Tissue" }))
    await screen.findByText("tissue 0")
    expect(list.scrollTop).toBe(0)
  })

  it("keeps the place in the previous results until the results of a new query arrive, and then shows them from the top", async () => {
    const list = renderPicker()
    await screen.findByText("all 0")
    list.scrollTop = 200

    fireEvent.change(screen.getByRole("textbox", { name: "Search terms by label, synonym, or ID" }), { target: { value: "slow" } })
    await vi.waitFor(() => expect(state.releaseSlow).toBeDefined())
    expect(screen.getByText("all 0")).toBeInTheDocument()
    expect(list.scrollTop).toBe(200)

    await act(async () => {
      state.releaseSlow?.()
    })
    // The label is split where the query is marked, so it is found by the text of the whole label.
    await screen.findByText((_, element) => element?.textContent === "all slow 0")
    expect(list.scrollTop).toBe(0)
  })

  it("searches once with the trimmed text, 200 ms after typing stops", async () => {
    renderPicker()
    await screen.findByText("all 0")
    state.requests.length = 0
    vi.useFakeTimers()
    try {
      const input = screen.getByRole("textbox", { name: "Search terms by label, synonym, or ID" })
      // Each millisecond is its own step, so that a request that starts earlier than the debounce is seen.
      for (const value of ["h", "hy", "hyp"]) {
        fireEvent.change(input, { target: { value } })
        for (let elapsed = 1; elapsed < DEBOUNCE_MS; elapsed++) {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(1)
          })
        }
      }
      // The trimmed text is the same, so the wait does not start again.
      fireEvent.change(input, { target: { value: " hyp " } })
      expect(state.requests).toEqual([])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(state.requests).toEqual(["hyp"])
    } finally {
      vi.useRealTimers()
    }
  })

  it("shows the results of an emptied search immediately, without a wait for the debounce", async () => {
    renderPicker()
    await screen.findByText("all 0")
    const input = screen.getByRole("textbox", { name: "Search terms by label, synonym, or ID" })
    fireEvent.change(input, { target: { value: "liver" } })
    await screen.findByText((_, element) => element?.textContent === "all liver 0")
    vi.useFakeTimers()
    try {
      fireEvent.change(input, { target: { value: " " } })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(screen.getByText("all 0")).toBeInTheDocument()
      expect(screen.queryByText((_, element) => element?.textContent === "all liver 0")).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it("marks a term that the condition already has", async () => {
    renderPicker(([clause]) => clause?.value === "T:all::0")
    const row = (await screen.findByText("all 0")).closest("button") as HTMLElement
    expect(row).toHaveTextContent("✓ in condition")
    expect(screen.getAllByText("✓ in condition")).toHaveLength(1)
  })

  const chooseField = async (name: string) => {
    const user = userEvent.setup()
    await user.click(screen.getByRole("combobox", { name: "Field" }))
    await user.click(screen.getByRole("option", { name }))
  }

  it("offers the BioSamples without a term of the chosen field, and no such row while it searches every field", async () => {
    const onPick = vi.fn()
    renderPicker(undefined, onPick)
    await screen.findByText("all 0")
    expect(screen.queryByText("No term")).toBeNull()
    expect(state.distributions).toEqual([])
    await chooseField("Tissue")
    const row = await screen.findByRole("button", { name: /No term.*BioSamples without a tissue term.*12/ })
    expect(state.distributions).toEqual([expect.objectContaining({ field: "tissue", q: "drug:X", unit: "biosample", facetSelfExclude: true })])
    await userEvent.click(row)
    expect(onPick).toHaveBeenCalledExactlyOnceWith([{ field: "tissue", value: "no_term" }])
  })

  it("offers nothing of the previous field while the count of another field loads", async () => {
    renderPicker()
    await chooseField("Tissue")
    await screen.findByRole("button", { name: /No term.*12/ })
    await chooseField("Disease")
    expect(await screen.findByText("BioSamples without a disease term")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /No term/ })).toBeNull()
    await vi.waitFor(() => expect(state.releaseDisease).toBeDefined())
    await act(async () => {
      state.releaseDisease?.()
    })
    expect(await screen.findByRole("button", { name: /No term.*34/ })).toBeInTheDocument()
  })

  it("marks the row of the BioSamples without a term when the condition already has it", async () => {
    renderPicker(([clause]) => clause?.field === "tissue" && clause.value === "no_term")
    await chooseField("Tissue")
    expect(await screen.findByRole("button", { name: /No term.*✓ in condition.*12/ })).toBeInTheDocument()
    expect(screen.getAllByText("✓ in condition")).toHaveLength(1)
  })
})
