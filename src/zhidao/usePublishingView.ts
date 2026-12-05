import { z } from "zod";
import { useAppData } from "../state";
import { useLocalDraft } from "../hooks/useLocalDraft";

export const publishingViewKey = (workspace: string) =>
  `panxu-zhidao-publish-view:${workspace}`;

export function usePublishingView() {
  const { data } = useAppData();
  return useLocalDraft(
    publishingViewKey(data!.dataPath),
    { tab: "generate" as "generate" | "upload" | "history" },
    (raw) =>
      z.object({ tab: z.enum(["generate", "upload", "history"]) }).parse(raw),
  );
}
