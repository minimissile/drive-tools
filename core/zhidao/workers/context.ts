import type { Repository } from "../../repository";
import type { SecretStore } from "../../secrets";
import type { AiService } from "../../ai";
import type { Resource, ResourceCopy } from "../../../shared/types";
import type { OperationRun } from "../../../shared/zhidao";
import type { OperationsStore } from "../store";
import type { ZhidaoAnswerLanguage } from "../../../shared/zhidao-answer-language";
import type { ZhidaoClient, SourceFetch } from "../client";
import type { Pansou } from "../pansou";
import type { Pansoo } from "../../resource-collection/pansoo";
import type { Haisou } from "../../resource-collection/haisou";
import type { Melost } from "../../resource-collection/melost";
import type { HaisouApi } from "../../resource-collection/haisou-api";
export interface WorkerContext {
  repo: Repository;
  secrets: SecretStore;
  ai: AiService;
  store: OperationsStore;
  client: ZhidaoClient;
  pansou: Pansou;
  pansoo: Pansoo;
  haisou: Haisou;
  melost: Melost;
  haisouApi: HaisouApi;
  fetcher: SourceFetch;
  pace: number;
  readonly closed: boolean;
  claimAnswerQuestion?(owner: string, qid: string, question: string): boolean;
  releaseAnswerQuestion?(owner: string): void;
  progress(run: OperationRun, message: string, done?: number): void;
  settings(): { pansouUrl: string };
  identity(
    accountId: string,
  ): Promise<{ uid: string; nickname: string; stoken: string }>;
  ownTarget(copyId: string): { copy: ResourceCopy; resource: Resource };
  verifyCopy?: (copyId: string) => Promise<void>;
  generateAnswer(
    question: string,
    style: string,
    evidence?: unknown,
    language?: ZhidaoAnswerLanguage,
  ): Promise<{ answer: string }>;
  validatePublication(ids: string[]): void;
  assertNoDuplicatePublication(ids: string[], accountId: string): void;
  assertPublicationIdentity?(): void;
}
export const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
