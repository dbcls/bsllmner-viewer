import { type ReactNode, useId } from "react"

import { cn } from "./cn"
import { FOCUS_RING_WITHIN } from "./focus"
import { busyClass } from "./skeleton"

type ToggleProps = {
  label: ReactNode
  /** The name of the switch for assistive technology, when the label alone does not say what the switch belongs to. It starts with the label. */
  name?: string
  checked: boolean
  onChange: () => void
  /** The switch is shown but cannot be changed, for example when there is nothing for it to show or hide. */
  disabled?: boolean
  /** A count at the right edge of the row, such as what the switch adds. With a count, the switch takes the whole row. */
  count?: ReactNode
  /** The count is a previous result while the next one loads (`busyClass`). The switch itself can still be changed. */
  countBusy?: boolean
}

/**
 * A switch with its label to the right. The count, when there is one, is the description of the switch and not a part of
 * its name, so that the name stays the same while the count changes.
 */
export const Toggle = ({ label, name, checked, onChange, disabled = false, count, countBusy = false }: ToggleProps) => {
  const countId = useId()
  return (
    <label
      className={cn(
        "items-center gap-1.5 text-fs-label select-none",
        count === undefined ? "inline-flex" : "flex",
        disabled ? "cursor-not-allowed text-ink-softer" : "cursor-pointer text-ink-mid",
      )}
    >
      <span
        className={cn(
          "relative inline-block h-4 w-7 shrink-0 rounded-pill transition-colors",
          checked && !disabled ? "bg-brand" : "bg-border-soft",
          FOCUS_RING_WITHIN,
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 left-0.5 h-3 w-3 rounded-full bg-white transition-transform",
            checked && "translate-x-3",
          )}
        />
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          onChange={onChange}
          disabled={disabled}
          aria-label={name}
          aria-describedby={count === undefined ? undefined : countId}
          className="sr-only"
        />
      </span>
      {label}
      {/* Hidden from the name of the switch, and read as its description through aria-describedby. */}
      {count !== undefined && (
        <span id={countId} aria-hidden="true" className={cn("ml-auto pl-2 font-mono text-fs-micro text-ink-soft", busyClass(countBusy))}>
          {count}
        </span>
      )}
    </label>
  )
}
