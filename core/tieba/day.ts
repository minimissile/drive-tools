export const tiebaUtcOffsetMs = 8 * 60 * 60 * 1000;

export function tiebaDay(time: number | string) {
  return new Date(
    (typeof time === "number" ? time : Date.parse(time)) + tiebaUtcOffsetMs,
  )
    .toISOString()
    .slice(0, 10);
}
