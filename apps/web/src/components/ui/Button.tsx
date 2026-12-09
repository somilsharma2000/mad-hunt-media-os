// apps/web/src/components/ui/Button.tsx — Run22 button foundation.
// Presentational only: no role logic, no data fetching, no demo
// knowledge. Visibility/ownership decisions stay at the call site
// (lib/roles.ts); this component only renders the state it is given.
//
// State contract (B-decision-matrix patterns 1 + 8):
// - pending: aria-busy + aria-disabled, click locked, focus KEPT (a real
//   `disabled` on the focused element drops focus to body — pending is
//   the one transient exception). Label stays truthful: pass
//   pendingLabel with the present-continuous verb ("Opening sign-in…");
//   without it the children stay as-is. No opacity dimming (G12-03).
// - disabled / disabledReason: real `disabled` attribute. disabledReason
//   renders as visible text under the button and is wired via
//   aria-describedby — never title/tooltip-only.
// - success: SERVER-CONFIRMED results only. Pass successLabel (check +
//   word, e.g. "Approved") only after the server has confirmed; never
//   for demo, local-state, or optimistic actions. The caller owns how
//   long it shows before the control settles into the object's new
//   state. Click is locked while shown, focus is kept.
"use client";

import { useId, type ButtonHTMLAttributes, type MouseEvent } from "react";

export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";

export interface ButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-busy" | "aria-disabled"> {
  variant?: ButtonVariant;
  /** Async action in flight: spinner + aria-busy, click locked, focus kept. */
  pending?: boolean;
  /** Truthful in-flight label, e.g. "Approving…". Defaults to children. */
  pendingLabel?: string;
  /** Visible reason the action is unavailable; implies real disabled. */
  disabledReason?: string;
  /**
   * Server-confirmed success word, e.g. "Approved". Renders check + word.
   * NEVER pass this for demo/local/optimistic actions.
   */
  successLabel?: string;
}

export function Button({
  variant = "secondary",
  pending = false,
  pendingLabel,
  disabledReason,
  successLabel,
  disabled,
  type = "button",
  className,
  children,
  onClick,
  "aria-describedby": ariaDescribedBy,
  ...rest
}: ButtonProps) {
  const reasonId = useId();
  const isDisabled = Boolean(disabled || disabledReason);
  const locked = !isDisabled && (pending || Boolean(successLabel));

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (locked) {
      // Pending/success: swallow the click so a double-submit (or a
      // re-submit during the success hold) can never fire the action.
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onClick?.(event);
  };

  const button = (
    <button
      {...rest}
      type={type}
      className={`mh-btn mh-btn-${variant}${className ? ` ${className}` : ""}`}
      disabled={isDisabled}
      aria-busy={pending && !isDisabled ? true : undefined}
      aria-disabled={isDisabled || locked ? true : undefined}
      aria-describedby={
        disabledReason
          ? [ariaDescribedBy, reasonId].filter(Boolean).join(" ")
          : ariaDescribedBy
      }
      data-state={successLabel && !isDisabled ? "success" : undefined}
      onClick={handleClick}
    >
      {pending && !isDisabled ? (
        <span className="mh-btn-spinner" aria-hidden="true" />
      ) : null}
      {successLabel && !isDisabled ? (
        <>
          <span aria-hidden="true">✓</span>
          {successLabel}
        </>
      ) : pending && pendingLabel ? (
        pendingLabel
      ) : (
        children
      )}
    </button>
  );

  if (!disabledReason) return button;

  return (
    <span style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-start" }}>
      {button}
      <span id={reasonId} className="mh-disabled-reason">
        {disabledReason}
      </span>
    </span>
  );
}
