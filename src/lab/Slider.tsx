// A labelled range input with its current value and a line of help.

export default function Slider({
  label, value, display, min, max, step = 1, onChange, help,
}: {
  label: string;
  value: number;
  /** How to show the value; defaults to the number. */
  display?: string;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  help?: string;
}) {
  return (
    <label className="slider">
      <span className="slider-head">
        <span>{label}</span>
        <span className="mono accent">{display ?? value}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      {help && <small>{help}</small>}
    </label>
  );
}
