import { articleHtml } from "./article-markup";
import {
  collectionDriveLabels,
  collectionDriveType,
} from "./resource-collection";

export const jianshuRichFormat = "rich-v1" as const;

function formatResourceSection(text: string, useQuote: boolean) {
  let code = false;
  let resource = false;
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      if (line.startsWith("```")) {
        code = !code;
        resource = false;
      } else if (!code) {
        if (/^##[ \t]+资料获取(?:[ \t]+#+)?[ \t]*$/.test(line)) {
          resource = useQuote;
          return useQuote ? "> **资料获取**" : "## 资料获取";
        }
        if (resource && line.trim() && !/^#{1,6}\s/.test(line))
          return `> ${line.replace(/^>\s?/, "")}`;
        resource = false;
      }
      return line;
    })
    .join("\n");
}

function renderArticleHtml(text: string, quoteResource: boolean) {
  return articleHtml(
    formatResourceSection(text, quoteResource),
    () => false,
    (line) => /^提取码[:：]/.test(line),
  )
    .replace(
      /<h([2-6])>([^\n]*)<\/h\1>/g,
      (_, _level, heading: string) =>
        `<p><strong>${heading.replace(/<\/?strong>/g, "")}</strong></p>`,
    )
    .replace(
      /<blockquote>[^\n]*?<\/blockquote>(?:\n<blockquote>[^\n]*?<\/blockquote>)*/g,
      (block) =>
        `<blockquote>${block.replace(/<blockquote>([^\n]*?)<\/blockquote>/g, "<p>$1</p>")}</blockquote>`,
    );
}

/** Body only. The official editor sets the article title separately. */
export function jianshuArticleHtml(text: string) {
  return renderArticleHtml(text, true);
}

const entities: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

const decode = (value: string) =>
  value.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => entities[entity]);
const stripTags = (value: string) => value.replace(/<[^>]+>/g, "");

function articlePlainText(html: string, includeLinkTargets = false) {
  const plain = includeLinkTargets
    ? html.replace(
        /<a href="([^"]+)"[^>]*>([^\n]*?)<\/a>/g,
        (_, href: string, label: string) => {
          const visible = decode(stripTags(label)).trim();
          if (URL.parse(visible)?.href === decode(href)) return label;
          return `${label} ${href}`;
        },
      )
    : html;
  return decode(
    stripTags(
      plain
        .replace(/<\/li>\n?/g, "\n")
        .replace(/<\/(?:p|blockquote|pre|ol|ul)>|<hr>/g, "\n"),
    ),
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Format the visible body. Plain-text delivery also needs the targets of named links. */
export function jianshuArticlePlainText(
  text: string,
  includeLinkTargets = false,
) {
  return articlePlainText(jianshuArticleHtml(text), includeLinkTargets);
}

/** The writer retains these paragraphs and counts both href and visible URL strings. */
export function jianshuOfficialArticle(
  text: string,
  links: { resourceUrl?: string | null; redirectUrl?: string },
) {
  const resource = links.resourceUrl
    ? URL.parse(links.resourceUrl)?.href
    : undefined;
  const redirect = links.redirectUrl
    ? URL.parse(links.redirectUrl)?.href
    : undefined;
  const html = renderArticleHtml(text, false).replace(
    /(<a href="([^"]+)"[^>]*>)([^\n]*?)(<\/a>)/g,
    (
      anchor,
      opening: string,
      rawHref: string,
      label: string,
      closing: string,
    ) => {
      const href = decode(rawHref);
      if (URL.parse(decode(stripTags(label)).trim())?.href !== href)
        return anchor;
      if (href === redirect) return `${opening}打开资源页面${closing}`;
      if (href !== resource) return anchor;
      const drive = collectionDriveType(href);
      return `${opening}打开${drive === "other" ? "网盘" : collectionDriveLabels[drive]}${closing}`;
    },
  );
  return { html, plainText: articlePlainText(html) };
}
