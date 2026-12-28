import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { STATUS_ORDER, statusInfo } from "~/lib/labels"
import { StatusGlyph, StatusMark, StatusPill } from "~/ui/status-glyph"

const TONE_TEXT = { brand: "text-brand", "brand-mid": "text-brand-mid", warn: "text-warn-fg", muted: "text-ink-soft", critical: "text-critical-fg" }

describe("StatusGlyph", () => {
  it.each(STATUS_ORDER)("draws %s as a mark of the one size, named by its label", (status) => {
    const { label, mark: shape, tone } = statusInfo(status)
    render(<StatusGlyph mark={shape} tone={tone} label={label} />)
    const mark = screen.getByRole("img", { name: label }).querySelector("svg")
    expect(mark).toHaveAttribute("viewBox", "0 0 12 12")
    expect(mark?.getAttribute("class")).toContain("size-[0.9em]")
    expect(mark?.childElementCount).toBeGreaterThan(0)
  })

  it.each(STATUS_ORDER)("colors %s by its tone", (status) => {
    const { label, mark, tone } = statusInfo(status)
    render(<StatusGlyph mark={mark} tone={tone} label={label} />)
    expect(screen.getByRole("img", { name: label }).className).toContain(TONE_TEXT[tone])
  })
})

describe("the mark of a related term", () => {
  it("is two dots joined by a line, on the box of the status marks", () => {
    render(<StatusGlyph mark="linked" tone="plain" label="Related term" />)
    const mark = screen.getByRole("img", { name: "Related term" }).querySelector("svg")
    expect(mark).toHaveAttribute("viewBox", "0 0 12 12")
    expect(mark?.querySelectorAll("circle")).toHaveLength(2)
    expect(mark?.querySelectorAll("path")).toHaveLength(1)
  })

  it("is hidden from assistive technology when it stands beside the text that it marks", () => {
    const { container } = render(<StatusMark mark="linked" />)
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true")
  })

  it("has a pill with a border on a plain background, unlike the tinted pills of the statuses", () => {
    render(<StatusPill mark="linked" tone="plain" label="Related term" size="sm" />)
    expect(screen.getByText("Related term").parentElement).toHaveClass("border", "border-border-soft", "bg-surface-subtle")
  })
})

describe("StatusPill", () => {
  it("ends a name longer than its place with an ellipsis, and is never wider than its place", () => {
    render(<StatusPill mark="linked" tone="plain" label="From endothelial cell of hepatic sinusoid" />)
    const name = screen.getByText("From endothelial cell of hepatic sinusoid")
    expect(name).toHaveClass("truncate")
    expect(name.parentElement).toHaveClass("max-w-full", "min-w-0")
  })
})

describe("StatusPill", () => {
  it("shows the same mark as the glyph before the label, hidden from assistive technology", () => {
    const pill = render(<StatusPill mark="struck" tone="warn" label="Rejected" size="sm" />).container
    const glyph = render(<StatusGlyph mark="struck" tone="warn" label="Rejected" />).container
    const mark = pill.querySelector("svg")
    expect(pill.textContent).toBe("Rejected")
    expect(mark).toHaveAttribute("aria-hidden", "true")
    expect(mark?.outerHTML).toBe(glyph.querySelector("svg")?.outerHTML)
  })
})
