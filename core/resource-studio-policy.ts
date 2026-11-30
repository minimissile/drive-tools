import { AppError } from "./errors";
import catalog from "./resource-studio-catalog.json";
import { resourceStudioAliases } from "./resource-studio-aliases";
import type { RemoteFile } from "../shared/types";

const labels = {
  "Apple TV+": "Apple TV+",
  Disney: "迪士尼",
  Marvel: "漫威",
  Pixar: "皮克斯",
};
type Studio = keyof typeof labels;
type Work = { title: string; studio: Studio; year?: number };

const priority: Studio[] = ["Pixar", "Marvel", "Apple TV+", "Disney"];
const mediaExtension = /\.(?:mkv|mp4|m4v|avi|mov|ts|rmvb|wmv|webm|srt|ass|sup)$/i;
const packagingExtension = /\.(?:zip|rar|7z)$/i;
const releaseDetails = [
  /(?:19|20)\d{2}(?!\d)/,
  /(?:s\d{1,2}(?:\s?e\d{1,3})?|e\d{1,3})(?![\p{L}\d])/u,
  /第[一二三四五六七八九十百\d]+[季集部话話]|全\s*[\d一二三四五六七八九十]+[集季部]/,
  /更新至|全[集季]|(?:全系列|系列)?合集|完结|完結|电影版|電影版|完整版/,
  /(?:2160|1080|720)p|4k|blu[. -]?ray|web[. -]?(?:dl|rip)|hdtv|hdr|dual[. -]?audio|\b(?:atvp|dsnp|uhd)\b/,
  /国语|國語|国配|双语|雙語|中字|字幕|高清|(?:百度|夸克|移动|迅雷|阿里|UC)网盘|网盘资源/,
];
const releaseBoundary = /(?:^|[\s.()[\]【】_·–—-]|(?<=\p{Script=Han}))/u;
const releaseSuffix = new RegExp(
  releaseBoundary.source + "(?:" + releaseDetails.map(({ source }) => source).join("|") + ")",
  "iu",
);
const releasePrefix = /^(?:[【[(](?:电影|電影|动画|動畫|剧集|劇集|美剧|美劇|国配|国语|國語|4k|1080p|2160p|已完结|已完結)[】)\]]\s*)+/iu;
const genericChinese = new Set([
  "小飞侠", "小飛俠", "睡美人", "灰姑娘", "花木兰", "花木蘭", "白雪公主", "泰山",
  "万圣节", "暗物质", "暗物質", "战利品", "戰利品", "浮出水面", "免责声明", "免責聲明",
  "群星", "拿破仑", "拿破崙", "大力士", "罗宾汉", "羅賓漢", "化学课", "化學課",
  "家庭计划", "家庭計畫", "俄罗斯方块", "天生一对", "片厂", "岩浆",
]);
const distinctiveShortTitles = new Set(["流人", "慢马", "慢馬", "死侍", "蚁人", "蟻人", "瓦力"]);
const genericEnglish = new Set([
  "Frozen", "Foundation", "Invasion", "Miracle", "Onward", "Pinocchio", "Safety", "Surface",
  "Tetris", "Tangled", "The Studio", "Unconditional", "Wild Things", "Wish",
].map(titleKey));
const publisherNames: Record<Studio, string> = {
  "Apple TV+": "apple\\s*tv(?:\\s*\\+)?|apple\\s+originals?(?:\\s+films?)?",
  Disney: "disney(?:\\s*\\+|\\s+(?:originals?|animation|pictures))?|迪[士斯]尼",
  Marvel: "marvel(?:\\s+(?:studios|television|animation))?|漫威",
  Pixar: "pixar(?:\\s+animation\\s+studios)?|皮克[斯士]",
};
const publisher = priority.map((studio) => {
  const name = publisherNames[studio];
  return {
    studio,
    attribution: new RegExp(
      `(?:^|[^a-z])(?:${name})\\s*(?:出品|发行|發行|原创|原創|独家制作|獨家製作|originals?\\b|presents\\b)|(?:出品|发行|發行|制片|製片)(?:方)?\\s*[:：]\\s*(?:${name})(?=$|[^a-z])`,
      "iu",
    ),
    prefix: new RegExp(`^\\s*(?:[【[(]\\s*)?(?:${name})(?=[:：\\s】)\\]-])\\s*[:：】)\\]-]?\\s*`, "iu"),
  };
});

function titleKey(title: string): string {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’‘]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}+]+/gu, " ")
    .replace(/(?<=\p{Script=Han}) (?=[\p{Script=Han}\d])|(?<=\d) (?=\p{Script=Han})/gu, "")
    .trim();
}

