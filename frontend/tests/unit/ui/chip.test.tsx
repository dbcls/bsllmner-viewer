import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { Chip } from "~/ui/chip"

describe("Chip", () => {
  it("names its remove button after what it holds, without a tooltip, and removes it on a click", async () => {
    const user = userEvent.setup()
    const onRemove = vi.fn()
    render(
      <Chip name="breast cancer" onRemove={onRemove}>
        breast cancer MONDO:0007254
      </Chip>,
    )
    const remove = screen.getByRole("button", { name: "Remove breast cancer" })
    expect(remove).not.toHaveAttribute("title")
    await user.click(remove)
    expect(onRemove).toHaveBeenCalledOnce()
  })

  it("draws a mark after the label and before the remove button, outside the label whose overflow clips what is taller than its text", () => {
    render(
      <Chip name="breast cancer" onRemove={vi.fn()} mark={<span>Related: cell lines</span>}>
        breast cancer
      </Chip>,
    )
    const label = screen.getByText("breast cancer")
    const mark = screen.getByText("Related: cell lines")
    expect(label).toHaveClass("truncate")
    expect(label.contains(mark)).toBe(false)
    expect(label.nextElementSibling).toBe(mark)
    expect(mark.nextElementSibling).toBe(screen.getByRole("button", { name: "Remove breast cancer" }))
  })

  it("draws nothing between the label and the remove button without a mark", () => {
    render(<Chip name="breast cancer" onRemove={vi.fn()} mark={false}>breast cancer</Chip>)
    expect(screen.getByText("breast cancer").nextElementSibling).toBe(screen.getByRole("button", { name: "Remove breast cancer" }))
  })

  it("names its remove button Remove when it has no name", () => {
    render(<Chip onRemove={vi.fn()}>value</Chip>)
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy()
  })
})
