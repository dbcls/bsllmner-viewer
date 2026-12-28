import { useQueryClient } from "@tanstack/react-query"
import { Fragment, useState } from "react"

import { failureMessage, isInvalidCondition, loadFailureProps } from "~/lib/api/client"
import { parsedConditionOptions, queryFailed, useDataset, useDistribution, useEntries, useProjects } from "~/lib/api/queries"
import { formatCount } from "~/lib/format"
import { NO_TERM, unitLabel } from "~/lib/labels"
import { type RelatedField, relatedFields, relatedMarkText, relatedTargets } from "~/lib/related-terms"
import { ACTION_ICON, busyClass, Button, Chip, cn, CopyButton, ErrorNotice, LinkButton, Segmented, Skeleton, StatusMark, TextArea } from "~/ui"

import { clauseLabel, type ConditionGroup, conditionGroups, describeAst, groupLabel, relatedClausesOf } from "./ast"
import { TermIdHover } from "./term-id-hover"
import type { Condition } from "./use-condition"

type Mode = "visual" | "query"

type ConditionBarProps = {
  q: string | null
  condition: Condition
  onShare: () => Promise<boolean>
  onApi: () => void
  exportMenu: React.ReactNode
}

const LINE = "absolute bg-brand-light"

type RailProps = {
  index: number
  count: number
}

/**
 * The left column of one row of the condition. The first row holds the badge; a line runs from it down to the last row
 * and branches to each row at the height of the row's first line (`top-3.5`, the middle of `h-7`).
 */
const Rail = ({ index, count }: RailProps) => {
  const first = index === 0
  const last = index === count - 1
  return (
    <span className="relative w-rail-col shrink-0 self-stretch">
      <span aria-hidden="true">
        {!last && <span className={cn(LINE, "-bottom-1 left-1/2 w-0.5 -translate-x-1/2", first ? "top-3.5" : "top-0")} />}
        {last && !first ? (
          <span className="absolute top-0 left-1/2 -right-1 h-3.75 -translate-x-px rounded-bl-button border-b-2 border-l-2 border-brand-light" />
        ) : (
          <span className={cn(LINE, "top-3.5 left-1/2 -right-1 h-0.5 -translate-y-1/2")} />
        )}
      </span>
      {first && (
        <span className="absolute top-3.5 left-1/2 flex h-4 w-9 -translate-1/2 items-center justify-center rounded-tag bg-brand text-fs-badge leading-none font-bold tracking-widest text-white">
          {count > 1 ? "AND" : "ALL"}
        </span>
      )}
    </span>
  )
}

type RowProps = {
  index: number
  count: number
  label: string
  children: React.ReactNode
}

/** One AND-ed part of the condition: the rail, the field name in a fixed column, and the values. */
const Row = ({ index, count, label, children }: RowProps) => (
  <div className="flex items-start">
    <Rail index={index} count={count} />
    <span className="flex h-7 w-condition-label shrink-0 items-center pr-2 pl-2.5 text-fs-body-sm text-ink-mid">
      <span className="truncate py-1 text-trim-cap">{label}</span>
    </span>
    <div className="min-w-0 flex-1">{children}</div>
  </div>
)

type TreeProps = {
  groups: ConditionGroup[]
  condition: Condition
  /** The fields whose values are ontology terms. The chip of a term shows the term ID after the label. */
  termFields: ReadonlySet<string>
  /** The related term fields of the dataset. The chip of a term names those that the condition has for the term. */
  related: RelatedField[]
}

/**
 * The mark on the chip of a term that the condition also matches through related term fields. The condition panel has
 * the switches that turn these fields on and off. The mark keeps its width when the label of the chip is cut.
 */
const RelatedMark = ({ fields }: { fields: RelatedField[] }) => (
  <span className="ml-1.5 inline-flex shrink-0 items-center gap-1 rounded-badge border border-brand-light px-1 text-fs-micro font-normal text-ink-mid">
    <StatusMark mark="linked" />
    {relatedMarkText(fields)}
  </span>
)

/** The values of a row of the condition, as high as the first line of the rail (h-7), whose AND badge is at its middle (top-3.5). */
const ROW_VALUES = "inline-flex min-h-7 max-w-full items-center border border-transparent px-1"

