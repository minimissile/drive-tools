import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { AppError } from "../core/errors";
import { isTiebaArticleImageHost } from "../shared/wechat";
import {
  isPublicWechatImageAddress,
  isWechatImageFakeAddress,
  normalizeWechatRemoteImageUrl,
  wechatRemoteImageReferer,
} from "./wechat-image-policy";

interface ImageAddress {
  address: string;
  family: number;
}

const lookupImageHost = (hostname: string) => lookup(hostname, { all: true });

async function resolvePublicImageHost(
  hostname: string,
): Promise<ImageAddress[]> {
  const query = new URL("https://cloudflare-dns.com/dns-query");
  query.searchParams.set("name", hostname);
  query.searchParams.set("type", "A");
  // Bootstrap over the public resolver's IP and retain the HTTPS hostname for TLS.
  const response = await new Promise<import("node:http").IncomingMessage>(
    (resolve, reject) => {
      const request = httpsRequest(
        query,
        {
          agent: false,
          family: 4,
          lookup: (_hostname, _options, callback) =>
            callback(null, "1.1.1.1", 4),
          signal: AbortSignal.timeout(6500),
          headers: { Accept: "application/dns-json" },
        },
        resolve,
      );
      request.on("error", reject);
      request.end();
    },
  );
  if (response.statusCode !== 200) {
    response.destroy();
    throw new Error("公共 DNS 请求未成功。");
  }
  let json = "";
  response.setEncoding("utf8");
  for await (const chunk of response) {
    json += chunk;
    if (json.length > 65536) throw new Error("公共 DNS 响应过长。");
  }
  const result = JSON.parse(json) as {
    Status?: number;
    Answer?: { type?: number; data?: unknown }[];
  };
  if (result.Status !== 0 || !Array.isArray(result.Answer)) return [];
  return result.Answer.flatMap(({ type, data }) =>
    type === 1 && typeof data === "string" && isIP(data) === 4
      ? [{ address: data, family: 4 }]
      : [],
  );
}

export async function resolveWechatImageAddress(
  url: URL,
  resolveSystem: (
    hostname: string,
  ) => Promise<ImageAddress[]> = lookupImageHost,
  resolvePublic: (
    hostname: string,
  ) => Promise<ImageAddress[]> = resolvePublicImageHost,
) {
  let addresses = await resolveSystem(url.hostname);
  const officialImageHost =
    isTiebaArticleImageHost(url.hostname) ||
    ["mmbiz.qpic.cn", "mmbiz.qlogo.cn"].includes(url.hostname);
  if (
    officialImageHost &&
    addresses.length &&
    addresses.every(({ address }) => isWechatImageFakeAddress(address))
  ) {
    // A Fake-IP is a proxy token, never a valid destination for the image request.
    try {
      addresses = await resolvePublic(url.hostname);
    } catch {
      addresses = [];
    }
    if (!addresses.length)
      throw new AppError(
        "WECHAT_IMAGE_DNS",
        "代理返回了图片域名的虚拟地址，备用公网解析未成功。请检查网络后重试，或上传本地图片。",
      );
  }
  if (
    !addresses.length ||
    addresses.some(({ address }) => !isPublicWechatImageAddress(address))
  )
    throw new AppError(
      "WECHAT_IMAGE_URL",
      "图片地址不能指向本机或内网，请上传本地图片。",
    );
  return addresses.find(({ family }) => family === 4) ?? addresses[0];
}

/** Pin the checked public IP for this request; DNS is not resolved again by Chromium. */
export async function downloadWechatImage(value: string): Promise<Buffer> {
  let next = value;
  for (let redirects = 0; redirects <= 3; redirects++) {
    const url = normalizeWechatRemoteImageUrl(next);
    const address = await resolveWechatImageAddress(url);
    const result = await new Promise<{ location?: string; bytes?: Buffer }>(
      (resolve, reject) => {
        const request = httpsRequest(
          url,
          {
            method: "GET",
            agent: false,
            family: address.family,
            lookup: (_hostname, _options, callback) =>
              callback(null, address.address, address.family),
            signal: AbortSignal.timeout(30000),
            headers: {
              Referer: wechatRemoteImageReferer(url),
              "Accept-Encoding": "identity",
            },
          },
          (response) => {
            if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
              const location = response.headers.location;
              response.destroy();
              if (!location)
                reject(
                  new AppError(
                    "WECHAT_IMAGE_DOWNLOAD",
                    "图片重定向地址无效，请上传本地图片。",
                  ),
                );
              else resolve({ location });
              return;
            }
            if (response.statusCode !== 200) {
              response.destroy();
              reject(
                new AppError(
                  [404, 410].includes(response.statusCode ?? 0)
                    ? "WECHAT_IMAGE_MISSING"
                    : "WECHAT_IMAGE_DOWNLOAD",
                  `图片读取失败（HTTP ${response.statusCode ?? "未知"}），请上传本地图片后重试。`,
                ),
              );
              return;
            }
            const chunks: Buffer[] = [];
            let length = 0;
            response.on("data", (chunk: Buffer) => {
              length += chunk.length;
              if (length > 10 * 1024 * 1024) {
                request.destroy(
                  new AppError(
                    "WECHAT_IMAGE_DOWNLOAD",
                    "图片超过 10MB，请压缩后上传。",
                  ),
                );
                return;
              }
              chunks.push(chunk);
            });
            response.on("end", () => resolve({ bytes: Buffer.concat(chunks) }));
            response.on("error", reject);
          },
        );
        request.on("error", reject);
        request.end();
      },
    );
    if (result.bytes) return result.bytes;
    if (!result.location || redirects === 3) break;
    next = new URL(result.location, url).href;
  }
  throw new AppError(
    "WECHAT_IMAGE_DOWNLOAD",
    "图片重定向过多，请上传本地图片后重试。",
  );
}
