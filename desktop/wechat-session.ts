import { nativeImage } from "electron";
import {
  nativeWechatContext,
  type NativeWechatContext,
  type WechatReader,
  type WechatReaderContext,
} from "./wechat-readers";
import type {
  WebsiteAccount,
  WebsiteSessionState,
} from "../shared/website-accounts";
import type { WechatPort, WechatDraftVerification } from "../shared/wechat";
import { AppError } from "../core/errors";
import {
  initialWechatIdentity,
  staleWechatIdentity,
} from "./wechat-login-state";
import { readWechatLocalImage } from "../core/wechat/local-image";
import { isWechatImageUrl } from "../shared/wechat-markup";
import { normalizeCover } from "./cover-image";
import { WechatImageUploads } from "./wechat-image-uploads";
import { decodeWechatDraftReceipt } from "./wechat-draft-receipt";
import {
  assertWechatImagePixels,
  wechatComparisonImageBytes,
} from "./wechat-image-content";
import { assertWechatPreviewBytes } from "./wechat-image-policy";
import { downloadWechatImage } from "./wechat-image-network";
import {
  decodeWechatImageReceipt,
  describeWechatImageReceipt,
  wechatDraftCoverFields,
  WechatImageReceiptError,
} from "./wechat-upload-receipt";
import { isAbortedNavigation } from "./website-session-policy";
import {
  readWechatIdentity,
  wechatExchange,
  assertWechatSingleDraft,
  assertWechatDraftContent,
} from "./wechat-page";

type Context = WechatReaderContext;
type Identity = NonNullable<ReturnType<typeof readWechatIdentity>>;
const draftPage = "https://mp.weixin.qq.com/cgi-bin/appmsg";

function editorDraftId(raw: string) {
  const url = URL.parse(raw);
  const id = url?.searchParams.get("appmsgid");
  return url?.origin === "https://mp.weixin.qq.com" &&
    url.pathname === "/cgi-bin/appmsg" &&
    id &&
    /^\d{1,30}$/.test(id)
    ? id
    : undefined;
}

function draftEditorUrl(draftId: string, token: string) {
  return `${draftPage}?t=media/appmsg_edit&action=edit&type=77&appmsgid=${draftId}&token=${token}&lang=zh_CN`;
}

export function createWechatSession(
  context: (account: WebsiteAccount) => NativeWechatContext,
  workspace: () => string,
  readArticle: WechatPort["readArticle"],
) {
  const contexts = new WeakMap<NativeWechatContext, WechatReaderContext>();
  return createWechatBrowserSession(
    (account) => {
      const original = context(account);
      let reader = contexts.get(original);
      if (!reader) {
        reader = nativeWechatContext(original);
        contexts.set(original, reader);
      }
      return reader;
    },
    workspace,
    readArticle,
  );
}

