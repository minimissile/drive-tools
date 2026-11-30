import { z } from "zod";
import type { HandlerMap, HandlerServices } from "./types";
import { telegramChannelKey } from "../telegram/channel";

const channel = z.string().regex(telegramChannelKey);
export function createTelegramHandlers({
  telegram,
}: Pick<HandlerServices, "telegram">) {
  return {
    "telegram.channels": () => telegram.channels(),
    "telegram.activity": (raw) => {
      const input = z
        .object({ channel, includeLogs: z.boolean().optional() })
        .parse(raw);
      return telegram.activity(input.channel, input.includeLogs);
    },
    "telegram.transferOne": (raw) =>
      telegram.transferOne(
        z
          .object({
            channel,
            itemId: z.string().min(1).max(140),
            accountId: z.string().min(1).max(140),
            directory: z.string().trim().max(500),
          })
          .parse(raw),
      ),
    "telegram.items": (raw) => {
      const input = z
        .object({ channel, page: z.number().int().min(1).max(100_000) })
        .parse(raw);
      return telegram.items(input.channel, input.page);
    },
    "telegram.add": (raw) =>
      telegram.add(
        z.object({ url: z.string().trim().min(1).max(180) }).parse(raw).url,
      ),
    "telegram.openWeb": (raw) =>
      telegram.openWeb(z.object({ channel }).parse(raw).channel),
    "telegram.configure": (raw) =>
      telegram.configure(
        z
          .object({
            channel,
            accountId: z.string().min(1).max(140).nullable(),
            directory: z.string().trim().max(500),
            enabled: z.boolean(),
            createShares: z.boolean().optional(),
            backfillHistory: z.boolean().optional(),
          })
          .parse(raw),
      ),
    "telegram.collect": (raw) => {
      const input = z
        .object({ channel, history: z.boolean().optional() })
        .parse(raw);
      return telegram.collect(input.channel, input.history);
    },
  } satisfies HandlerMap;
}
