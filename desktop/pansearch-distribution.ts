import type { DistributionSubmissionItem } from "../shared/distribution";
import { channelPan, withoutCode } from "./distribution-channel-page";
import { channelReceipt } from "./distribution-channel-receipts";

/** Documented user-submission API, one share per request. */
export async function submitPansearch(
  item: DistributionSubmissionItem,
  beforeSubmit: () => Promise<void>,
  signal: AbortSignal,
  request: typeof fetch = fetch,
) {
  const title = Array.from(item.title.trim()).slice(0, 100).join("");
  const payload = {
    title: title.length < 2 ? `${title}资源` : title,
    share_url: withoutCode(item.link),
    pan: channelPan(item.provider),
    access_code: item.code || undefined,
  };
  signal.throwIfAborted();
  await beforeSubmit();
  const response = await request("https://www.pansousuo.com/api/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    redirect: "error",
    signal: AbortSignal.timeout(35_000),
  });
  return channelReceipt("pansearch", response.status, await response.text());
}
