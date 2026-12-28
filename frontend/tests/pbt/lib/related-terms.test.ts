import { fc, test } from "@fast-check/vitest"
import { describe, expect } from "vitest"

import { type RelatedField, relatedOrigin, relatedTermClauses, relatedTermsIn } from "~/lib/related-terms"

const TARGETS = ["disease", "tissue", "cell_type"]
const SOURCES = ["cell_line", "cell_type", "disease"]

/** Related term fields with different names, each from one of a few source fields to one of a few target fields. */
const fields: fc.Arbitrary<RelatedField[]> = fc
  .uniqueArray(fc.stringMatching(/^[a-z]{1,4}$/), { maxLength: 6 })
  .chain((names) => fc.tuple(...names.map((name) => fc.record({ name: fc.constant(name), sourceField: fc.constantFrom(...SOURCES), targetField: fc.constantFrom(...TARGETS) }))))

const termId = fc.constantFrom("T:1", "T:2", "T:3")
const sourceId = fc.constantFrom("S:1", "S:2")

/** The related terms of a BioSample: terms of the given fields and of a field that the dataset does not describe. */
const termsOf = (described: RelatedField[]) =>
  fc.array(
    fc.record({
      field: fc.constantFrom("unknown field", ...described.map((field) => field.name)),
      termId,
      label: fc.option(fc.string({ maxLength: 5 }), { nil: null }),
      sourceTermId: sourceId,
      sourceLabel: fc.option(fc.string({ maxLength: 5 }), { nil: null }),
    }),
    { maxLength: 12 },
  )

const world = fields.chain((described) => fc.tuple(fc.constant(described), termsOf(described), fc.constantFrom(...TARGETS)))

describe("relatedTermsIn", () => {
  test.prop([world])("puts every related term of the field into the one group of its term, and no other related term into a group", ([described, terms, target]) => {
    const groups = relatedTermsIn(terms, described, target)
    const expected = terms.filter((term) => described.some((field) => field.name === term.field && field.targetField === target))
    expect(groups.flatMap((group) => group.origins)).toHaveLength(expected.length)
    for (const term of expected) expect(groups.filter((group) => group.origins.includes(term)).map((group) => group.termId)).toEqual([term.termId])
  })

  test.prop([world])("has one group for each term, in the order in which the api first gives the term", ([described, terms, target]) => {
    const groups = relatedTermsIn(terms, described, target)
    const expected = terms.filter((term) => described.some((field) => field.name === term.field && field.targetField === target)).map((term) => term.termId)
    expect(groups.map((group) => group.termId)).toEqual([...new Set(expected)])
  })

  test.prop([world])("keeps the origins of a group in the order of the api", ([described, terms, target]) => {
    for (const group of relatedTermsIn(terms, described, target)) {
      const positions = group.origins.map((origin) => terms.indexOf(origin))
      expect(positions).toEqual([...positions].sort((a, b) => a - b))
    }
  })

  test.prop([world])("gives each related term to at most one target field", ([described, terms]) => {
    const placed = TARGETS.flatMap((target) => relatedTermsIn(terms, described, target).flatMap((group) => group.origins))
    expect(new Set(placed).size).toBe(placed.length)
  })
})

const clause = fc.record({ field: fc.constantFrom("tissue", "tissue_from_a", "tissue_from_b"), value: termId })
const origins = fc.array(fc.record({ clauses: fc.array(clause, { maxLength: 4 }) }), { maxLength: 5 })
const key = (each: { field: string; value?: string | undefined }) => `${each.field}\n${each.value}`

describe("relatedTermClauses", () => {
  test.prop([origins])("has every clause of the origins once, in the order of the first occurrence", (given) => {
    const all = given.flatMap((origin) => origin.clauses).map(key)
    expect(relatedTermClauses(given).map(key)).toEqual([...new Set(all)])
  })

  test.prop([origins])("gives the same clauses when its result is the only origin", (given) => {
    const once = relatedTermClauses(given)
    expect(relatedTermClauses([{ clauses: once }])).toEqual(once)
  })
})

describe("relatedOrigin", () => {
  const satisfied = fc.array(fc.record({ field: fc.constant("f"), value: termId }), { maxLength: 4 })
  const labels = fc.dictionary(termId, fc.string({ minLength: 1, maxLength: 5 }))

  test.prop([termId, satisfied, labels])("says that a term of the condition is the same term exactly when its ID is the ID of the related term", (id, clauses, labelOf) => {
    const origin = relatedOrigin({ field: "f", termId: id, label: null, sourceTermId: "S:1", sourceLabel: null, satisfiedClauses: clauses }, [], labelOf)
    expect(origin.conditions.map((condition) => condition.note === "is the same term")).toEqual(clauses.map((each) => each.value === id))
    expect(origin.conditions.map((condition) => condition.term)).toEqual(clauses.map((each) => (Object.hasOwn(labelOf, each.value) ? labelOf[each.value] : each.value)))
  })
})
