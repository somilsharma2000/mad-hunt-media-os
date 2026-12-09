// Form primitives (Run25-E, audit C-03: zero <form> elements, 13–14px
// inputs -> iOS auto-zoom, no inputMode/autoComplete/Enter-to-submit,
// no aria-describedby field errors).
//
// Contract:
// - Real <form onSubmit>: Enter submits, browser validation semantics.
// - Inputs use .mh-input: 16px font-size at <=768px (no iOS zoom),
//   >=44px touch height, visible border token.
// - Field wires label + hint + error with aria-describedby and
//   aria-invalid; error text is visible, never colour-only.
// - On submit with errors, focus moves to the first invalid field and
//   an error summary is announced. Callers pass `errors` keyed by field
//   name; this component never invents validation rules.
"use client";

import {
  useId,
  useRef,
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";

export function Form({
  errors,
  onSubmit,
  children,
  ...rest
}: {
  /** Field-name -> message. Non-empty blocks submit + focuses first error. */
  errors?: Record<string, string>;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
} & Omit<React.FormHTMLAttributes<HTMLFormElement>, "onSubmit">) {
  const formRef = useRef<HTMLFormElement>(null);
  const errorEntries = Object.entries(errors ?? {});

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (errorEntries.length > 0) {
      const first = formRef.current?.querySelector<HTMLElement>(
        '[aria-invalid="true"]',
      );
      first?.focus();
      return;
    }
    onSubmit(event);
  };

  return (
    <form ref={formRef} noValidate onSubmit={handleSubmit} {...rest}>
      {errorEntries.length > 0 ? (
        <div role="alert" className="mh-form-errors">
          <p>
            {errorEntries.length === 1
              ? "1 field needs attention:"
              : `${errorEntries.length} fields need attention:`}
          </p>
          <ul>
            {errorEntries.map(([name, message]) => (
              <li key={name}>{message}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {children}
    </form>
  );
}

interface FieldShellProps {
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  children: (ids: {
    id: string;
    describedBy: string | undefined;
    invalid: boolean;
  }) => ReactNode;
}

export function Field({ label, hint, error, required, children }: FieldShellProps) {
  const base = useId();
  const id = `${base}-input`;
  const hintId = hint ? `${base}-hint` : undefined;
  const errorId = error ? `${base}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="mh-field">
      <label htmlFor={id} className="mh-field-label">
        {label}
        {required ? <span aria-hidden="true"> *</span> : null}
      </label>
      {hint ? (
        <p id={hintId} className="mh-field-hint">
          {hint}
        </p>
      ) : null}
      {children({ id, describedBy, invalid: Boolean(error) })}
      {error ? (
        <p id={errorId} className="mh-field-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}

type TextInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "id"> & {
  label: string;
  hint?: string;
  error?: string;
};

export function TextInput({ label, hint, error, required, ...rest }: TextInputProps) {
  return (
    <Field label={label} hint={hint} error={error} required={required}>
      {({ id, describedBy, invalid }) => (
        <input
          {...rest}
          id={id}
          required={required}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          className="mh-input"
        />
      )}
    </Field>
  );
}

type TextAreaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "id"> & {
  label: string;
  hint?: string;
  error?: string;
};

export function TextArea({ label, hint, error, required, ...rest }: TextAreaProps) {
  return (
    <Field label={label} hint={hint} error={error} required={required}>
      {({ id, describedBy, invalid }) => (
        <textarea
          {...rest}
          id={id}
          required={required}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          className="mh-input mh-textarea"
        />
      )}
    </Field>
  );
}

type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "id"> & {
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
};

export function Select({ label, hint, error, required, children, ...rest }: SelectProps) {
  return (
    <Field label={label} hint={hint} error={error} required={required}>
      {({ id, describedBy, invalid }) => (
        <select
          {...rest}
          id={id}
          required={required}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          className="mh-input"
        >
          {children}
        </select>
      )}
    </Field>
  );
}

type SearchInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
  /** Accessible name. Search fields sit in a role="search" landmark in a
   *  toolbar where a visible label does not fit; data-entry fields must
   *  use TextInput/Select/TextArea with a visible label instead. */
  label: string;
};

/** Toolbar search field (R27-F adoption primitive): .mh-input gives the
 *  44px target + 16px mobile font (no iOS zoom) that hand-rolled search
 *  inputs with inline 13px styles lacked. Pair with <Form role="search">. */
export function SearchInput({ label, ...rest }: SearchInputProps) {
  return (
    <input
      {...rest}
      type="search"
      aria-label={label}
      autoComplete="off"
      className="mh-input"
    />
  );
}
