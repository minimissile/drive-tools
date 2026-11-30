import { normalizedResourceTitle } from "../shared/resource-names";
import { AppError } from "./errors";
import { parseShare } from "./links";

export function resourceShareSearchUrl(query: string): string | undefined {
  if (!/https?:\/\//i.test(query)) return undefined;
  try {
    return parseShare(query).url;
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== "INVALID_LINK") throw error;
    return undefined;
  }
}

export function resourceTextMatch(query: string) {
  if (Array.from(query).length >= 3) {
    return {
      sql: "r.rowid IN (SELECT rowid FROM resource_search WHERE resource_search MATCH ?)",
      values: [`"${query.replace(/"/g, '""')}"`],
    };
  }
  const term = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
  return {
    sql: "(r.title LIKE ? ESCAPE '\\' OR r.summary LIKE ? ESCAPE '\\' OR r.tags LIKE ? ESCAPE '\\')",
    values: [term, term, term],
  };
}

/** Match a substring with one insertion, deletion, replacement or adjacent swap. */
function oneEditSubstring(title: string[], query: string[]) {
  const tailMatches = (titleAt: number, queryAt: number) => {
    for (; queryAt < query.length; titleAt++, queryAt++) {
      if (title[titleAt] !== query[queryAt]) return false;
    }
    return true;
  };
  for (let start = 0; start + query.length - 1 <= title.length; start++) {
    let matched = 0;
    while (matched < query.length && title[start + matched] === query[matched])
      matched++;
    if (matched === query.length) return true;
    const mismatch = start + matched;
    if (
      tailMatches(mismatch, matched + 1) ||
      (mismatch < title.length && tailMatches(mismatch + 1, matched + 1)) ||
      tailMatches(mismatch + 1, matched) ||
      (matched + 1 < query.length &&
        title[mismatch] === query[matched + 1] &&
        title[mismatch + 1] === query[matched] &&
        tailMatches(mismatch + 2, matched + 2))
    )
      return true;
  }
  return false;
}

export function rankResourceTitles<T extends { title: string }>(
  query: string,
  rows: T[],
) {
  const normalized = normalizedResourceTitle(query);
  if (!normalized) return [];
  const queryChars = Array.from(normalized);
  const direct: T[] = [];
  const similar: T[] = [];
  for (const row of rows) {
    const title = normalizedResourceTitle(row.title);
    if (title.includes(normalized)) direct.push(row);
    else if (
      queryChars.length >= 4 &&
      oneEditSubstring(Array.from(title), queryChars)
    )
      similar.push(row);
  }
  return [...direct, ...similar];
}