function genericAlias(name: string) {
  if (distinctiveShortTitles.has(name)) return false;
  if (genericChinese.has(name) || genericEnglish.has(name)) return true;
  if (/^[\p{Script=Han}]{1,2}$/u.test(name)) return true;
  return /^[a-z\d]+$/.test(name) && name.length <= 5;
}

const worksByName = new Map<string, Work[]>();
function add(name: string, work: Work) {
  const key = titleKey(name);
  if (!key) return;
  const sameTitle = worksByName.get(key) ?? [];
  if (!sameTitle.some((entry) => entry.studio === work.studio && entry.year === work.year))
    sameTitle.push(work);
  worksByName.set(key, sameTitle);
}

for (const studio of priority) {
  for (const [title, year] of catalog[studio] as [string, number?][]) {
    const work = { title, studio, year };
    add(title, work);
    if (/^(?:the|a|an) /i.test(title)) {
      const withoutArticle = title.replace(/^\S+ /, "");
      // Removing an article must not add single-word matches for unrelated files.
      if (withoutArticle.includes(" ")) add(withoutArticle, work);
    }
  }
}
for (const line of resourceStudioAliases.trim().split("\n")) {
  const [title, ...aliases] = line.split("|");
  const works = worksByName.get(titleKey(title));
  if (!works) continue;
  for (const alias of aliases) {
    for (const work of works) add(alias, work);
  }
}

export function findBlockedStudioWork(value: string): Work | undefined {
  const name = value.normalize("NFKC").trim();
  if (!name) return;
  const attributed = publisher.find(({ attribution }) => attribution.test(name));
  if (attributed) return { title: name, studio: attributed.studio };

  const source = name.replace(mediaExtension, "").replace(packagingExtension, "");
  const unwrapped = source.replace(releasePrefix, "");
  const studioPrefix = publisher.find(({ prefix }) => prefix.test(unwrapped));
  const stripped = studioPrefix ? unwrapped.replace(studioPrefix.prefix, "") : unwrapped;
  const candidates = [source, stripped];
  for (const match of stripped.matchAll(/[《〈「]([^》〉」]+)[》〉」]|【([^】]+)】|\[([^\]]+)\]/gu))
    candidates.push(match[1] ?? match[2] ?? match[3]);

  for (const candidate of candidates) {
    const suffix = candidate.search(releaseSuffix);
    const baseName = titleKey(suffix > 0 ? candidate.slice(0, suffix) : candidate);
    const bilingual = baseName.match(/^(\p{Script=Han}+\d*) ([a-z].*)$|^([a-z].*?) (\p{Script=Han}+\d*)$/u);
    if (bilingual) {
      const first = worksByName.get(bilingual[1] ?? bilingual[3]);
      const second = worksByName.get(bilingual[2] ?? bilingual[4]);
      const sameWork = first?.find((work) => second?.includes(work));
      if (sameWork) return sameWork;
    }
    const names = suffix > 0 ? [titleKey(candidate), baseName] : [baseName];
    for (const lookup of names) {
      const works = worksByName.get(lookup);
      if (!works) continue;
      const generic = genericAlias(lookup);
      const year = suffix > 0 ? candidate.slice(suffix).match(/(?:19|20)\d{2}/)?.[0] : undefined;
      const possible = works.find((work) => {
        if (studioPrefix?.studio === work.studio) return true;
        if (!generic) return true;
        if (year && work.year) return Number(year) === work.year;
        return mediaExtension.test(name) || (suffix > 0 && work.year === undefined);
      });
      if (possible) return possible;
    }
  }
}

export const studioBlocklistCode = "RESOURCE_STUDIO_BLOCKLIST";

export function sharedTitleFromText(text: string): string {
  return text.match(/(?:分享了|分享的(?:文件|资源))\s*[「《]([^」》\r\n]+)[」》]/u)?.[1] ?? "";
}

export function assertResourceStudioAllowed(
  names: Iterable<string>,
  files: readonly RemoteFile[] = [],
) {
  const fileTitles = files.flatMap(({ name, path }) => [
    name,
    ...(path?.split("/").filter(Boolean) ?? []),
  ]);
  for (const name of [...new Set([...names, ...fileTitles])]) {
    const work = findBlockedStudioWork(name);
    if (work)
      throw new AppError(
        studioBlocklistCode,
        `「${work.title.slice(0, 150)}」命中${labels[work.studio]}作品黑名单，已阻止入库。`,
      );
  }
}
