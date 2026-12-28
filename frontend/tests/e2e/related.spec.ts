import { type APIRequestContext, expect, type Page, test } from "@playwright/test"

import { type Clause, countOf, dataset, entries, entry, relatedDistribution, type RelatedField, relatedFields, select, terms } from "./_api"
import {
  addTermButton,
  choose,
  conditionPanel,
  conditionRegion,
  escapeRegExp,
  expectChosen,
  expectCounted,
  expectQ,
  fieldLabel,
  formatCount,
  qOf,
  skipUnless,
  termPicker,
  workspaceUrl,
} from "./_helpers"

/**
 * A related term field of the dataset and a term of its target field that gets BioSamples through the field: the first
 * related term field that adds BioSamples to one of the most frequent terms of its target field. `position` is the place
 * of the field among the related term fields of the same target field, which is the place of its switch under a term.
 */
const startingPoint = async (request: APIRequestContext) => {
  const fields = relatedFields(await dataset(request))
  skipUnless(fields.length > 0, "the dataset has no related term field")
  const found = await firstAdding(request, fields)
  skipUnless(found, "no related term field adds BioSamples to a frequent term of its target field")
  const ofTarget = fields.filter((other) => other.targetField === found.field.targetField)
  return { ...found, switches: ofTarget.length, position: ofTarget.indexOf(found.field) }
}

const firstAdding = async (request: APIRequestContext, fields: RelatedField[]) => {
  for (const field of fields) {
    const term = (await relatedDistribution(request, field.targetField, field.name)).elements.find((element) => element.relatedCount > 0)
    if (term) return { field, term }
  }
  return null
}

const clauseOn = (field: string, value: string): Clause => ({ field, value })

/** The condition of a term with the switch of a related term field on, as the UI derives it. */
const withSwitchOn = (request: APIRequestContext, field: RelatedField, termId: string): Promise<string> =>
  select(request, null, [clauseOn(field.targetField, termId), clauseOn(field.name, termId)])

/**
 * Flips a switch as a person does, by its label. The checkbox of a switch is hidden inside the label, so Playwright
 * cannot click the checkbox itself.
 */
const flip = async (page: Page, name: string): Promise<void> => {
  await page.locator("label").filter({ has: page.getByRole("switch", { name, exact: true }) }).click()
}

/** The first BioSample of a condition on a related term field alone, with the first related term that the condition matches. */
const firstMatch = async (request: APIRequestContext, field: RelatedField, termId: string) => {
  const q = `${field.name}:"${termId}"`
  const [item] = (await entries(request, q)).items
  const related = item?.relatedTerms[0]
  if (!item || !related) throw new Error("a condition on a related term field matches no BioSample with a related term")
  return { q, item, related, label: related.label ?? related.termId, source: related.sourceLabel ?? related.sourceTermId }
}

