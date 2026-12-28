import { describe, expect, it } from "vitest"

import { estimatedRows } from "~/features/workspace/condition-bar"

describe("estimatedRows", () => {
  it("counts each field that the condition names once", () => {
    expect(estimatedRows('(bioproject:PRJNA1 OR bioproject:PRJNA2) AND cell_type:"EFO:0004038"')).toBe(2)
    expect(estimatedRows("library_strategy:ATAC-seq AND organism_id:9606 AND date_published:[2016-10-02 TO 2026-10-02]")).toBe(3)
  })

  it("does not take a term ID for a field, in quotes or after a field", () => {
    expect(estimatedRows('disease:"MONDO:0007254"')).toBe(1)
    expect(estimatedRows("disease:MONDO:0007254")).toBe(1)
  })

  it("counts a related term field as its target field", () => {
    const targets = { disease_from_cell_line: "disease", tissue_from_disease: "tissue" }
    const q = '(disease:"MONDO:1" OR disease_from_cell_line:"MONDO:1") AND (tissue:"UBERON:1" OR tissue_from_disease:"UBERON:1") AND organism_id:9606'
    expect(estimatedRows(q, targets)).toBe(3)
    expect(estimatedRows(q)).toBe(5)
    expect(estimatedRows('constructor:"x" AND toString:"y"', targets)).toBe(2)
  })

  it("gives at least one row, also for keywords without a field", () => {
    expect(estimatedRows("liver cancer")).toBe(1)
  })
})
