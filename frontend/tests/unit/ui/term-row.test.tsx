import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { TermRow } from "~/ui/term-row"

describe("TermRow", () => {
  it("shows the field, label, ID, and count in one button without a tooltip", () => {
    render(<TermRow label="liver" id="UBERON:0002107" count="12,215" field="Tissue" onClick={vi.fn()} />)
    const row = screen.getByRole("button")
    expect(row).toHaveTextContent("Tissueliver")
    expect(row).toHaveTextContent("UBERON:0002107")
    expect(row).toHaveTextContent("12,215")
    expect(row).not.toHaveAttribute("title")
  })

  it("marks each occurrence of the searched text in the label and the synonym, compared without case", () => {
    const { container } = render(
      <TermRow label="Cell cycle cell" synonym="nerve CELL" id="GO:0007049" count="3" highlight="cell" onClick={vi.fn()} />,
    )
    expect([...container.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["Cell", "cell", "CELL"])
    expect(screen.getByRole("button")).toHaveTextContent("Cell cycle cellnerve CELLGO:0007049")
  })

  it("marks nothing when the searched text is blank, and shows the ID right after the label without a synonym", () => {
    const { container } = render(<TermRow label="neuron" id="CL:0000540" count="3" highlight=" " onClick={vi.fn()} />)
    expect(container.querySelector("mark")).toBeNull()
    expect(screen.getByRole("button")).toHaveTextContent("neuronCL:0000540")
  })

  it("shows what related term fields add before the count, and nothing in its place without it", () => {
    render(
      <>
        <TermRow label="liver" id="UBERON:0002107" count="218,279" added="+32,408" onClick={vi.fn()} />
        <TermRow label="liver bud" id="UBERON:0008836" count="2" onClick={vi.fn()} />
      </>,
    )
    const [liver, bud] = screen.getAllByRole("button")
    expect(liver).toHaveTextContent("UBERON:0002107+32,408218,279")
    expect(bud).toHaveTextContent(/UBERON:00088362$/)
  })

  it("gives the count a column of one width, so that the added counts of the rows end at the same place", () => {
    render(
      <>
        <TermRow label="liver" id="UBERON:0002107" count="218,279" added="+32,408" onClick={vi.fn()} />
        <TermRow label="liver bud" id="UBERON:0008836" count="2" onClick={vi.fn()} />
      </>,
    )
    expect(screen.getByText("218,279")).toHaveClass("min-w-20", "text-right")
    expect(screen.getByText("2")).toHaveClass("min-w-20", "text-right")
  })

  it("reports a click", async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(<TermRow label="TP53" id="NCBIGene:7157" count="3" onClick={onClick} />)
    await user.click(screen.getByRole("button"))
    expect(onClick).toHaveBeenCalledOnce()
  })
})
