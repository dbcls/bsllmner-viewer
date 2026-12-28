import type { MouseEvent } from "react"
import { Link, useNavigate } from "react-router"

import { loadFailureProps } from "~/lib/api/client"
import { queryFailed, useDataset, useEntries } from "~/lib/api/queries"
import type { AnnotationValue, EntryItem } from "~/lib/api/types"
import { backLinkState } from "~/lib/back-link"
import { ddbjSearchHref, ncbiHref } from "~/lib/external-links"
import { fieldLabel, hasStatusValue, statusInfo, VALUE_STATUSES } from "~/lib/labels"
import { RELATED_TERM_LABEL, RELATED_TERM_MEANING, type RelatedField, relatedFields, relatedOrigin, type RelatedTermGroup, relatedTermsIn } from "~/lib/related-terms"
import type { TablePerPage } from "~/lib/workspace-state"
import { Card, CardFooter, CardHeader, Clamped, cn, EmptyNotice, ErrorNotice, ExternalLink, FrozenTd, HelpHint, InlineLabel, Pager, StatusGlyph, StatusMeanings, StatusPill, TableScroller } from "~/ui"

import { AssayTags } from "../assay-tags"
import { PerPageChooser } from "../per-page-chooser"
import { SkeletonTableRows } from "../skeleton-rows"
import type { WorkspaceState } from "../state"
import { TABLE_CELL, TableMessageRow, Th } from "../table"
import { usePastEnd } from "../use-past-end"
import { useTableTop } from "../use-table-top"
import { RelatedTermHover } from "./related-term-hover"

/** The page of a BioSample. */
const sampleHref = (accession: string): string => `/entries/${accession}`

/** An annotation with an extracted value. A cell leaves a field without one (not stated, or extraction failed) empty. */
const hasValue = (value: AnnotationValue): boolean => hasStatusValue(value.status)

/** The statuses that the cells mark, and so the legend names. */
const CELL_STATUSES = VALUE_STATUSES.map((code) => ({ code, ...statusInfo(code) }))

/** The mark of a related term in a cell, which the legend names after the statuses. */
const RELATED_TERM = { code: "related_term", label: RELATED_TERM_LABEL, meaning: `${RELATED_TERM_MEANING} A cell shows the related terms that the condition matches.`, mark: "linked", tone: "plain" } as const

type EntryRelatedTerm = EntryItem["relatedTerms"][number]

/** One width for every annotation column, so that the columns align; a longer value ends in an ellipsis. */
const ANNOTATION_WIDTH = "w-36 min-w-36 max-w-36"

/**
 * The width of the first column, which does not move when the table scrolls sideways. The column fits the longest
 * accession.
 */
const FROZEN_WIDTH = "w-36 min-w-36 max-w-36"

type SamplesTabProps = {
  state: WorkspaceState
  /** The labels of the terms of the condition, by term ID, as the parse of the condition gives them. */
  labels: Record<string, string>
  onPage: (page: number) => void
  /** Moves to the last page, in the place of the current page of the URL, when the page is past it. */
  onPastEnd: (page: number, from: { q: string | null; page: number }) => void
  onPerPage: (perPage: TablePerPage) => void
  search: string
}