const Tree = ({ groups, condition, termFields, related }: TreeProps) => {
  const targets = relatedTargets(related)
  return (
    <div className="flex flex-col gap-1">
      {groups.map((group, index) =>
        group.kind === "keyword" ? (
          <Row key="keyword" index={index} count={groups.length} label="Keyword">
            <span className={ROW_VALUES}>
              <Chip name={group.text} onRemove={() => void condition.setKeyword("")}>
                {group.text}
              </Chip>
            </span>
          </Row>
        ) : group.kind === "clauses" ? (
          <Row key={group.field} index={index} count={groups.length} label={groupLabel(group.field)}>
            <span className={cn(ROW_VALUES, "flex-wrap gap-1")}>
              {group.clauses.map((clause, clauseIndex) => {
              // The clauses on related term fields with the term of the chip belong to the chip, and leave with it.
                const on = relatedClausesOf(clause, group.related, targets)
                const onFields = related.filter((field) => on.some((other) => other.field === field.name))
                return (
                  <Fragment key={`${clause.field}:${clause.value ?? clause.from}`}>
                    {clauseIndex > 0 && <span className="px-0.5 text-fs-badge leading-none font-bold tracking-widest text-brand">OR</span>}
                    <Chip
                      name={clauseLabel(clause, condition.labels)}
                      onRemove={() => void condition.remove([clause, ...on])}
                      mark={onFields.length > 0 && <RelatedMark fields={onFields} />}
                    >
                      {clauseLabel(clause, condition.labels)}
                      {termFields.has(clause.field) && clause.value && clause.value !== NO_TERM && (
                        <>
                          {" "}
                          <TermIdHover termId={clause.value} label={clauseLabel(clause, condition.labels)} onTint />
                        </>
                      )}
                    </Chip>
                  </Fragment>
                )
              })}
            </span>
          </Row>
        ) : (
          <Row key={`expression-${index}`} index={index} count={groups.length} label="Expression">
            <span className={ROW_VALUES}>
              <Chip kind="soft">
                {describeAst(group.node, condition.labels)}
              </Chip>
            </span>
          </Row>
        ),
      )}
    </div>
  )
}

/** Undefined while the count loads, and null when the count is unavailable. */
type Count = number | null | undefined

/** The units of the counts of the condition bar, in the order of the bar. */
const TOTAL_UNITS = ["biosample", "sra-experiment", "bioproject"] as const

type TotalsProps = {
  /** One count for each of `TOTAL_UNITS`. */
  counts: Count[]
  /** Some of the counts are still those of the previous condition. */
  stale: boolean
}

/**
 * The counts of the condition in each unit. A count that has not loaded is a skeleton beside its unit, so the line
 * keeps its place. After a change of the condition, the line keeps the counts of the previous condition and is pale
 * until every count of the new condition has arrived, so that it never shows counts of two conditions side by side.
 */
const Totals = ({ counts, stale }: TotalsProps) => {
  const [settled, setSettled] = useState(counts)
  if (!stale && counts.some((count, index) => count !== settled[index])) setSettled(counts)
  const shown = stale ? settled : counts
  return (
    <p
      aria-live="polite"
      aria-busy={stale || shown.includes(undefined) || undefined}
      className={cn("flex flex-wrap items-baseline gap-x-4 gap-y-1", busyClass(stale))}
    >
      {TOTAL_UNITS.map((unit, index) => (
        <TotalCount key={unit} count={shown[index]} unit={unitLabel(unit)} />
      ))}
    </p>
  )
}

const TotalCount = ({ count, unit }: { count: Count; unit: string }) => (
  <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
    <span className="text-fs-body font-semibold text-ink tabular-nums">{count === undefined ? <Skeleton className="w-16" /> : count === null ? "–" : formatCount(count)}</span>
    <span className="text-fs-label text-ink-soft">{unit}</span>
  </span>
)

/**
 * The number of rows that the tree of a condition string will take: one per field that the string names. Values in
 * quotes (double or single, with a backslash escaping a character) are omitted, since a term ID such as
 * `"EFO:0004038"` looks like a field. As in the condition grammar, a single quote starts a phrase only where a word
 * cannot continue: at the start, or after white space or a character that a word cannot have. A single quote inside a
 * word, as in `Alzheimer's`, is part of the word. A single-quoted phrase closes only at a quote that white space, `)`,
 * or the end follows, so `'Alzheimer's disease'` is one phrase, and a quote that no such quote follows starts a word.
 * A related term field counts as its target field (`targets`), because its clause is in the row of that field.
 * Used for the skeleton rows while the condition is parsed, so that the bar has its height before the tree arrives.
 */
export const estimatedRows = (q: string, targets: Record<string, string> = {}): number => {
  const unquoted = q.replace(/"(?:[^"\\]|\\.)*"|(?<![^\s:()[\]"{}^~*?/])'(?:[^'\\]|\\.|'(?=[^\s)]))*'(?![^\s)])/g, '""')
  const fields = [...unquoted.matchAll(/(?:^|[\s(])([A-Za-z_]\w*):/g)].map((match) => match[1] ?? "").map((field) => (Object.hasOwn(targets, field) ? targets[field] : field))
  return Math.max(1, new Set(fields).size)
}

const SkeletonRows = ({ count }: { count: number }) => (
  <div aria-busy="true" className="flex flex-col gap-1">
    {Array.from({ length: count }, (_, index) => (
      <div key={index} className="flex h-7 items-center">
        <span className="w-rail-col shrink-0" />
        <span className="w-condition-label shrink-0 pr-2 pl-2.5">
          <Skeleton className="w-20" />
        </span>
        <Skeleton kind="block" className="h-6 w-40" />
      </div>
    ))}
  </div>
)

