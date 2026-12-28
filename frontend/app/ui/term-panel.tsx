import type { ReactNode } from "react"

import { cn } from "./cn"
import { Skeleton } from "./skeleton"
import { ExternalLink } from "./text-link"

/** What the panel of a term shows besides its label and ID, as text ready to show. */
export type TermPanelDetails = {
  synonyms: string[]
  /** The parent terms, each by its label or, without one, its ID. */
  parents: string[]
  /** The name of the ontology of the term, or null for an ontology that the dataset does not describe. */
  ontologyName: string | null
  /** The page of the term on the site of its ontology, or null when there is none. */
  url: string | null
}

type TermPanelProps = {
  /** The label of the term. The panel shows the label at once, also while the details load. */
  label: string
  termId: string
  /** Undefined while the details load, and null when there are none. */
  details: TermPanelDetails | null | undefined
  /** An action at the right end of the last line, such as a link to the BioSamples with the term. */
  action?: ReactNode
  /** Rows before the synonyms and the parent terms, such as the rows that say where a related term comes from. */
  children?: ReactNode
  /** The panel leaves out the synonyms and the parent terms, so that `children` are its only rows. */
  brief?: boolean
}

/** One row of a term panel: a name, and the value that the name describes. */
export const TermPanelRow = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="grid grid-cols-[92px_1fr] gap-2.5 py-1">
    <span className="text-fs-label font-medium text-ink-soft">{name}</span>
    <span className="min-w-0 text-fs-body-sm wrap-anywhere text-ink">{children}</span>
  </div>
)

/**
 * The details of a term in a popover: the label, the ID, the rows that the caller gives, the synonyms, and the parent
 * terms, with a link to the page of the term on the site of its ontology, named after the ontology, and an action. A row
 * without values, a link without a URL, and a last line without a link or an action are omitted. In a panel that is
 * too low for all rows, the rows scroll, and the label, the ID, and the last line stay in view.
 */
export const TermPanel = ({ label, termId, details, action, children, brief = false }: TermPanelProps) => {
  const link = details?.url && details.ontologyName ? <ExternalLink href={details.url}>{details.ontologyName}</ExternalLink> : null
  const loading = !brief && details === undefined
  const synonyms = !brief && details ? details.synonyms : []
  const parents = !brief && details ? details.parents : []
  return (
    <>
      <div className="shrink-0 text-fs-body font-semibold text-ink">{label}</div>
      <div className="mt-0.5 mb-2 shrink-0 font-mono text-fs-label text-ink-soft">{termId}</div>
      <div data-panel-scroll className="min-h-0 overflow-y-auto">
        {children}
        {(loading || synonyms.length > 0 || parents.length > 0) && (
          // A rule parts the rows of the caller from the rows of the term.
          <div aria-hidden={loading || undefined} className={cn(Boolean(children) && "mt-1.5 border-t border-brand-soft pt-1.5")}>
            {loading ? (
              <>
                <TermPanelRow name="Synonyms">
                  <Skeleton className="w-48" />
                </TermPanelRow>
                <TermPanelRow name="Parent terms">
                  <Skeleton className="w-32" />
                </TermPanelRow>
              </>
            ) : (
              <>
                {synonyms.length > 0 && <TermPanelRow name="Synonyms">{synonyms.join(", ")}</TermPanelRow>}
                {parents.length > 0 && <TermPanelRow name="Parent terms">{parents.join(", ")}</TermPanelRow>}
              </>
            )}
          </div>
        )}
      </div>
      {(link || action) && (
        <div className="mt-2 flex shrink-0 items-center justify-between gap-4 border-t border-border-soft pt-2.5 text-fs-body-sm">
          <span>{link}</span>
          {action}
        </div>
      )}
    </>
  )
}
