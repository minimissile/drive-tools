import { parseShare } from "../links";
import {
  tiebaOutboundLinkPattern,
  tiebaOutboundUrl,
} from "../tieba/outbound-link";

/** Parse the body's actual text/href values; a hostname mention alone is not a share. */
export function tiebaBodyDriveLinks(body: string, hrefs: string[] = []) {
  const urls = [...(body.match(tiebaOutboundLinkPattern) ?? []), ...hrefs];
  const result = new Set<string>();
  for (const url of urls) {
    const target = tiebaOutboundUrl(url);
    if (!target) continue;
    try {
      result.add(parseShare(target).url);
    } catch {
      // A foreign or malformed link is never evidence of an eligible resource post.
    }
  }
  return [...result];
}