test.describe("related terms", () => {
  test("a switch under a term of the condition shows what its related term field adds, and adds and removes the clause on that field", async ({ page, request }) => {
    const { field, term, switches, position } = await startingPoint(request)
    const q = await select(request, null, [clauseOn(field.targetField, term.value)])
    const on = await withSwitchOn(request, field, term.value)
    const [counted] = (await relatedDistribution(request, field.targetField, field.name, { q, elements: [term.value] })).elements
    if (!counted) throw new Error("the api does not count the term of the condition")
    await page.goto(workspaceUrl({ q }))
    await expectCounted(page)
    const ofTerm = conditionPanel(page).getByRole("switch", { name: new RegExp(` for ${escapeRegExp(term.label)}$`) })
    await expect(ofTerm).toHaveCount(switches)
    const control = ofTerm.nth(position)
    await expect(control).not.toBeChecked()
    await expect(control).toHaveAccessibleDescription(`+${formatCount(counted.relatedCount)}`)
    const name = await control.getAttribute("aria-label")
    if (!name) throw new Error("the switch has no name")

    await flip(page, name)
    await expectQ(page, on)
    await expect(conditionPanel(page).getByRole("switch", { name, exact: true })).toBeChecked()
    await expect(conditionRegion(page).getByText(/^Related: /)).toBeVisible()
    await expect(conditionRegion(page)).toContainText(formatCount(await countOf(request, on)))
    // The count beside the switch is what the field adds to the annotations, so it stays the same while the switch is on.
    await expect(conditionPanel(page).getByRole("switch", { name, exact: true })).toHaveAccessibleDescription(`+${formatCount(counted.relatedCount)}`)

    await flip(page, name)
    await expectQ(page, q)
    await expect(conditionRegion(page).getByText(/^Related: /)).toHaveCount(0)
  })

  test("removing the chip of a term also removes the clauses of its switches", async ({ page, request }) => {
    const { field, term } = await startingPoint(request)
    await page.goto(workspaceUrl({ q: await withSwitchOn(request, field, term.value) }))
    await conditionRegion(page).getByRole("button", { name: `Remove ${term.label}`, exact: true }).click()
    await expectQ(page, null)
    await expect(conditionPanel(page).getByRole("switch")).toHaveCount(0)
  })

  test("the term picker offers the switches of a chosen field only, and a picked term enters the condition with the switches that are on", async ({ page, request }) => {
    const { field, term, switches, position } = await startingPoint(request)
    const hit = (await terms(request, field.targetField, term.value, field.name)).find((each) => each.termId === term.value)
    if (!hit) throw new Error("the term search does not find the term by its ID")
    await page.goto("/entries")
    await addTermButton(page).click()
    const picker = termPicker(page)
    await expect(picker).toBeVisible()
    await expect(picker.getByRole("switch")).toHaveCount(0)

    await choose(picker.getByRole("combobox", { name: "Field" }), fieldLabel(field.targetField))
    await expect(picker.getByRole("switch")).toHaveCount(switches)
    for (const control of await picker.getByRole("switch").all()) await expect(control).not.toBeChecked()
    await picker.getByRole("textbox", { name: "Search terms" }).fill(term.value)
    const row = picker.getByRole("button").filter({ hasText: term.value })
    const added = `+${formatCount(hit.relatedCount)}`
    await expect(row).toBeVisible()
    await expect(row).not.toContainText(added)

    await picker.locator("label").filter({ has: page.getByRole("switch") }).nth(position).click()
    await expect(picker.getByRole("switch").nth(position)).toBeChecked()
    await expect(row).toContainText(added)
    await expect(row).toContainText(formatCount(hit.count))
    await row.click()
    await expect(picker).toBeHidden()
    await expectQ(page, await select(request, null, hit.clauses))
    await expect(conditionRegion(page).getByText(/^Related: /)).toBeVisible()

    // The picker opens again on every field, without a switch.
    await addTermButton(page).click()
    await expectChosen(picker.getByRole("combobox", { name: "Field" }), "All fields")
    await expect(picker.getByRole("switch")).toHaveCount(0)
  })

  test("the entry list shows a related term that the condition matches, and its panel names the annotation term and the term of the condition", async ({ page, request }) => {
    const { field, term } = await startingPoint(request)
    const { q, item, related, label, source } = await firstMatch(request, field, term.value)
    await page.goto(workspaceUrl({ q }))
    await expect(page.getByRole("main").getByText("Related term", { exact: true })).toBeVisible()
    const row = page.getByRole("row").filter({ hasText: item.identifier })
    const marked = row.getByRole("listitem").filter({ has: page.getByRole("img", { name: "Related term" }) }).first()
    await expect(marked).toHaveText(label)
    await marked.getByText(label, { exact: true }).hover()
    const panel = page.getByRole("dialog", { name: label })
    await expect(panel).toContainText(related.termId)
    await expect(panel).toContainText(`${source} ${related.sourceTermId}`)
    await expect(panel).toContainText(`${term.label} ${related.termId === term.value ? "is the same term" : "is an upper term"}`)
    // The pointer on a related term opens the panel, and does not open the page of the BioSample.
    await expect(page).toHaveURL((url) => url.pathname === "/entries")
  })

  test("the page of a BioSample shows a related term with the annotation term that gives it, and the term links to the BioSamples of the term and its related term fields", async ({ page, request }) => {
    const { field, term } = await startingPoint(request)
    const { item } = await firstMatch(request, field, term.value)
    const all = (await entry(request, item.identifier)).relatedTerms
    const [related] = all
    if (!related) throw new Error("the BioSample has no related term")
    // Several related term fields can give the same term. The page shows the term once, with the clauses of each of them.
    const sameTerm = all.filter((each) => each.termId === related.termId)
    const clauses = sameTerm.flatMap((each) => each.clauses).filter((clause, index, every) => every.findIndex((other) => other.field === clause.field && other.value === clause.value) === index)
    const expected = await select(request, null, clauses)
    const label = related.label ?? related.termId
    const source = related.sourceLabel ?? related.sourceTermId

    await page.goto(`/entries/${item.identifier}`)
    await expect(page.getByText(`From ${source}`, { exact: true }).first()).toBeVisible()
    // An annotation of the same term comes before the related term.
    await page.getByRole("button", { name: `${label} ${related.termId}`, exact: true }).last().click()
    const panel = page.getByRole("dialog", { name: label })
    await expect(panel).toContainText(`${source} ${related.sourceTermId}`)
    await panel.getByRole("link", { name: /Show BioSamples with this term/ }).click()
    await expect(page).toHaveURL((url) => url.pathname === "/entries")
    expect(qOf(page)).toBe(expected)
    await expect(conditionRegion(page).getByRole("button", { name: `Remove ${label}`, exact: true })).toBeVisible()
    await expect(conditionRegion(page).getByText(/^Related: /)).toBeVisible()
  })
})
