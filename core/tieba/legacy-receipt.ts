import type { Page } from "playwright-core";
import { topicText, type TiebaTopicPageSnapshot } from "./topic-page";

type Post = TiebaTopicPageSnapshot["topicPosts"][number];

/** Inspect the official legacy warning page without following its outbound link. */
export async function resolveLegacyReceiptLinks(
  page: Page,
  post: Post,
  expected: string,
): Promise<Post> {
  const originalLinks = post.links;
  if (topicText(post.text) !== topicText(expected) || !originalLinks?.length)
    return post;
  const expectedUrls: string[] =
    expected.match(/https?:\/\/[^\s<>"'，。；）)]+/giu) ?? [];
  const links = [];
  for (const link of originalLinks) {
    const url = URL.parse(link.href);
    // Legacy links can contain unescaped base64 plus signs. Validate the
    // token, then send the original query string to the official endpoint.
    const token = url?.searchParams.get("url")?.replaceAll(" ", "+");
    if (
      !expectedUrls.includes(link.text) ||
      !url ||
      !["http:", "https:"].includes(url.protocol) ||
      url.hostname !== "jump2.bdimg.com" ||
      url.pathname !== "/safecheck/index" ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      [...url.searchParams.keys()].join() !== "url" ||
      !token ||
      !/^[\w+/=-]{20,4096}$/u.test(token)
    ) {
      links.push(link);
      continue;
    }
    url.protocol = "https:";
    let destination: string | null = null;
    try {
      const response = await page.request.get(url.href, {
        maxRedirects: 0,
        timeout: 6000,
      });
      try {
        if (response.ok() && response.url() === url.href) {
          const html = await response.text();
          if (html.length <= 32768)
            destination = await page.evaluate((html) => {
              const template = document.createElement("template");
              template.innerHTML = html;
              const controls = template.content.querySelectorAll(
                ".warning_wrap a.btn-next[href]",
              );
              return controls.length === 1
                ? controls[0].getAttribute("href")
                : null;
            }, html);
        }
      } finally {
        await response.dispose();
      }
    } catch {
      // A wrapper that cannot be verified remains an unresolved outbound link.
    }
    links.push(
      destination === link.text ? { ...link, href: destination } : link,
    );
  }
  return links.some((link, index) => link !== originalLinks[index])
    ? { ...post, links }
    : post;
}
