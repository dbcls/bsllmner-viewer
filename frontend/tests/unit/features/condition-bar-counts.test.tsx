import { act, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type * as Client from "~/lib/api/client"

import { renderWithQuery } from "../query"

type Unit = "biosample" | "sra-experiment" | "bioproject"

/** The requests of the condition that wait, by the unit that they count. The counts of every other condition come at once. */
const net = vi.hoisted(() => ({ waiting: new Map<Unit, (failed?: boolean) => void>() }))

const COUNTS: Record<string, Record<Unit, number>> = {
  first: { biosample: 120, "sra-experiment": 130, bioproject: 18 },
  slow: { biosample: 114, "sra-experiment": 115, bioproject: 17 },
}

vi.mock("~/lib/api/client", async (importOriginal) => {
  const original = await importOriginal<typeof Client>()
  const { ok, failure } = await import("../query")
  const UNITS: Record<string, Unit> = { "/api/entries/{type}": "biosample", "/api/distribution": "sra-experiment", "/api/projects": "bioproject" }
  const GET = async (path: string, init?: { params?: { query?: { q?: string } } }) => {
    const unit = UNITS[path]
    if (!unit) return new Promise(() => undefined)
    const q = init?.params?.query?.q ?? ""
    const failed = q === "slow" && (await new Promise<boolean>((resolve) => net.waiting.set(unit, (fails = false) => resolve(fails))))
    const total = COUNTS[q]?.[unit] ?? 0
    return failed ? failure(400) : ok({ total, pagination: { page: 1, perPage: 1, total }, items: [], elements: [] })
  }
  return { ...original, api: { ...original.api, GET } }
})

import { ConditionBar } from "~/features/workspace/condition-bar"
import type { Condition } from "~/features/workspace/use-condition"

beforeEach(() => net.waiting.clear())

const bar = (q: string, parseError: Error | null = null) => (
  <MemoryRouter>
    <ConditionBar
      q={q}
      condition={{ ast: null, selected: [], keywordText: "", parseError, parsing: false, clear: vi.fn(), retryParse: vi.fn() } as unknown as Condition}
      onShare={async () => true}
      onApi={() => undefined}
      exportMenu={null}
    />
  </MemoryRouter>
)

const line = () => document.querySelector<HTMLElement>("p[aria-live]") as HTMLElement
const FIRST = "120BioSamples130SRA Experiments18BioProjects"
const SLOW = "114BioSamples115SRA Experiments17BioProjects"

/** Shows the counts of `first`, and then changes the condition to `slow`, whose counts wait. */
const changeCondition = async () => {
  const view = renderWithQuery(bar("first"))
  await waitFor(() => expect(line()).toHaveTextContent(FIRST))
  expect(line()).not.toHaveAttribute("aria-busy")
  view.rerender(bar("slow"))
  await waitFor(() => expect(net.waiting.size).toBe(3))
  return view
}

const answer = (unit: Unit, failed = false) =>
  act(async () => {
    net.waiting.get(unit)?.(failed)
    // The answer passes through several promises before the query has it.
    await new Promise((resolve) => setTimeout(resolve, 10))
  })

describe("the counts of the condition bar", () => {
  it("stay those of the previous condition and are busy until every count of the new condition arrives, and then change together", async () => {
    await changeCondition()
    for (const unit of ["biosample", "bioproject"] as const) {
      expect(line()).toHaveAttribute("aria-busy", "true")
      expect(line()).toHaveTextContent(FIRST)
      await answer(unit)
    }
    expect(line()).toHaveAttribute("aria-busy", "true")
    expect(line()).toHaveTextContent(FIRST)
    await answer("sra-experiment")
    expect(line()).toHaveTextContent(SLOW)
    expect(line()).not.toHaveAttribute("aria-busy")
  })

  it("show the counts that arrived and a dash for the one that failed", async () => {
    await changeCondition()
    await answer("biosample")
    await answer("bioproject")
    await answer("sra-experiment", true)
    expect(line()).toHaveTextContent("114BioSamples–SRA Experiments17BioProjects")
    expect(line()).not.toHaveAttribute("aria-busy")
  })

  it("are dashes at once when the condition cannot be read, and not the counts of the previous condition", async () => {
    const view = renderWithQuery(bar("first"))
    await waitFor(() => expect(line()).toHaveTextContent(FIRST))
    view.rerender(bar("broken", new Error("broken")))
    expect(line()).toHaveTextContent("–BioSamples–SRA Experiments–BioProjects")
    expect(line()).not.toHaveAttribute("aria-busy")
  })
})
