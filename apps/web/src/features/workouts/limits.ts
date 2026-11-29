export const MAX_WORKOUT_EXERCISES = 200;
export const MAX_WORKOUT_SETS = 200;
export const MAX_DURATION_SECONDS = 7 * 24 * 60 * 60;

export function durationPart(
  raw: string,
  part: 'minutes' | 'seconds',
): number | undefined {
  const value = Number(raw || 0);
  return Number.isInteger(value) &&
    value >= 0 &&
    (part !== 'seconds' || value <= 59)
    ? value
    : undefined;
}
