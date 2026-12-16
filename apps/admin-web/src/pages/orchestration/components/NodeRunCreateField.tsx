/** 建行表单的单字段控件：统一 label / hint / error / aria 接线。 */
interface NodeRunCreateFieldProps {
  id: string;
  label: string;
  hint: string;
  error?: string;
  testId: string;
  errorTestId: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  variant?: 'text' | 'number' | 'textarea';
  required?: boolean;
  ariaRequired?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  min?: number;
  max?: number;
  step?: number;
  inputMode?: 'numeric';
  rows?: number;
}

export default function NodeRunCreateField({
  id,
  label,
  hint,
  error,
  testId,
  errorTestId,
  value,
  onChange,
  disabled,
  variant = 'text',
  required = false,
  ariaRequired = required,
  placeholder,
  autoFocus = false,
  min,
  max,
  step,
  inputMode,
  rows = 4,
}: NodeRunCreateFieldProps) {
  const hintId = `${id}-hint`;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="acf-orch-node-run-form__field">
      <label htmlFor={id}>{label}</label>
      {variant === 'textarea' ? (
        <textarea
          id={id}
          className="acf-orch-textarea"
          data-testid={testId}
          rows={rows}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy}
          disabled={disabled}
        />
      ) : (
        <input
          id={id}
          className="acf-input"
          data-testid={testId}
          type={variant === 'number' ? 'number' : undefined}
          inputMode={inputMode}
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          autoComplete={variant === 'number' ? undefined : 'off'}
          data-autofocus={autoFocus ? '' : undefined}
          required={required || undefined}
          aria-required={ariaRequired ? 'true' : undefined}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy}
          disabled={disabled}
        />
      )}
      <span id={hintId} className="acf-orch-field__hint">
        {hint}
      </span>
      {error ? (
        <span
          id={errorId}
          className="acf-orch-node-run-form__field-error"
          data-testid={errorTestId}
        >
          {error}
        </span>
      ) : null}
    </div>
  );
}
