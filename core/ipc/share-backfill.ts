import { z } from "zod";
import { shareBackfillIntervalInput } from "../../shared/share-backfill";
import type { HandlerMap, HandlerServices } from "./types";

const account = z.object({ accountId: z.string().min(1).max(150) });
const scope = account.extend({
  category: z.string().trim().min(1).max(200).optional(),
});
const task = z.object({ runId: z.string().min(1).max(150) });

export function createShareBackfillHandlers({
  shareBackfill,
}: Pick<HandlerServices, "shareBackfill">) {
  return {
    "shareBackfill.interval": (input) =>
      shareBackfill.interval(account.parse(input).accountId),
    "shareBackfill.saveInterval": (input) => {
      const { accountId, interval } = account
        .extend({ interval: shareBackfillIntervalInput })
        .parse(input);
      return shareBackfill.saveInterval(accountId, interval);
    },
    "shareBackfill.preview": (input) =>
      shareBackfill.preview(scope.parse(input)),
    "shareBackfill.run": (input) =>
      shareBackfill.current(account.parse(input).accountId),
    "shareBackfill.start": (input) => {
      const { accountId, category } = scope
        .extend({ confirmed: z.literal(true) })
        .parse(input);
      return shareBackfill.start({ accountId, category });
    },
    "shareBackfill.pause": (input) =>
      shareBackfill.pause(task.parse(input).runId),
    "shareBackfill.resume": (input) =>
      shareBackfill.resume(task.parse(input).runId),
    "shareBackfill.recheck": (input) =>
      shareBackfill.recheck(task.parse(input).runId),
    "shareBackfill.skip": (input) => {
      const { runId, itemId } = task
        .extend({ itemId: z.string().min(1).max(150) })
        .parse(input);
      return shareBackfill.skip(runId, itemId);
    },
    "shareBackfill.confirmAbsent": (input) =>
      shareBackfill.confirmAbsent(
        task.extend({ confirmed: z.literal(true) }).parse(input).runId,
      ),
  } satisfies HandlerMap;
}
