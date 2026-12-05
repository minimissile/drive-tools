/** Read only the search page's post cards; no click, submission or identity data is collected. */
export function readWeiboSearchCards(root: ParentNode = document) {
  const cards = [
    ...root.querySelectorAll<HTMLElement>(".card-wrap[mid]"),
  ].slice(0, 100);
  const records: unknown[] = [];
  for (const card of cards) {
    const id = card.getAttribute("mid") ?? "";
    const from = card.querySelector<HTMLAnchorElement>(
      ".from a[href*='weibo.com/']",
    );
    const match = from?.href.match(
      /weibo\.com\/([1-9]\d{4,19})\/([A-Za-z0-9]{5,24})(?:[?#/]|$)/,
    );
    const text =
      card.querySelector<HTMLElement>("[node-type='feed_list_content_full']") ||
      card.querySelector<HTMLElement>("[node-type='feed_list_content']");
    if (!match || !text || !/^[1-9]\d{4,23}$/.test(id)) continue;
    const count = (action: string) => {
      const value =
        card.querySelector(`[action-type='${action}']`)?.textContent?.trim() ||
        "";
      return (
        value.match(/\d[\d,.]*\s*[万亿]?\+?/)?.[0]?.replace(/\s/g, "") ?? null
      );
    };
    records.push({
      id,
      bid: match[2],
      user: {
        id: match[1],
        screen_name:
          card.querySelector(".name")?.textContent?.trim() || match[1],
      },
      text: text.innerHTML,
      created_at: from?.title || from?.textContent?.trim() || "",
      attitudes_count: count("feed_list_like"),
      comments_count: count("feed_list_comment"),
      reposts_count: count("feed_list_forward"),
      pics: [
        ...card.querySelectorAll<HTMLImageElement>(
          "[node-type='feed_list_media_prev'] img",
        ),
      ]
        .slice(0, 18)
        .map((img) => ({ url: img.src })),
    });
  }
  return records;
}

function readSearch() {
  const cards = readWeiboSearchCards();
  if (cards.length)
    return { ok: 1, data: { cards: cards.map((mblog) => ({ mblog })) } };
  const text = document.body?.innerText || "";
  if (/抱歉，未找到|没有找到相关|未找到相关结果/.test(text))
    return { ok: 1, data: { cards: [] } };
  return null;
}

export const weiboSearchScript = `(async () => {
  const __name = (target) => target;
  const readWeiboSearchCards = ${readWeiboSearchCards.toString()};
  const read = ${readSearch.toString()};
  for (let i = 0; i < 50; i++) {
    const value = read(); if (value) return value;
    if (i >= 5 && /安全验证|访问频次|访问频繁|登录后.*搜索|请先登录/.test(document.body?.innerText || '')) break;
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw new Error('微博搜索结果暂不可读取，请在所选账号环境完成登录或安全验证后继续。');
})()`;
