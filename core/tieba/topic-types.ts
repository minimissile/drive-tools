import type { WebsiteAccount } from "../../shared/website-accounts";
import type { TiebaTopicReceipt } from "../../shared/tieba-topics";
import type { TiebaReplyReceipt } from "../../shared/tieba-participation";
export interface TiebaRepostComment {
  topic: TiebaTopicPayload;
  threadId: string;
  body: string;
}
export interface TiebaTopicPayload {
  forumId: string;
  forumName: string;
  title: string;
  body: string;
  aiGenerated?: boolean;
  images: {
    name: string;
    sha256: string;
    mime: "image/png" | "image/jpeg";
    bytes: Uint8Array;
  }[];
}
export type TiebaTopicEvidence = Omit<TiebaTopicPayload, "images"> & {
  images: { sha256: string }[];
};
export interface TiebaTopicPublisher {
  prepareRepostComment?(
    account: WebsiteAccount,
    expectedUid: string,
    comment: TiebaRepostComment,
  ): Promise<void>;
  reconcileRepostComment?(
    account: WebsiteAccount,
    expectedUid: string,
    comment: TiebaRepostComment,
  ): Promise<TiebaReplyReceipt | null>;
  prepareRepost?(
    account: WebsiteAccount,
    expectedUid: string,
    payload: TiebaTopicPayload,
    beforeHandoff: (images?: TiebaTopicReceipt["images"]) => Promise<void>,
  ): Promise<void>;
  openRepost?(
    account: WebsiteAccount,
    expectedUid: string,
    payload: TiebaTopicPayload,
  ): Promise<void>;
  reconcileRepost?(
    account: WebsiteAccount,
    expectedUid: string,
    payload: Omit<TiebaTopicEvidence, "images"> & {
      images: TiebaTopicReceipt["images"];
    },
    submittedAt: string,
    previousReceipt?: TiebaTopicReceipt | null,
    threadId?: string,
  ): Promise<TiebaTopicReceipt>;
  publish(
    account: WebsiteAccount,
    expectedUid: string,
    payload: TiebaTopicPayload,
    beforeSubmit: () => Promise<void>,
    beforePublish: () => Promise<void>,
  ): Promise<TiebaTopicReceipt>;
  reconcile(
    account: WebsiteAccount,
    expectedUid: string,
    payload: TiebaTopicPayload,
    submittedAt: string,
    previousReceipt?: TiebaTopicReceipt | null,
  ): Promise<TiebaTopicReceipt>;
}
