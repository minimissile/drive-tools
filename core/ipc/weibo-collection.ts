import { z } from "zod";
import {
  weiboCollectionFilter,
  weiboCollectionInput,
  weiboAutomaticInput,
} from "../../shared/weibo-collection";
import type { HandlerMap, HandlerServices } from "./types";
const identifier = z.object({ id: z.string().min(1).max(100) });
export function createWeiboCollectionHandlers({
  weiboCollection: collection,
  weiboDiscovery: automatic,
}: Pick<HandlerServices, "weiboCollection" | "weiboDiscovery">) {
  return {
    "weibo.collection.automatic": () => automatic.snapshot(),
    "weibo.collection.automaticStart": (raw) =>
      automatic.start(weiboAutomaticInput.parse(raw)),
    "weibo.collection.automaticStop": () => automatic.stop(),
    "weibo.collection.automaticRun": () => automatic.runNow(),
    "weibo.collection.overview": () => collection.overview(),
    "weibo.collection.list": (raw) =>
      collection.list(weiboCollectionFilter.parse(raw)),
    "weibo.collection.get": (raw) => collection.get(identifier.parse(raw).id),
    "weibo.collection.start": (raw) =>
      collection.start(weiboCollectionInput.parse(raw)),
    "weibo.collection.stop": (raw) => collection.stop(identifier.parse(raw).id),
    "weibo.collection.resume": (raw) =>
      collection.resume(identifier.parse(raw).id),
    "weibo.collection.export": (raw) =>
      collection.export(weiboCollectionFilter.parse(raw)),
  } satisfies HandlerMap;
}
