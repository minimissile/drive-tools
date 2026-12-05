import { toBuffer } from "qrcode";
import type { WechatText } from "../../shared/wechat";
import { saveContentImage } from "../content-assets";
import { AppError } from "../errors";

type QrSize = NonNullable<WechatText["linkQr"]>["size"];
const displayWidth: Record<QrSize, number> = {
  small: 144,
  medium: 192,
  large: 240,
};
const anchor = /<a href="([^"]+)"[^>]*>[\s\S]*?<\/a>/g;
const attributeEntities: Record<string, string> = {
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&lt;": "<",
  "&gt;": ">",
};

function webAddress(raw: string) {
  const url = URL.parse(raw);
  if (
    url &&
    ["https:", "http:"].includes(url.protocol) &&
    !url.username &&
    !url.password
  )
    return url.href;
}

function anchorAddress(href: string) {
  return webAddress(
    href.replace(/&(?:amp|quot|#39|lt|gt);/g, (entity) => attributeEntities[entity]),
  );
}

/** Work from the rendered article so share codes and link replacements are final. */
export async function addWechatLinkQrCodes(
  dataPath: string,
  html: string,
  sourceUrl: string | undefined,
  options: WechatText["linkQr"],
) {
  if (!options?.enabled) return html;
  const urls = new Set<string>();
  for (const [, href] of html.matchAll(anchor)) {
    const url = anchorAddress(href);
    if (url) urls.add(url);
  }
  const readMore = webAddress(sourceUrl ?? "");
  const appendReadMore = readMore && !urls.has(readMore) ? readMore : undefined;
  if (appendReadMore) urls.add(appendReadMore);

  const inlineImages = new Set(
    Array.from(html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g), ([, src]) => src),
  );
  if (inlineImages.size + urls.size > 100)
    throw new AppError(
      "WECHAT_IMAGE_LIMIT",
      "二维码和正文插图合计最多 100 张。请减少链接或插图，或关闭链接二维码。",
    );

  const codes = new Map<string, string>();
  const width = displayWidth[options.size];
  for (const url of urls) {
    let bytes: Buffer;
    try {
      bytes = await toBuffer(url, {
        errorCorrectionLevel: "M",
        margin: 4,
        scale: 8,
      });
    } catch {
      throw new AppError(
        "WECHAT_LINK_QR",
        "有链接过长或无法生成二维码。请缩短链接或关闭链接二维码后重试。",
      );
    }
    const { file } = await saveContentImage(dataPath, bytes, "链接二维码.png");
    codes.set(
      url,
      `<img src="panxu-media://wechat/${file}" alt="链接二维码" width="${width}" style="display:block;width:${width}px;max-width:100%;height:auto;margin:8px 0;">`,
    );
  }
  const body = html.replace(anchor, (link, href: string) => {
    const url = anchorAddress(href);
    if (!url) return link;
    const code = codes.get(url);
    if (!code) return link;
    codes.delete(url);
    return link + code;
  });
  return appendReadMore
    ? body.replace(
        /<\/section>$/,
        `<p>扫码打开阅读原文${codes.get(appendReadMore)}</p></section>`,
      )
    : body;
}
