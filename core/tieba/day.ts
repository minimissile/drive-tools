export function tiebaDay(time: number | string) {
  return new Date(
    (typeof time === "number" ? time : Date.parse(time)) + 8 * 60 * 60 * 1000,
  )
    .toISOString()
    .slice(0, 10);
}
