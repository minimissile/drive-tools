import { parseShare } from "../links";
import type { ShareInput } from "../../shared/types";
import {
  tiebaOutboundLinkPattern,
  tiebaOutboundUrl,
} from "../tieba/outbound-link";

/** Parse the body's actual text/href values; a hostname mention alone is not a share. */
export function tiebaBodyDriveShares(body: string, hrefs: string[] = []) {
  const urls = [...(body.match(tiebaOutboundLinkPattern) ?? []), ...hrefs];
  const result = new Map<string, ShareInput>();
  for (const url of urls) {
    const target = tiebaOutboundUrl(url);
    if (!target) continue;
    try {
      const share = parseShare(target);
      result.set(share.url, share);
    } catch {
      // A foreign or malformed link is never evidence of an eligible resource post.
    }
  }
  return [...result.values()];
}

export function tiebaBodyDriveLinks(body: string, hrefs: string[] = []) {
  return tiebaBodyDriveShares(body, hrefs).map(({ url }) => url);
}
