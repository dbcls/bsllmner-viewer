import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { RelatedOrigins } from "~/ui/related-origins"
import { TermPanel, type TermPanelDetails, TermPanelRow } from "~/ui/term-panel"

const CHEBI: TermPanelDetails = {
  synonyms: ["DMSO", "dimethyl sulphoxide"],
  parents: ["sulfoxide", "CHEBI:134179"],
  ontologyName: "ChEBI",
  url: "https://www.ebi.ac.uk/chebi/CHEBI:28262",
}

const renderPanel = (details: TermPanelDetails | null | undefined, action?: string) =>
  render(<TermPanel label="dimethyl sulfoxide" termId="CHEBI:28262" details={details} {...(action ? { action: <a href="#show">{action}</a> } : {})} />)

describe("TermPanel", () => {
  it("shows the synonyms, the parent terms, the link to the ontology site, and the action", () => {
    renderPanel(CHEBI, "Show BioSamples with this term")
    expect(screen.getByText("DMSO, dimethyl sulphoxide")).toBeTruthy()
    expect(screen.getByText("sulfoxide, CHEBI:134179")).toBeTruthy()
    expect(screen.getByRole("link", { name: /ChEBI/ })).toHaveAttribute("href", CHEBI.url)
    expect(screen.getByRole("link", { name: "Show BioSamples with this term" })).toBeTruthy()
  })

  it("omits the rows without values, the link of an ontology without a page, and the last line without links", () => {
    renderPanel({ ...CHEBI, ontologyName: null, url: null, synonyms: [], parents: [] })
    expect(screen.queryByText("Synonyms")).toBeNull()
    expect(screen.queryByText("Parent terms")).toBeNull()
    expect(screen.queryAllByRole("link")).toHaveLength(0)
  })

  it("draws the label and the ID without links before the details arrive", () => {
    renderPanel(undefined)
    expect(screen.getByText("dimethyl sulfoxide")).toBeTruthy()
    expect(screen.getByText("CHEBI:28262")).toBeTruthy()
    expect(screen.queryAllByRole("link")).toHaveLength(0)
  })

  it("shows the label, the ID, and the action, without details, when there are none for the term", () => {
    renderPanel(null, "Show BioSamples with this term")
    expect(screen.queryByText("Synonyms")).toBeNull()
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Show BioSamples with this term"])
  })
})

describe("the part of a TermPanel that scrolls in a low panel", () => {
  it("has the rows of the caller, the synonyms, and the parent terms, and not the label, the ID, or the last line", () => {
    const { container } = render(
      <TermPanel label="dimethyl sulfoxide" termId="CHEBI:28262" details={CHEBI} action={<a href="#show">Show BioSamples with this term</a>}>
        <TermPanelRow name="From cell line">MCF-7</TermPanelRow>
      </TermPanel>,
    )
    const scrolled = container.querySelectorAll("[data-panel-scroll]")
    expect(scrolled).toHaveLength(1)
    const rows = scrolled[0] as HTMLElement
    expect(rows).toHaveClass("min-h-0", "overflow-y-auto")
    expect(rows.textContent).toBe("From cell lineMCF-7SynonymsDMSO, dimethyl sulphoxideParent termssulfoxide, CHEBI:134179")
    for (const kept of [screen.getByText("dimethyl sulfoxide"), screen.getByText("CHEBI:28262"), screen.getByRole("link", { name: /ChEBI/ }).parentElement?.parentElement]) {
      expect(rows.contains(kept as HTMLElement)).toBe(false)
      expect(kept).toHaveClass("shrink-0")
    }
  })
})

describe("TermPanel with the rows of the caller", () => {
  const rows = <TermPanelRow name="From cell line">MCF-7</TermPanelRow>

  it("shows the rows of the caller before the synonyms and the parent terms", () => {
    const { container } = render(
      <TermPanel label="dimethyl sulfoxide" termId="CHEBI:28262" details={CHEBI}>
        {rows}
      </TermPanel>,
    )
    expect(container.textContent).toMatch(/CHEBI:28262From cell lineMCF-7Synonyms.*Parent terms/)
  })

  it("shows only the rows of the caller and the link when it is brief, also before the details arrive", () => {
    const { rerender } = render(
      <TermPanel label="dimethyl sulfoxide" termId="CHEBI:28262" details={undefined} brief>
        {rows}
      </TermPanel>,
    )
    expect(screen.getByText("MCF-7")).toBeTruthy()
    expect(screen.queryByText("Synonyms")).toBeNull()
    rerender(
      <TermPanel label="dimethyl sulfoxide" termId="CHEBI:28262" details={CHEBI} brief>
        {rows}
      </TermPanel>,
    )
    expect(screen.queryByText("Synonyms")).toBeNull()
    expect(screen.queryByText("Parent terms")).toBeNull()
    expect(screen.getByRole("link", { name: /ChEBI/ })).toHaveAttribute("href", CHEBI.url)
  })
})

describe("RelatedOrigins", () => {
  const ORIGIN = { fromName: "From cell line", sourceLabel: "MCF-7", sourceId: "CVCL:0031" }

  it("shows the annotation term, the relation, the terms of the condition, and the source of the relation", () => {
    const { container } = render(
      <RelatedOrigins
        origins={[
          {
            ...ORIGIN,
            relation: "MCF-7 is a model of this disease",
            conditions: [
              { term: "breast cancer", note: "is an upper term" },
              { term: "cancer", note: "is an upper term" },
            ],
            source: "Cellosaurus, through TogoID",
          },
        ]}
      />,
    )
    expect(container.textContent).toBe(
      "From cell lineMCF-7 CVCL:0031RelationMCF-7 is a model of this diseaseConditionbreast cancer is an upper termcancer is an upper termSourceCellosaurus, through TogoID",
    )
  })

  it("omits the rows without a value", () => {
    render(<RelatedOrigins origins={[{ ...ORIGIN, conditions: [] }]} />)
    expect(screen.getByText("From cell line")).toBeTruthy()
    expect(screen.queryByText("Relation")).toBeNull()
    expect(screen.queryByText("Condition")).toBeNull()
    expect(screen.queryByText("Source")).toBeNull()
  })

  it("shows the rows of each origin of a term that has several", () => {
    render(
      <RelatedOrigins
        origins={[
          { ...ORIGIN, sourceLabel: "Hep-G2", relation: "Hep-G2 was derived from this tissue" },
          { ...ORIGIN, sourceLabel: "Hep-G2", relation: "The disease of Hep-G2 is observed in this tissue" },
        ]}
      />,
    )
    expect(screen.getAllByText("From cell line")).toHaveLength(2)
    expect(screen.getAllByText("Relation").map((name) => name.nextElementSibling?.textContent)).toEqual([
      "Hep-G2 was derived from this tissue",
      "The disease of Hep-G2 is observed in this tissue",
    ])
  })
})
