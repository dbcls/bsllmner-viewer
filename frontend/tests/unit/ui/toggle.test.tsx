import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { Toggle } from "~/ui/toggle"

describe("Toggle", () => {
  it("is a switch named by its label, and calls onChange once for a click on the label", async () => {
    const onChange = vi.fn()
    render(<Toggle label="Cell lines" checked={false} onChange={onChange} />)
    expect(screen.getByRole("switch", { name: "Cell lines" })).not.toBeChecked()
    await userEvent.click(screen.getByText("Cell lines"))
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it("takes its name from `name` when the label alone does not say what the switch belongs to", () => {
    render(
      <>
        <Toggle label="Cell lines" name="Cell lines for liver" checked onChange={vi.fn()} />
        <Toggle label="Cell lines" name="Cell lines for kidney" checked={false} onChange={vi.fn()} />
      </>,
    )
    expect(screen.getByRole("switch", { name: "Cell lines for liver" })).toBeChecked()
    expect(screen.getByRole("switch", { name: "Cell lines for kidney" })).not.toBeChecked()
  })

  it("gives the count as the description of the switch, and not as a part of its name", () => {
    render(<Toggle label="Cell lines" checked={false} onChange={vi.fn()} count="+26,930" />)
    expect(screen.getByRole("switch", { name: "Cell lines" })).toHaveAccessibleDescription("+26,930")
  })

  it("has no description without a count", () => {
    render(<Toggle label="Cell lines" checked={false} onChange={vi.fn()} />)
    expect(screen.getByRole("switch", { name: "Cell lines" })).not.toHaveAttribute("aria-describedby")
  })

  it("makes the count pale, and not the label, while the count is of a previous result", () => {
    render(<Toggle label="Cell lines" checked={false} onChange={vi.fn()} count="+1" countBusy />)
    expect(screen.getByText("+1")).toHaveClass("opacity-55")
    expect(screen.getByText("Cell lines").closest(".opacity-55")).toBeNull()
  })

  it("does not call onChange when it is disabled", async () => {
    const onChange = vi.fn()
    render(<Toggle label="Cell lines" checked={false} onChange={onChange} disabled />)
    await userEvent.click(screen.getByText("Cell lines"))
    expect(onChange).not.toHaveBeenCalled()
  })
})
