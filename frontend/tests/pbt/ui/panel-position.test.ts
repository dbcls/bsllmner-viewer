import { fc, test } from "@fast-check/vitest"
import { describe, expect, it } from "vitest"

import { PANEL_EDGE, PANEL_GAP, panelPositionIn } from "~/ui/panel-position"

type Scene = {
  box: { top: number; bottom: number; left: number; right: number; width: number }
  viewport: { width: number; height: number }
  panelHeight: number
  align: "left" | "right"
  matchWidth: boolean
}

/** A control somewhere on screen, the viewport, and a panel of any height, aligned to either edge. */
const scene: fc.Arbitrary<Scene> = fc
  .record({ width: fc.integer({ min: 320, max: 3000 }), height: fc.integer({ min: 200, max: 2000 }) })
  .chain((viewport) =>
    fc.record({
      viewport: fc.constant(viewport),
      top: fc.integer({ min: 0, max: viewport.height - 1 }),
      controlHeight: fc.integer({ min: 1, max: 80 }),
      left: fc.integer({ min: 0, max: viewport.width - 1 }),
      controlWidth: fc.integer({ min: 1, max: 600 }),
      panelHeight: fc.integer({ min: 0, max: 2500 }),
      align: fc.constantFrom<"left" | "right">("left", "right"),
      matchWidth: fc.boolean(),
    }),
  )
  .map(({ viewport, top, controlHeight, left, controlWidth, panelHeight, align, matchWidth }) => ({
    box: { top, bottom: top + controlHeight, left, right: left + controlWidth, width: controlWidth },
    viewport,
    panelHeight,
    align,
    matchWidth,
  }))

const positionOf = (s: Scene) => panelPositionIn(s.box, s.viewport, s.panelHeight, { align: s.align, matchWidth: s.matchWidth })

/** The position of a panel that must fit the room on its side. */
const fittedOf = (s: Scene) => panelPositionIn(s.box, s.viewport, s.panelHeight, { align: s.align, matchWidth: s.matchWidth, fit: true })