/** The same account, upload and receipt workflow runs in either browser adapter. */
export function createWechatBrowserSession(
  context: (account: WebsiteAccount) => WechatReaderContext,
  workspace: () => string,
  readArticle: WechatPort["readArticle"],
  readRemoteImage: (url: string) => Promise<Buffer> = downloadWechatImage,
) {
  const states = new WeakMap<Context, WebsiteSessionState>();
  const pending = new WeakMap<Context, Promise<WebsiteSessionState>>();
  const observed = new WeakSet<Context>();
  const ensureObserved = (ctx: Context) => {
    if (observed.has(ctx)) return;
    observed.add(ctx);
    ctx.observe(() => states.set(ctx, staleWechatIdentity(states.get(ctx))));
  };
  const status = (account: WebsiteAccount): WebsiteSessionState => {
    const ctx = context(account);
    ensureObserved(ctx);
    return {
      ...(states.get(ctx) ?? initialWechatIdentity(account)),
      windowOpen: !!ctx.window && !ctx.window.isDestroyed(),
      checking: pending.has(ctx),
    };
  };
  const evaluate = async <T>(
    win: WechatReader,
    fn: Function,
    ...args: unknown[]
  ): Promise<T> => {
    const result = (await win.executeJavaScript(
      `(async()=>{try{return {ok:true,value:await (${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(",")})};}catch(error){return {ok:false,error:String(error?.message??"公众号处理失败").slice(0,500)};}})()`,
    )) as { ok: boolean; value: T; error?: string };
    if (!result.ok)
      throw new AppError(
        "WECHAT_PAGE",
        result.error || "公众号处理失败，请在官方后台核对。",
      );
    return result.value;
  };
  const waitForRead = async (
    win: WechatReader,
    fn: Function,
    ...args: unknown[]
  ) => {
    let failure: unknown;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        return await evaluate(win, fn, ...args);
      } catch (error) {
        failure = error;
      }
      if (win.isDestroyed()) throw failure;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    throw failure;
  };
  const identify = async (
    win: WechatReader,
    ctx: Context,
  ): Promise<Identity> => {
    await win.loadURL("https://mp.weixin.qq.com/");
    const current = new URL(win.getURL());
    const token = current.searchParams.get("token");
    if (token && /^\d{1,24}$/.test(token))
      await win.loadURL(
        `https://mp.weixin.qq.com/cgi-bin/settingpage?t=setting/index&action=index&token=${token}&lang=zh_CN`,
      );
    const identity = await evaluate<Identity | null>(win, readWechatIdentity);
    if (!identity)
      throw new AppError(
        "WECHAT_LOGIN_REQUIRED",
        "未能核实公众号原始 ID，请在官方窗口扫码登录或完成安全验证后检查登录。",
      );
    states.set(ctx, {
      hasSession: true,
      uid: identity.uid,
      nickname: identity.nickname,
      checkedAt: new Date().toISOString(),
      windowOpen: false,
      error: null,
    });
    await ctx.flush().catch(() => {});
    return identity;
  };
  const verify = async (account: WebsiteAccount) => {
    const ctx = context(account);
    ensureObserved(ctx);
    if (pending.has(ctx)) return pending.get(ctx)!;
    const task = (async () => {
      const win = await ctx.reader(),
        timeout = setTimeout(() => {
          if (!win.isDestroyed()) void win.destroy();
        }, 35000);
      let verified: WebsiteSessionState | undefined;
      try {
        const identity = await identify(win, ctx);
        verified = {
          hasSession: true,
          uid: identity.uid,
          nickname: identity.nickname,
          checkedAt: new Date().toISOString(),
          windowOpen: false,
          error: null,
        };
        states.set(ctx, verified);
      } catch (error) {
        states.set(ctx, {
          hasSession: false,
          uid: null,
          windowOpen: false,
          ...(error instanceof AppError &&
          error.code === "WECHAT_LOGIN_REQUIRED"
            ? { expired: !!account.uid }
            : { unverified: !!account.uid }),
          error:
            error instanceof AppError
              ? error.message
              : "公众号身份检查暂未完成，请检查网络后重试；已保存的登录会话会继续保留。",
        });
      } finally {
        clearTimeout(timeout);
        if (!win.isDestroyed()) await win.destroy();
      }
      // A normal cookie refresh can invalidate the cache while this reader
      // closes. Return the identity just read; writes still verify it again.
      return {
        ...(verified ?? status(account)),
        windowOpen: status(account).windowOpen,
        checking: false,
      };
    })();
    pending.set(ctx, task);
    try {
      return await task;
    } finally {
      pending.delete(ctx);
    }
  };
  const imageBytes = async (raw: string) => {
    const url = new URL(raw);
    if (url.protocol === "panxu-media:") {
      if (!isWechatImageUrl(url))
        throw new AppError("WECHAT_IMAGE", "本地图片地址无效，请重新上传。");
      const image = await readWechatLocalImage(
        workspace(),
        url.pathname.slice(1),
      );
      return image.mime === "image/webp"
        ? normalizeCover(image.bytes, "png")
        : image.bytes;
    }
    return readRemoteImage(raw);
  };
  const samePixels = async (expected: string, actual: string) => {
    if (expected === actual) return;
    const first = nativeImage.createFromBuffer(
      wechatComparisonImageBytes(await imageBytes(expected)),
    );
    const second = nativeImage.createFromBuffer(
      wechatComparisonImageBytes(await imageBytes(actual)),
    );
    assertWechatImagePixels(first, second);
  };
  const imageUploads = new WechatImageUploads(
    workspace,
    async (bytes, saved) => {
      const actual = await imageBytes(saved.url);
      assertWechatImagePixels(
        nativeImage.createFromBuffer(wechatComparisonImageBytes(bytes)),
        nativeImage.createFromBuffer(wechatComparisonImageBytes(actual)),
      );
    },
  );
  const verifySavedContent = async (
    win: WechatReader,
    proof: WechatDraftVerification,
  ) => {
    const result = (await waitForRead(win, assertWechatDraftContent, {
      ...proof,
      allowImageMigration: true,
    })) as ReturnType<typeof assertWechatDraftContent>;
    for (const actual of result.coverUrls)
      await samePixels(proof.coverUrl, actual);
    for (const pair of result.images)
      await samePixels(pair.expected, pair.actual);
  };
  const showDraft = async (
    ctx: Context,
    win: WechatReader,
    identity: Identity,
    draftId?: string,
    refresh = false,
  ) => {
    if (refresh || !draftId || editorDraftId(win.getURL()) !== draftId) {
      const url = draftId
        ? draftEditorUrl(draftId, identity.token)
        : `${draftPage}?t=media/appmsg_list&type=77&action=list_card&begin=0&count=10&token=${identity.token}&lang=zh_CN`;
      try {
        await win.loadURL(url);
      } catch (error) {
        if (!isAbortedNavigation(error)) throw error;
      }
      if (draftId && editorDraftId(win.getURL()) !== draftId)
        throw new AppError(
          "WECHAT_EDITOR_PAGE",
          "微信未打开对应草稿的编辑页。",
        );
    }
    await win.show(draftId);
    ctx.window = win;
  };
  const port: WechatPort = {
    readArticle,
    async open(account, raw) {
      const draftId = raw ? editorDraftId(raw) : undefined;
      if (raw && !draftId)
        throw new AppError(
          "WECHAT_DRAFT_URL",
          "微信草稿地址无效，请先打开微信草稿箱核对。",
        );
      const ctx = context(account);
      const existing = ctx.window;
      const win =
        existing &&
        !existing.isDestroyed() &&
        editorDraftId(existing.getURL()) === draftId
          ? existing
          : await ctx.reader(true, draftId);
      const currentDraft = draftId && editorDraftId(win.getURL()) === draftId;
      let identity = currentDraft
        ? await evaluate<Identity | null>(win, readWechatIdentity).catch(
            () => null,
          )
        : await identify(win, ctx);
      if (!identity) {
        const check = await ctx.reader();
        try {
          identity = await identify(check, ctx);
        } finally {
          if (!check.isDestroyed()) await check.destroy();
        }
      }
      if (identity.uid !== account.uid)
        throw new AppError(
          "WECHAT_ACCOUNT_MISMATCH",
          "当前登录的公众号与所选账号不一致，请重新登录原账号。",
        );
      await showDraft(ctx, win, identity, draftId);
    },
    async verifyDraft(account, proof) {
      const ctx = context(account),
        win = await ctx.reader();
      const timeout = setTimeout(() => {
        if (!win.isDestroyed()) void win.destroy();
      }, 180000);
      try {
        const identity = await identify(win, ctx);
        if (identity.uid !== account.uid)
          throw new AppError(
            "WECHAT_ACCOUNT_MISMATCH",
            "当前公众号与本次保存账号不一致。",
          );
        if (!/^\d{1,30}$/.test(proof.draftId))
          throw new AppError("WECHAT_DRAFT_ID", "微信草稿编号无效。");
        await win.loadURL(draftEditorUrl(proof.draftId, identity.token));
        // This is a read-only receipt check. Content is bound to the saved
        // draft ID; article-count protection belongs only before an update.
        await verifySavedContent(win, proof);
      } finally {
        clearTimeout(timeout);
        await ctx.flush().catch(() => {});
        if (!win.isDestroyed()) await win.destroy();
      }
    },
    async saveDraft(account, payload, beforeSubmit, onReceipt) {
      const ctx = context(account),
        win = await ctx.reader();
      let handedOff = false;
      const timeout = setTimeout(() => {
        if (!win.isDestroyed()) void win.destroy();
      }, 5 * 60000);
      try {
        const identity = await identify(win, ctx);
        if (identity.uid !== payload.uid || identity.uid !== account.uid)
          throw new AppError(
            "WECHAT_ACCOUNT_MISMATCH",
            "公众号身份发生变化，未保存草稿，请重新检查原账号登录。",
          );
        if (payload.draftId) {
          if (!/^\d{1,30}$/.test(payload.draftId))
            throw new AppError("WECHAT_DRAFT_ID", "微信草稿编号无效。");
          await win.loadURL(draftEditorUrl(payload.draftId, identity.token));
          await waitForRead(win, assertWechatSingleDraft);
        }
        const uploaded = new Map<string, { url: string; id?: string }>();
        const upload = async (raw: string, asCover = false) => {
          if (!raw)
            throw new AppError(
              "WECHAT_COVER_REQUIRED",
              "请为文章选择一张封面后再发送到微信草稿箱。",
            );
          const cacheKey = `${asCover ? "cover:" : "body:"}${raw}`;
          const prior = uploaded.get(cacheKey);
          if (prior) return prior;
          let bytes = await imageBytes(raw);
          if (bytes.length === 0 || bytes.length > 10 * 1024 * 1024)
            throw new AppError("WECHAT_IMAGE", "图片需要在 10MB 以内。");
          const gif =
            !asCover &&
            /^GIF8[79]a/.test(bytes.subarray(0, 6).toString("ascii"));
          const picture = nativeImage.createFromBuffer(bytes),
            dimensions = picture.getSize();
          if (
            picture.isEmpty() ||
            dimensions.width * dimensions.height > 40_000_000
          )
            throw new AppError(
              "WECHAT_IMAGE",
              "无法读取图片或图片尺寸过大，请换一张图片。",
            );
          if (!gif) bytes = picture.toPNG();
          if (bytes.length > 10 * 1024 * 1024)
            throw new AppError(
              "WECHAT_IMAGE",
              "图片转换后超过 10MB，请压缩后上传。",
            );
          const saved = await imageUploads.use(
            identity.uid,
            bytes,
            async () => {
              const response = await evaluate<Record<string, unknown>>(
                win,
                wechatExchange,
                {
                  path: "/cgi-bin/filetransfer",
                  token: identity.token,
                  file: {
                    name: gif ? "article.gif" : "article.png",
                    type: gif ? "image/gif" : "image/png",
                    base64: bytes.toString("base64"),
                  },
                },
              );
              let saved: { url: string; id?: string };
              try {
                saved = decodeWechatImageReceipt(response);
              } catch (error) {
                if (error instanceof WechatImageReceiptError)
                  console.error(
                    "[wechat:image-upload] receipt rejected",
                    JSON.stringify(error.diagnostic),
                  );
                throw error;
              }
              if (!saved.id)
                console.info(
                  "[wechat:image-upload] URL receipt",
                  asCover ? "cover" : "body",
                  JSON.stringify(describeWechatImageReceipt(response)),
                );
              return saved;
            },
          );
          uploaded.set(cacheKey, saved);
          return saved;
        };
        const decode = (value: string) =>
          value.replace(
            /&(?:amp|lt|gt|quot|#39);/g,
            (entity) =>
              ({
                "&amp;": "&",
                "&lt;": "<",
                "&gt;": ">",
                "&quot;": '"',
                "&#39;": "'",
              })[entity]!,
          );
        const sources = [
          ...new Set(
            [...payload.html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map((m) =>
              decode(m[1]),
            ),
          ),
        ];
        if (sources.length > 100)
          throw new AppError(
            "WECHAT_IMAGE_LIMIT",
            "单篇文章最多处理 100 张插图，请减少插图后重试。",
          );
        for (const raw of sources) await upload(raw);
        const html = payload.html.replace(
          /(<img\b[^>]*\bsrc=")([^"]+)(")/g,
          (_match, before, encoded, after) => {
            const saved = uploaded.get(`body:${decode(encoded)}`);
            if (!saved)
              throw new AppError(
                "WECHAT_IMAGE_UPLOAD",
                "存在未上传的插图，未保存文章，请检查后重试。",
              );
            return `${before}${saved.url.replace(/&/g, "&amp;")}${after}`;
          },
        );
        const cover = await upload(payload.coverUrl || sources[0] || "", true);
        const fields: Record<string, string> = {
          count: "1",
          data_seq: "0",
          operate_from: "Chrome",
          type: "77",
          title0: payload.title,
          author0: payload.author,
          digest0: payload.digest,
          content0: html,
          ...wechatDraftCoverFields(cover),
          show_cover_pic0: "0",
          need_open_comment0: "1",
          only_fans_can_comment0: "0",
          copyright_type0: "0",
          sourceurl0: payload.sourceUrl || "",
          article_type0: "0",
        };
        if (payload.draftId) fields.appmsgid = payload.draftId;
        // This is the sole draft mutation boundary. Only a missing or invalid
        // success receipt leaves the save uncertain; never submit again here.
        await beforeSubmit();
        const response = await evaluate<Record<string, unknown>>(
          win,
          wechatExchange,
          { path: "/cgi-bin/operate_appmsg", token: identity.token, fields },
        );
        const receipt = decodeWechatDraftReceipt(response, payload.draftId);
        const proof: WechatDraftVerification = {
          ...receipt,
          title: payload.title,
          html,
          coverUrl: cover.url,
          sourceUrl: payload.sourceUrl || "",
        };
        await onReceipt?.(proof);
        try {
          // Refresh an updated editor after the write so it shows the saved revision.
          await showDraft(ctx, win, identity, receipt.draftId, true);
          handedOff = true;
        } catch {
          return { ...receipt, draftEditorOpened: false };
        }
        return { ...receipt, draftEditorOpened: true };
      } finally {
        clearTimeout(timeout);
        await ctx.flush().catch(() => {});
        if (!handedOff && !win.isDestroyed()) await win.destroy().catch(() => {});
      }
    },
  };
  return {
    port,
    status,
    verify,
    async readPreviewImage(raw: string) {
      // This path has no account/session cookies and never reads local media.
      const bytes = await downloadWechatImage(raw);
      assertWechatPreviewBytes(bytes);
      const picture = nativeImage.createFromBuffer(bytes),
        dimensions = picture.getSize();
      if (
        picture.isEmpty() ||
        dimensions.width <= 0 ||
        dimensions.height <= 0 ||
        dimensions.width * dimensions.height > 40_000_000
      )
        throw new AppError(
          "WECHAT_IMAGE_PREVIEW",
          "无法预览图片或图片尺寸过大，请更换图片。",
        );
      const png = picture.toPNG();
      if (!png.length || png.length > 10 * 1024 * 1024)
        throw new AppError(
          "WECHAT_IMAGE_PREVIEW",
          "图片预览超过 10MB，请压缩后上传。",
        );
      return { bytes: png, mime: "image/png" as const };
    },
    invalidate(account: WebsiteAccount) {
      states.set(context(account), {
        hasSession: false,
        uid: null,
        windowOpen: false,
        expired: true,
        error: "公众号会话需要重新扫码登录并检查。",
      });
    },
  };
}
