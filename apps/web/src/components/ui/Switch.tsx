// apps/web/src/components/ui/Switch.tsx — Run22 button foundation.
// Presentational binary-preference switch (B-decision-matrix pattern 10:
// switch yes, bounce rejected). Calm thumb slide on the motion tokens
// via .mh-switch* in globals.css; 56×44 hit area around a 48×28 track;
// no opacity dimming when disabled (explicit colours, G12-03).
//
// - role="switch" + aria-checked; `label` is the accessible name and
//   must name the setting. A visible On/Off state word renders beside
//   the track by default (never colour alone); a caller may hide it
//   only where one grouped visible note already states the uniform
//   state for a whole set (Settings notifications: all off, disabled).
// - disabled: real `disabled` attribute, no redundant aria-disabled.
// - disabledReason: visible text under the switch, wired via
//   aria-describedby — never title/tooltip-only. Where one grouped
//   visible note already covers a whole set of switches (Settings
//   notifications), callers may rely on that note instead of repeating
//   the same reason under every switch.
// - A switch must never show On for a backend that is not wired:
//   unwired preferences render disabled + reason, checked as-is.
"use client";

import { useId } from "react";

export interface SwitchProps {
  checked: boolean;
  onChange?: (next: boolean) => void;
  disabled?: boolean;
  /** Accessible name naming the setting, e.g. "Reduce motion". */
  label: string;
  /** Visible reason the switch is unavailable; implies real disabled. */
  disabledReason?: string;
  /** Visible On/Off word beside the track. Default true; hide only
   *  where a grouped note already states the uniform state once. */
  showStateWord?: boolean;
}

export function Switch({
  checked,
  onChange,
  disabled,
  label,
  disabledReason,
  showStateWord = true,
}: SwitchProps) {
  const reasonId = useId();
  const isDisabled = Boolean(disabled || disabledReason);

  const control = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={disabledReason ? reasonId : undefined}
      disabled={isDisabled}
      className="mh-switch"
      onClick={() => onChange?.(!checked)}
    >
      <span className="mh-switch-track" aria-hidden="true">
        <span className="mh-switch-knob" />
      </span>
      {showStateWord ? (
        <span className="mh-switch-state" aria-hidden="true">
          {checked ? "On" : "Off"}
        </span>
      ) : null}
    </button>
  );

  if (!disabledReason) return control;

  return (
    <span style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-start" }}>
      {control}
      <span id={reasonId} className="mh-disabled-reason">
        {disabledReason}
      </span>
    </span>
  );
}
