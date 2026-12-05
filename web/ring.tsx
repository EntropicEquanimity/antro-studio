/* Small score ring used by the Ideas pages. Matches the Ring in #39/#40; unify into one shared file once both have merged. */
export function Ring({ value, label, tone = "ok", size = 44 }: { value: number; label?: string; tone?: "ok" | "warn" | "bad"; size?: number }) {
  const r = (size - 6) / 2, c = 2 * Math.PI * r, v = Math.max(0, Math.min(1, value));
  return (
    <svg className={`ring ${tone}`} width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label}>
      <circle cx={size / 2} cy={size / 2} r={r} className="ring-bg" />
      <circle cx={size / 2} cy={size / 2} r={r} className="ring-fg" strokeDasharray={`${c * v} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      {label && <text x="50%" y="50%" dy=".35em" textAnchor="middle">{label}</text>}
    </svg>
  );
}
