import { cn } from "./cn"
import { TermPanelRow } from "./term-panel"

/** Where a related term of a BioSample comes from, as text ready to show. */
export type RelatedOrigin = {
  /** The name of the row of the annotation term, such as "From cell line". */
  fromName: string
  /** The label of the annotation term that gives the related term, or its ID without a label. */
  sourceLabel: string
  sourceId: string
  /** What the annotation term is to the related term, as a sentence without a period. */
  relation?: string
  /** The terms of the condition that the related term satisfies, each with what the term is to the related term. */
  conditions?: readonly { term: string; note: string }[]
  /** The database that states the relation. */
  source?: string
}

/**
 * The rows of a term panel that say where a related term comes from: the annotation term, the relation, the terms of
 * the condition that the related term satisfies, and the source of the relation. A related term with several origins
 * has these rows once for each origin, with a rule between them. A row without a value is omitted.
 */
export const RelatedOrigins = ({ origins }: { origins: readonly RelatedOrigin[] }) => (
  <>
    {origins.map((origin, index) => (
      <div key={index} className={cn(index > 0 && "mt-1.5 border-t border-brand-soft pt-1.5")}>
        <TermPanelRow name={origin.fromName}>
          {origin.sourceLabel} <span className="font-mono text-fs-micro text-ink-soft">{origin.sourceId}</span>
        </TermPanelRow>
        {origin.relation && <TermPanelRow name="Relation">{origin.relation}</TermPanelRow>}
        {origin.conditions && origin.conditions.length > 0 && (
          <TermPanelRow name="Condition">
            {origin.conditions.map((condition, conditionIndex) => (
              <span key={conditionIndex} className="block">
                <span className="rounded-badge bg-brand-tint box-decoration-clone px-1">{condition.term}</span> {condition.note}
              </span>
            ))}
          </TermPanelRow>
        )}
        {origin.source && <TermPanelRow name="Source">{origin.source}</TermPanelRow>}
      </div>
    ))}
  </>
)
