import type { ZhidaoAccount } from "../../shared/zhidao";
import { zhidaoAccountLabel } from "../../shared/zhidao";
import type { BrowserEnvironmentView } from "../../shared/browser-environments";
import type { BitBrowserWindows } from "../../shared/bitbrowser";

export interface AnswerAccountChoice extends ZhidaoAccount {
  browserSeq: number | null;
  choiceLabel: string;
}

export function answerAccountChoices(
  accounts: readonly ZhidaoAccount[],
  environments: readonly BrowserEnvironmentView[],
  profiles: BitBrowserWindows | null,
  connector: string,
): AnswerAccountChoice[] {
  const byAccount = new Map(
    environments.flatMap((environment) =>
      environment.accounts
        .filter((ref) => ref.kind === "zhidao")
        .map((ref) => [ref.id, environment] as const),
    ),
  );
  const byProfile = new Map(
    (connector && profiles?.connectorKey === connector
      ? profiles.windows
      : []
    ).map((profile) => [profile.id, profile] as const),
  );
  return accounts
    .map((account) => {
      const environment = byAccount.get(account.id);
      const fingerprint = environment?.engine === "bitbrowser";
      const candidate =
        fingerprint &&
        (!environment.connectorKey || environment.connectorKey === connector)
          ? byProfile.get(environment.profileId)?.seq
          : null;
      const browserSeq =
        typeof candidate === "number" &&
        Number.isSafeInteger(candidate) &&
        candidate >= 0
          ? candidate
          : null;
      return {
        ...account,
        browserSeq,
        choiceLabel: `${browserSeq !== null ? `#${browserSeq} · ` : fingerprint ? "编号未读取 · " : ""}${zhidaoAccountLabel(account)}`,
      };
    })
    .sort((a, b) => {
      if (a.browserSeq === null) return b.browserSeq === null ? 0 : 1;
      if (b.browserSeq === null) return -1;
      return a.browserSeq - b.browserSeq;
    });
}
