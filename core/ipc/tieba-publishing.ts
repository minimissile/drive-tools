import {
  tiebaPublishingQuerySchema,
  tiebaPublishingWordsSchema,
  tiebaPublishingSaveSchema,
  tiebaPublishingSubmitSchema,
  tiebaPublishingReconcileSchema,
  tiebaKeyboardSkinDraftSchema,
  tiebaRepostSourceSchema,
  tiebaRepostLookupSchema,
  tiebaRepostTransferSchema,
  tiebaRepostImagesSchema,
  tiebaRepostSaveSchema,
} from "../../shared/tieba-publishing";
import type { TiebaPublishing } from "../tieba-publishing/service";
import { readTiebaRepostSource } from "../tieba-publishing/repost-source";
import type { HandlerMap } from "./types";
export function createTiebaPublishingHandlers({
  tiebaPublishing,
}: {
  tiebaPublishing: TiebaPublishing;
}) {
  return {
    "tieba.publishing.repostSource": (raw) =>
      readTiebaRepostSource(tiebaRepostSourceSchema.parse(raw).threadId),
    "tieba.publishing.repostResources": (raw) =>
      tiebaPublishing.repostResources(tiebaRepostLookupSchema.parse(raw).urls),
    "tieba.publishing.repostTransfer": (raw) =>
      tiebaPublishing.transferRepost(tiebaRepostTransferSchema.parse(raw)),
    "tieba.publishing.repostImages": (raw) =>
      tiebaPublishing.saveRepostImages(tiebaRepostImagesSchema.parse(raw)),
    "tieba.publishing.saveRepost": (raw) =>
      tiebaPublishing.saveRepost(tiebaRepostSaveSchema.parse(raw)),
    "tieba.publishing.openRepost": (raw) =>
      tiebaPublishing.openRepost(tiebaPublishingReconcileSchema.parse(raw)),
    "tieba.publishing.snapshot": () => tiebaPublishing.snapshot(),
    "tieba.publishing.words": (raw) =>
      tiebaPublishing.words(tiebaPublishingWordsSchema.parse(raw)),
    "tieba.publishing.resources": (raw) =>
      tiebaPublishing.resources(tiebaPublishingQuerySchema.parse(raw)),
    "tieba.publishing.save": (raw) =>
      tiebaPublishing.save(tiebaPublishingSaveSchema.parse(raw)),
    "tieba.publishing.saveKeyboardSkins": (raw) =>
      tiebaPublishing.saveKeyboardSkins(
        tiebaKeyboardSkinDraftSchema.parse(raw),
      ),
    "tieba.publishing.submit": (raw) =>
      tiebaPublishing.submit(tiebaPublishingSubmitSchema.parse(raw)),
    "tieba.publishing.reconcile": (raw) =>
      tiebaPublishing.reconcile(tiebaPublishingReconcileSchema.parse(raw)),
  } satisfies HandlerMap;
}
