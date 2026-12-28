/** A length of time in minutes, or in seconds when it is under half a minute. */
export function formatDuration(ms: number, locale: string): string {
  const minutes = Math.round(ms / 60_000);
  const [value, unit] =
    minutes > 0 ? [minutes, "minute"] : [Math.round(ms / 1000), "second"];
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    unitDisplay: "short",
  }).format(value);
}

/** A length of time as 1:05, or 1:02:05 from one hour on. */
export function formatElapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}`
    : `${minutes}:${pad(seconds % 60)}`;
}