/** The current condition as a query tree or as the editable string, with its totals and the outputs that belong to it. */
export const ConditionBar = ({ q, condition, onShare, onApi, exportMenu }: ConditionBarProps) => {
  const [mode, setMode] = useState<Mode>("visual")
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState(q ?? "")
  // The condition that the draft was last set from. When the condition changes, the draft starts over from it.
  const [draftOf, setDraftOf] = useState(q)
  if (draftOf !== q) {
    setDraftOf(q)
    setDraft(q ?? "")
  }
  const [draftError, setDraftError] = useState<string | null>(null)
  // The counts are not asked for while the condition cannot be read.
  const readable = !condition.parseError
  const biosamples = useEntries({ q, page: 1, perPage: 1 }, readable)
  // Only BioSamples are entries. The total of a distribution in SRA Experiments without self-exclusion is the number of
  // SRA Experiments under the condition. The request sets `limit` to 1, because only the total is used.
  const experiments = useDistribution({ field: "library_strategy", q, unit: "sra-experiment", selfExclusion: false, limit: 1 }, readable)
  const projects = useProjects({ q, selfExclusion: false, sort: "biosampleCount:desc", page: 1, perPage: 1 }, readable)
  const dataset = useDataset()
  const termFields = new Set(dataset.data?.dslFields.filter((field) => field.kind === "term").map((field) => field.name))
  const related = relatedFields(dataset.data)
  const targets = relatedTargets(related)
  const groups = conditionGroups(condition.ast, condition.selected, condition.keywordText, targets)

  const apply = async () => {
    const text = draft.trim()
    if (!text) {
      condition.clear()
      setDraftError(null)
      return
    }
    try {
      const parsed = await queryClient.fetchQuery(parsedConditionOptions(draft))
      setDraftError(null)
      if (parsed) condition.applyText(parsed.q)
    } catch (error) {
      setDraftError(failureMessage(error, "load the condition"))
    }
  }

  const countOf = (query: { isError: boolean; data: unknown }, count: number | undefined): Count => (!readable || queryFailed(query) ? null : count)
  const counts = [
    countOf(biosamples, biosamples.data?.pagination.total),
    countOf(experiments, experiments.data?.total),
    countOf(projects, projects.data?.pagination.total),
  ]
  const stale = readable && [biosamples, experiments, projects].some((query) => query.isPlaceholderData)

  return (
    <section aria-label="Condition" className="flex shrink-0 items-start gap-3 border-b border-border-soft bg-surface px-workspace-gutter py-2.5">
      <div className="flex min-w-0 flex-1 flex-col self-stretch overflow-hidden rounded-card border border-border-soft bg-surface shadow-card">
        <div className="flex flex-1 items-start gap-4 px-3 py-2">
          <div className="min-w-0 flex-1">
            {mode === "visual" ? (
              condition.parseError ? (
                isInvalidCondition(condition.parseError) ? (
                  <ErrorNotice message={`The condition in the URL is not valid: ${condition.parseError.message}`} />
                ) : (
                  <ErrorNotice {...loadFailureProps(condition.parseError, "load the condition", condition.retryParse)} />
                )
              ) : condition.parsing && q ? (
                <SkeletonRows count={estimatedRows(q, targets)} />
              ) : groups.length === 0 ? (
                <div className="flex min-h-7 items-center px-1 text-fs-body-sm text-ink-soft">No condition. All entries of the dataset are shown.</div>
              ) : (
                <Tree groups={groups} condition={condition} termFields={termFields} related={related} />
              )
            ) : (
              <div className="px-1">
                <div className="flex items-start gap-2">
                  <TextArea
                    value={draft}
                    onChange={setDraft}
                    rows={2}
                    mono
                    spellCheck={false}
                    placeholder='disease:"MONDO:0007254" AND library_strategy:ATAC-seq'
                    aria-label="Condition"
                  />
                  <Button size="sm" onClick={() => void apply()}>
                    Apply
                  </Button>
                </div>
                {draftError && (
                  <div role="alert" className="mt-1 text-fs-body-sm text-critical-fg">
                    {draftError}
                  </div>
                )}
              </div>
            )}
          </div>
          <Segmented
            ariaLabel="Condition display"
            size="md"
            options={[
              { value: "visual", label: "Visual" },
              { value: "query", label: "Query" },
            ]}
            value={mode}
            onChange={(value) => {
              setMode(value)
              setDraft(q ?? "")
              setDraftError(null)
            }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border-soft bg-surface-subtle px-4 py-1.5">
          <Totals counts={counts} stale={stale} />
          {q && (
            <LinkButton size="md" icon={ACTION_ICON.clear} onClick={condition.clear}>
              Clear all
            </LinkButton>
          )}
        </div>
      </div>
      <div className="flex shrink-0 flex-col gap-1">
        <CopyButton size="xs" block onCopy={onShare}>
          Share
        </CopyButton>
        {exportMenu}
        <Button kind="secondary" size="xs" block icon={ACTION_ICON.openDialog} onClick={onApi} aria-haspopup="dialog">
          API
        </Button>
      </div>
    </section>
  )
}
