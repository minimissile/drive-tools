import type {
  OperationKind,
  OperationRun,
  OperationDetail,
  OperationItem,
  OperationsSummary,
  ZhidaoAccount,
  RunStartInput,
  ZhidaoSettings,
  DriveShareResult,
  AnswerLogPage,
} from "./zhidao";
import type { RemoteFile } from "./types";
import type { CollectionDriveFilter } from "./resource-collection";
import type { CollectionWebSource } from "./resource-collection";
type Contract<A, V> = { args: A; value: V };
export interface ZhidaoContract {
  "zhidao.summary": Contract<undefined, OperationsSummary>;
  "zhidao.activeRuns": Contract<undefined, Omit<OperationRun, "config">[]>;
  "zhidao.accounts": Contract<undefined, ZhidaoAccount[]>;
  "zhidao.account.add": Contract<
    { alias: string; cookie?: string; environmentId?: string },
    ZhidaoAccount
  >;
  "zhidao.account.update": Contract<
    { id: string; alias: string },
    ZhidaoAccount
  >;
  "zhidao.account.login": Contract<{ id: string }, boolean>;
  "zhidao.account.openRights": Contract<
    { id: string; page: "answer" | "quota" },
    boolean
  >;
  "zhidao.account.check": Contract<{ id: string }, ZhidaoAccount>;
  "zhidao.account.remove": Contract<{ id: string; confirmed: true }, boolean>;
  "zhidao.settings": Contract<undefined, ZhidaoSettings>;
  "zhidao.settings.save": Contract<
    Pick<ZhidaoSettings, "pansouUrl">,
    ZhidaoSettings
  >;
  "zhidao.collection.saveHaisouApiKey": Contract<
    { value: string },
    ZhidaoSettings
  >;
  "zhidao.collection.openSource": Contract<
    { source: CollectionWebSource },
    boolean
  >;
  "zhidao.runs": Contract<
    { kind?: OperationKind; page?: number },
    { items: OperationRun[]; total: number }
  >;
  "zhidao.run": Contract<
    { id: string; page?: number; driveType?: CollectionDriveFilter },
    OperationDetail
  >;
  "zhidao.answer.logs": Contract<{ id: string; page?: number }, AnswerLogPage>;
  "zhidao.answer.startMany": Contract<
    import("./zhidao").AutoAnswersStart,
    OperationRun[]
  >;
  "zhidao.answer.sessions": Contract<undefined, OperationRun[]>;
  "zhidao.start": Contract<RunStartInput, OperationRun>;
  "zhidao.pause": Contract<{ id: string }, OperationRun>;
  "zhidao.resume": Contract<
    { id: string; authorized: true; haisouApiConfirmed?: boolean },
    OperationRun
  >;
  "zhidao.publish.open": Contract<{ id: string }, boolean>;
  "zhidao.publish.sync": Contract<{ id: string }, OperationRun>;
  "zhidao.publish.preview": Contract<
    { itemIds: string[]; accountId: string },
    { count: number; errors: string[]; revision: string }
  >;
  "zhidao.item.save": Contract<
    {
      id: string;
      name: string;
      question: string;
      answer: string;
      reviewed: boolean;
    },
    OperationItem
  >;
  "zhidao.item.review": Contract<
    {
      id: string;
      name: string;
      question: string;
      answer: string;
      confirmed: true;
    },
    OperationItem
  >;
  "zhidao.answer.open": Contract<{ id: string }, boolean>;
  "zhidao.item.remove": Contract<{ ids: string[] }, boolean>;
  "zhidao.template.read": Contract<
    { name: string; base64: string },
    { name: string; rows: string[][] }
  >;
  "zhidao.template.sources": Contract<
    { copyIds: string[] },
    import("./zhidao-generation").GenerationResource[]
  >;
  "zhidao.export": Contract<
    { id: string; format: "txt" | "csv" | "xlsx" },
    string | null
  >;
  "zhidao.import": Contract<
    { kind: "keywords" | "resources" },
    { name: string; rows: string[][] } | null
  >;
  "zhidao.import.resources": Contract<
    { rows: string[][]; authorized: true },
    OperationRun
  >;
  "zhidao.resolve": Contract<
    {
      id: string;
      outcome: "submitted" | "retry";
      remoteId?: string;
      confirmed: true;
    },
    OperationItem
  >;
  "zhidao.mine.pool": Contract<
    { id: string; itemIds: string[]; name: string },
    string
  >;
  "zhidao.mine.words": Contract<{ id: string; itemIds: string[] }, string[]>;
  "zhidao.collect.transfer": Contract<
    {
      itemIds: string[];
      accountId: string;
      directory: string;
      rightsConfirmed: true;
    },
    { copyIds: string[]; batchId: string }
  >;
  "zhidao.targets": Contract<
    { query?: string; page?: number },
    {
      items: { copyId: string; title: string; url: string; provider: string }[];
      total: number;
    }
  >;
  "zhidao.templates": Contract<
    { page?: number },
    { items: OperationItem[]; total: number }
  >;
  "zhidao.open": Contract<{ url: string }, boolean>;
  "drive.files": Contract<{ accountId: string; path: string }, RemoteFile[]>;
  "drive.manage": Contract<
    {
      accountId: string;
      action: "mkdir" | "rename" | "delete";
      path: string;
      name?: string;
      fileId?: string;
      confirmed: true;
    },
    boolean
  >;
  "drive.files.share": Contract<
    {
      accountId: string;
      path: string;
      fileIds: string[];
      rightsConfirmed: true;
    },
    DriveShareResult
  >;
  "drive.share.reset": Contract<
    { accountId: string; fileIds: string[]; confirmed: true },
    boolean
  >;
}