describe("panelPositionIn", () => {
  test.prop([scene])("opens under the control unless the panel does not fit there and there is more room above", (s) => {
    const position = positionOf(s)
    const below = s.viewport.height - s.box.bottom
    if (s.panelHeight + PANEL_GAP <= below || s.box.top <= below) {
      expect(position).toMatchObject({ top: s.box.bottom + PANEL_GAP })
      expect(position).not.toHaveProperty("bottom")
    } else {
      expect(position).toMatchObject({ bottom: s.viewport.height - s.box.top + PANEL_GAP })
      expect(position).not.toHaveProperty("top")
    }
  })

  test.prop([scene])("keeps a panel that fits under its control inside the viewport", (s) => {
    const position = positionOf(s)
    if (s.panelHeight + PANEL_GAP <= s.viewport.height - s.box.bottom) {
      expect(position).toHaveProperty("top")
      if ("top" in position) expect(position.top + s.panelHeight).toBeLessThanOrEqual(s.viewport.height)
    }
  })

  test.prop([scene])("lines the panel up with the chosen edge of the control and sets no other horizontal edge", (s) => {
    const position = positionOf(s)
    if (s.align === "left") {
      expect(position).toMatchObject({ left: s.box.left })
      expect(position).not.toHaveProperty("right")
    } else {
      expect(position).toMatchObject({ right: s.viewport.width - s.box.right })
      expect(position).not.toHaveProperty("left")
    }
  })

  test.prop([scene])("makes the panel at least as wide as the control only when asked", (s) => {
    const position = positionOf(s)
    if (s.matchWidth) expect(position).toMatchObject({ minWidth: s.box.width })
    else expect(position).not.toHaveProperty("minWidth")
  })

  test.prop([scene, fc.integer({ min: 1, max: 1200 })])(
    "aligns a left-aligned panel to the right edge of the control when it would overflow the right side of the viewport and fits that way",
    (s, panelWidth) => {
      const position = panelPositionIn(s.box, s.viewport, s.panelHeight, { align: "left", matchWidth: s.matchWidth }, panelWidth)
      const fitsLeft = s.box.left + panelWidth <= s.viewport.width
      const fitsRight = s.box.right - panelWidth >= 0
      if (fitsLeft || !fitsRight) {
        expect(position).toMatchObject({ left: s.box.left })
        expect(position).not.toHaveProperty("right")
      } else {
        expect(position).toMatchObject({ right: s.viewport.width - s.box.right })
        expect(position).not.toHaveProperty("left")
        if ("right" in position) expect(s.viewport.width - position.right - panelWidth).toBeGreaterThanOrEqual(0)
      }
    },
  )

  const viewport = { width: 1000, height: 800 }
  const options = { align: "left", matchWidth: false } as const

  it("lines the panel up with the left edge when it ends exactly at the right edge of the viewport", () => {
    const box = { top: 100, bottom: 120, left: 640, right: 700, width: 60 }
    expect(panelPositionIn(box, viewport, 200, options, 360)).toMatchObject({ left: 640 })
    expect(panelPositionIn(box, viewport, 200, options, 361)).toMatchObject({ right: 300 })
  })

  it("opens under the control when the panel and the gap fill the room under it exactly", () => {
    const box = { top: 400, bottom: 428, left: 40, right: 200, width: 160 }
    const room = viewport.height - box.bottom
    expect(panelPositionIn(box, viewport, room - PANEL_GAP, options)).toMatchObject({ top: box.bottom + PANEL_GAP })
  })

  it("opens over the control when the panel is one pixel too tall and the room over it is larger", () => {
    const box = { top: 400, bottom: 428, left: 40, right: 200, width: 160 }
    const room = viewport.height - box.bottom
    expect(panelPositionIn(box, viewport, room - PANEL_GAP + 1, options)).toMatchObject({ bottom: viewport.height - box.top + PANEL_GAP })
  })

  it("opens under the control when the panel is too tall and the room over it is the same as under it", () => {
    const box = { top: 386, bottom: 414, left: 40, right: 200, width: 160 }
    expect(viewport.height - box.bottom).toBe(box.top)
    expect(panelPositionIn(box, viewport, box.top, options)).toMatchObject({ top: box.bottom + PANEL_GAP })
  })

  test.prop([scene])("gives a height limit only to a panel that must fit, and puts that panel where a panel without the limit goes", (s) => {
    const { maxHeight, ...place } = fittedOf(s)
    expect(positionOf(s)).not.toHaveProperty("maxHeight")
    expect(place).toEqual(positionOf(s))
    expect(maxHeight).toBeGreaterThanOrEqual(0)
  })

  test.prop([scene])("limits a panel that must fit to the room on its side, less the gap to the control and the margin to the edge of the viewport", (s) => {
    const position = fittedOf(s)
    const room = "top" in position ? s.viewport.height - s.box.bottom : s.box.top
    expect(position.maxHeight).toBe(Math.max(0, room - PANEL_GAP - PANEL_EDGE))
  })

  test.prop([scene])("keeps a panel that must fit inside the viewport, with the margin, whatever height its content has", (s) => {
    const position = fittedOf(s)
    const height = Math.min(s.panelHeight, position.maxHeight ?? Number.POSITIVE_INFINITY)
    if ("top" in position) {
      // Without any room under the control, the panel has no height and stays at its control.
      expect(position.top + height).toBeLessThanOrEqual(Math.max(s.viewport.height - PANEL_EDGE, position.top))
    } else {
      const bottomEdge = s.viewport.height - position.bottom
      expect(bottomEdge - height).toBeGreaterThanOrEqual(Math.min(PANEL_EDGE, bottomEdge))
    }
  })

  it("limits a panel that is taller than the room under its control and than the room over it, on the side with more room", () => {
    // A term panel of 541px for a control in the middle of a window of 900px: 433px under the control and 428px over it.
    const middle = { top: 428, bottom: 467, left: 899, right: 1176, width: 277 }
    const tall = { width: 1440, height: 900 }
    expect(panelPositionIn(middle, tall, 541, { ...options, fit: true })).toEqual({ left: 899, top: 471, maxHeight: 421 })
    // In a window of 700px, the room over the control is larger.
    const low = { width: 1440, height: 700 }
    expect(panelPositionIn(middle, low, 541, { ...options, fit: true })).toEqual({ left: 899, bottom: 276, maxHeight: 416 })
  })

  it("does not limit a panel that fits below the room of its side", () => {
    const box = { top: 100, bottom: 120, left: 40, right: 200, width: 160 }
    const position = panelPositionIn(box, viewport, 200, { ...options, fit: true })
    expect(position).toEqual({ left: 40, top: 124, maxHeight: 668 })
    expect(position.maxHeight).toBeGreaterThan(200)
  })
})
