import type { ZhidaoAccount } from "../../shared/zhidao";
import { useIpcQuery } from "../api/useIpcQuery";
import { answerAccountChoices } from "./answer-account-choices";

export function useAnswerAccountChoices(
  accounts: ZhidaoAccount[] | null,
  connector: string,
  enabled: boolean,
) {
  const environments = useIpcQuery("environments.list", undefined, {
    enabled,
    keepPrevious: true,
  });
  const hasFingerprint =
    environments.data?.some(
      (env) =>
        env.engine === "bitbrowser" &&
        env.accounts.some(
          (ref) =>
            ref.kind === "zhidao" &&
            accounts?.some((account) => account.id === ref.id),
        ),
    ) ?? false;
  const profiles = useIpcQuery("bit.profiles", undefined, {
    enabled: enabled && hasFingerprint && !!connector,
    revision: connector,
    keepPrevious: true,
  });
  return {
    accounts: accounts
      ? answerAccountChoices(
          accounts,
          environments.data ?? [],
          profiles.data,
          connector,
        )
      : null,
    loading: environments.loading || profiles.loading,
    error:
      environments.error ||
      (hasFingerprint
        ? profiles.error ||
          (!connector ? "请先配置比特浏览器本地服务地址，再读取窗口编号。" : "")
        : ""),
    reload: () => {
      environments.reload();
      profiles.reload();
    },
  };
}
