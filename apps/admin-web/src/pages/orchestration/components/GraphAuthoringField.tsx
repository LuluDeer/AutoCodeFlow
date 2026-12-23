/** 作者流表单的单字段控件：统一 label / hint / error / aria 接线。 */
interface GraphAuthoringFieldProps {
  id: string;
  label: string;
  hint: string;
  error?: string;
  testId: string;
  errorTestId: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  variant?: 'text' | 'number' | 'textarea' | 'select';
  options?: readonly { value: string; label: string }[];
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

export default function GraphAuthoringField({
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
  options = [],
  required = false,
  ariaRequired = required,
  placeholder,
  autoFocus = false,
  min,
  max,
  step,
  inputMode,
  rows = 4,
}: GraphAuthoringFieldProps) {
  const hintId = `${id}-hint`;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  const a11y = {
    id,
    'data-testid': testId,
    'aria-invalid': error ? ('true' as const) : undefined,
    'aria-describedby': describedBy,
    'aria-required': ariaRequired ? ('true' as const) : undefined,
    disabled,
  };

  return (
    <div className="acf-orch-authoring-form__field">
      <label htmlFor={id}>{label}</label>
      {variant === 'select' ? (
        <select
          {...a11y}
          className="acf-input acf-orch-authoring-form__select"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          data-autofocus={autoFocus ? '' : undefined}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : variant === 'textarea' ? (
        <textarea
          {...a11y}
          className="acf-orch-textarea"
          rows={rows}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          data-autofocus={autoFocus ? '' : undefined}
        />
      ) : (
        <input
          {...a11y}
          className="acf-input"
          type={variant === 'number' ? 'number' : undefined}
          inputMode={inputMode}
          min={min}
          max={max}
          step={step}
          value={value}
          placeholder={placeholder}
          autoComplete={variant === 'number' ? undefined : 'off'}
          data-autofocus={autoFocus ? '' : undefined}
          required={required || undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      <span id={hintId} className="acf-orch-field__hint">
        {hint}
      </span>
      {error ? (
        <span
          id={errorId}
          className="acf-orch-authoring-form__field-error"
          data-testid={errorTestId}
        >
          {error}
        </span>
      ) : null}
    </div>
  );
}
