import { useIpcQuery } from "../api/useIpcQuery";

interface AccountBrowser {
  engine: "electron" | "bitbrowser";
  profileId?: string;
}

/** Sort by the actual BitBrowser sequence, never by an editable profile name. */
export function useBrowserAccountOrder<T>(
  accounts: readonly T[],
  browserFor: (account: T) => AccountBrowser,
  connector: string,
) {
  const rows = accounts.map((account) => ({
    account,
    browser: browserFor(account),
  }));
  const profiles = useIpcQuery("bit.profiles", undefined, {
    enabled:
      !!connector && rows.some((row) => row.browser.engine === "bitbrowser"),
    revision: connector,
    keepPrevious: true,
  });
  const sequences = new Map(
    (profiles.data?.connectorKey === connector ? profiles.data.windows : [])
      .filter(
        (profile) =>
          profile.seq !== null &&
          Number.isSafeInteger(profile.seq) &&
          profile.seq >= 0,
      )
      .map((profile) => [profile.id, profile.seq!]),
  );
  return rows
    .sort((a, b) => {
      const aFingerprint = a.browser.engine === "bitbrowser";
      const bFingerprint = b.browser.engine === "bitbrowser";
      if (aFingerprint !== bFingerprint) return aFingerprint ? -1 : 1;
      if (!aFingerprint) return 0;
      const aSequence = sequences.get(a.browser.profileId ?? "") ?? Infinity;
      const bSequence = sequences.get(b.browser.profileId ?? "") ?? Infinity;
      // Equal or unavailable sequences retain the existing relative order.
      return aSequence === bSequence ? 0 : aSequence - bSequence;
    })
    .map((row) => row.account);
}