/** The entry list: one row per BioSample, filtered by the full condition. */
export const SamplesTab = ({ state, labels, onPage, onPastEnd, onPerPage, search }: SamplesTabProps) => {
  const navigate = useNavigate()
  const dataset = useDataset()
  const fields = dataset.data?.fields.map((f) => f.name) ?? []
  const related = relatedFields(dataset.data)
  const entries = useEntries({ q: state.q, page: state.page, perPage: state.perPage })
  const total = entries.data?.pagination.total
  const failed = queryFailed(entries)
  usePastEnd(entries, state.page, state.perPage, state.q, onPastEnd)
  const { ref: tableTopRef, onFootPage } = useTableTop(onPage)
  // A click on a row opens the BioSample in the same way as the link in the row. With Cmd, Ctrl, or the middle button, the
  // BioSample opens in a new tab. The new tab has no history state, so its back link goes to the whole dataset. A plain
  // click opens the BioSample in the same tab with the state for the back link.
  const openRow = (event: MouseEvent, accession: string) => {
    // A link or a button in the row does its own work. A press in a panel that a cell opened is not a press on the row:
    // the panel is drawn outside the row, and its events reach the row only through the component tree.
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return
    if (event.target instanceof Element && event.target.closest("a, button")) return
    if (event.metaKey || event.ctrlKey || event.button === 1) window.open(sampleHref(accession), "_blank", "noopener")
    else void navigate(sampleHref(accession), { state: backLinkState(search) })
  }

  return (
    <Card ref={tableTopRef} padding="none" flush busy={entries.isPlaceholderData}>
      <CardHeader>
        <div className="flex min-w-0 grow basis-80 items-center">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <InlineLabel>Status</InlineLabel>
            {CELL_STATUSES.map((status) => (
              <StatusPill key={status.code} mark={status.mark} tone={status.tone} label={status.label} size="sm" />
            ))}
            {related.length > 0 && <StatusPill mark={RELATED_TERM.mark} tone={RELATED_TERM.tone} label={RELATED_TERM.label} size="sm" />}
          </div>
          <HelpHint label="About annotation status">{related.length > 0 ? STATUS_HELP_RELATED : STATUS_HELP}</HelpHint>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-2">
          <PerPageChooser value={state.perPage} onChange={onPerPage} />
          <Pager page={state.page} perPage={state.perPage} total={total} onChange={onPage} failed={failed} />
        </div>
      </CardHeader>
      <TableScroller>
        <table className="w-full min-w-table-min border-separate border-spacing-0 text-fs-body-sm">
          <thead>
            <tr className="bg-surface-subtle">
              <Th width={FROZEN_WIDTH} frozen>
                BioSample
              </Th>
              {["Title", "Organism", "Assay", "BioProject", "Published"].map((column) => (
                <Th key={column}>{column}</Th>
              ))}
              {fields.map((field) => (
                <Th key={field} width={ANNOTATION_WIDTH}>
                  {fieldLabel(field)}
                </Th>
              ))}
              <Th>Links</Th>
            </tr>
          </thead>
          <tbody>
            {failed && (
              <TableMessageRow columns={COLUMNS + fields.length}>
                <div className="p-4">
                  <ErrorNotice {...loadFailureProps(entries.error, "load the BioSamples", () => void entries.refetch())} />
                </div>
              </TableMessageRow>
            )}
            {entries.data?.pagination.total === 0 && (
              <TableMessageRow columns={COLUMNS + fields.length}>
                <EmptyNotice>No BioSamples match this condition.</EmptyNotice>
              </TableMessageRow>
            )}
            {entries.data === undefined && !failed && <SkeletonTableRows rows={state.perPage} columns={[...LEAD_SKELETONS, ...fields.map(() => "w-24"), "w-20"]} frozen />}
            {(entries.data?.items ?? []).map((row) => (
              <tr
                key={row.identifier}
                onClick={(event) => openRow(event, row.identifier)}
                onAuxClick={(event) => event.button === 1 && openRow(event, row.identifier)}
                className="group cursor-pointer hover:bg-brand-soft"
              >
                <FrozenTd className={cn(TABLE_CELL, FROZEN_WIDTH, "truncate font-mono text-fs-label whitespace-nowrap")}>
                  <Link
                    to={sampleHref(row.identifier)}
                    state={backLinkState(search)}
                    onClick={(event) => event.stopPropagation()}
                    onAuxClick={(event) => event.stopPropagation()}
                    className="text-brand no-underline hover:text-brand-deep"
                  >
                    {row.identifier}
                  </Link>
                </FrozenTd>
                <td className={cn(TABLE_CELL, "max-w-64 truncate")} title={row.title ?? ""}>
                  {row.title}
                </td>
                <td className={cn(TABLE_CELL, "whitespace-nowrap text-ink-mid")}>{row.organism?.name}</td>
                <td className={cn(TABLE_CELL, "whitespace-nowrap")}>
                  <AssayTags assays={row.libraryStrategy} targetAssays={dataset.data?.targetAssays ?? []} />
                </td>
                <td className={cn(TABLE_CELL, "font-mono text-fs-label whitespace-nowrap")}>
                  <BioProjectLinks accessions={row.bioprojects} />
                </td>
                <td className={cn(TABLE_CELL, "font-mono text-fs-label whitespace-nowrap")}>{row.datePublished}</td>
                {fields.map((field) => {
                  const values = (row.annotations[field] ?? []).filter(hasValue)
                  return (
                    <td key={field} className={cn(TABLE_CELL, ANNOTATION_WIDTH)}>
                      <AnnotationCell field={field} values={values} relatedTerms={relatedTermsIn(row.relatedTerms, related, field)} related={related} labels={labels} />
                    </td>
                  )
                })}
                <td className={cn(TABLE_CELL, "text-fs-label whitespace-nowrap")}>
                  <RowLinks row={row} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroller>
      <CardFooter>
        <div className="ml-auto">
          <Pager page={state.page} perPage={state.perPage} total={total} onChange={onFootPage} failed={failed} label="Pages (bottom)" />
        </div>
      </CardFooter>
    </Card>
  )
}

/** The columns of the table besides the annotation columns: BioSample, Title, Organism, Assay, BioProject, Published, and Links. */
const COLUMNS = 7

/** The widths of the skeletons of the columns before the annotation columns, near the widths of their values. */
const LEAD_SKELETONS = ["w-24", "w-48", "w-24", "w-16", "w-20", "w-20"]

const STATUS_SENTENCES = ["A value in quotes is the extracted text, for which no term was adopted.", "An empty cell has no extracted value."]

const STATUS_HELP = <StatusMeanings statuses={CELL_STATUSES}>{STATUS_SENTENCES}</StatusMeanings>

/** The help of a dataset with related term fields, which also says what the mark of a related term means. */
const STATUS_HELP_RELATED = <StatusMeanings statuses={[...CELL_STATUSES, RELATED_TERM]}>{STATUS_SENTENCES}</StatusMeanings>

/** The values of a cell shown before the rest go behind a button, so that a cell takes at most three lines, as the assays do. */
const CELL_VALUES_SHOWN = 2

type AnnotationCellProps = {
  field: string
  values: AnnotationValue[]
  /** The related terms of the row's BioSample in the field that the condition matches, one for each term. */
  relatedTerms: RelatedTermGroup<EntryRelatedTerm>[]
  /** The related term fields of the dataset. */
  related: readonly RelatedField[]
  /** The labels of the terms of the condition, by term ID. */
  labels: Record<string, string>
}

/**
 * The values of one annotation field of the row's BioSample, one per line: the annotations, and then the related terms
 * of the field that the condition matches. A value longer than the column ends with an ellipsis. The title of an
 * annotation gives the whole of it, and the panel of a related term gives its label.
 */
const AnnotationCell = ({ field, values, relatedTerms, related, labels }: AnnotationCellProps) => {
  if (values.length === 0 && relatedTerms.length === 0) return null
  return (
    <Clamped
      shown={CELL_VALUES_SHOWN}
      items={[
        ...values.map((value, index) => {
          const info = statusInfo(value.status)
          const text = value.termId ? (value.label ?? value.termId) : value.value ? `“${value.value}”` : ""
          return (
            <span key={index} title={annotationTitle(field, value)}>
              <span className="mr-1">
                <StatusGlyph mark={info.mark} tone={info.tone} label={info.label} />
              </span>
              <span className={value.termId ? "text-ink" : "text-ink-soft"}>{text}</span>
            </span>
          )
        }),
        // The term itself ends with the ellipsis, so that its panel opens beside the part of the term that the cell shows.
        ...relatedTerms.map((term) => (
          <span key={`related:${term.termId}`} className="flex items-baseline">
            <span className="mr-1 shrink-0">
              <StatusGlyph mark={RELATED_TERM.mark} tone={RELATED_TERM.tone} label={RELATED_TERM.label} />
            </span>
            <RelatedTermHover termId={term.termId} label={term.label ?? term.termId} origins={term.origins.map((origin) => relatedOrigin(origin, related, labels))} />
          </span>
        )),
      ]}
    />
  )
}

const annotationTitle = (field: string, value: AnnotationValue): string => {
  const target = value.termId ? `${value.label ?? ""} (${value.termId})` : "no term"
  return `${fieldLabel(field)}: extracted “${value.value ?? ""}” → ${target}, ${statusInfo(value.status).label}`
}

/** The BioProjects of the row's BioSample, one per line like the assays, in DDBJ Search. */
const BioProjectLinks = ({ accessions }: { accessions: string[] }) => (
  <Clamped
    shown={CELL_VALUES_SHOWN}
    items={accessions.map((accession) => (
      <ExternalLink key={accession} href={ddbjSearchHref("bioproject", accession)}>
        {accession}
      </ExternalLink>
    ))}
  />
)

/** The pages of the row's BioSample in DDBJ Search and NCBI. */
const RowLinks = ({ row }: { row: EntryItem }) => (
  <span className="inline-flex gap-3">
    <ExternalLink href={ddbjSearchHref("biosample", row.identifier)}>DDBJ</ExternalLink>
    <ExternalLink href={ncbiHref("biosample", row.identifier)}>NCBI</ExternalLink>
  </span>
)
