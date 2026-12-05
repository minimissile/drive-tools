import { z } from "zod";
import { readDraft, writeDraft } from "../storage/local-draft";
import { windowStorage } from "../storage/window-storage";

export const tiebaDraftSelectionKey = (workspace: string) =>
  `panxu-tieba-publishing-selection-v1:${workspace}`;

export const tiebaResourceHandoffSchema = z.object({
  resourceId: z.string().min(1),
  copyId: z.string().min(1),
  title: z.string().min(1),
  category: z.string(),
  summary: z.string(),
  lookupUrl: z.string().min(1),
  image: z.string().optional(),
  savedDraftId: z.string().min(1).optional(),
});
export type TiebaResourceHandoff = z.infer<typeof tiebaResourceHandoffSchema>;

export const tiebaDraftSelectionSchema = z.object({
  id: z.string(),
  tab: z.enum(["compose", "statistics"]),
  newKey: z.string().default("initial"),
  handoff: tiebaResourceHandoffSchema.nullable().default(null),
});

export const tiebaDraftSelectionDefaults = tiebaDraftSelectionSchema.parse({
  id: "",
  tab: "compose",
});

export function selectSavedTiebaDraft(workspace: string, id: string) {
  return writeDraft(windowStorage, tiebaDraftSelectionKey(workspace), {
    ...tiebaDraftSelectionDefaults,
    id,
  });
}

export function openTiebaResourceDraft(workspace: string, handoff: TiebaResourceHandoff) {
  const key = tiebaDraftSelectionKey(workspace);
  const current = readDraft(windowStorage, key, tiebaDraftSelectionSchema.parse);
  return writeDraft(windowStorage, key, {
    ...(current ?? tiebaDraftSelectionDefaults),
    handoff,
  });
}
