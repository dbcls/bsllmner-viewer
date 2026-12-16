import type { ReactNode } from "react"
import { Link } from "react-router"

import type { Clause } from "~/lib/api/types"
import { useConditionHref } from "~/lib/condition-href"
import { crawlRel } from "~/lib/site"
import { ACTION_ICON, Icon } from "~/ui"

type BioSamplesLinkProps = {
  /** The clauses whose condition alone the workspace opens with. */
  clauses: Clause[]
  /** The accessible name, when the text alone does not say which BioSamples the link shows. It starts with the text. */
  label?: string
  children: ReactNode
}

/**
 * A link to the list of the BioSamples of an element of the page, such as a term or a BioProject. Before the api returns
 * the condition, the text looks the same but has no link. If the api cannot return the condition, the text is marked as
 * unavailable.
 */
export const BioSamplesLink = ({ clauses, label, children }: BioSamplesLinkProps) => {
  const { href, failed } = useConditionHref(clauses)
  const text = (
    <>
      {children} <Icon name={ACTION_ICON.goTo} />
    </>
  )
  return href ? (
    <Link to={href} rel={crawlRel(href)} aria-label={label} className="whitespace-nowrap text-brand no-underline hover:text-brand-deep">
      {text}
    </Link>
  ) : (
    <span aria-disabled={failed || undefined} className={failed ? "whitespace-nowrap text-ink-soft" : "whitespace-nowrap text-brand"}>
      {text}
    </span>
  )
}
