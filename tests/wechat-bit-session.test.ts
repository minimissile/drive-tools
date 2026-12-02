import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";
import { saveContentImage } from "../core/content-assets";
import type { createWechatBitSession } from "../desktop/wechat-bit-session";
import type { WebsiteAccount } from "../shared/website-accounts";
import type { WechatDraftPayload } from "../shared/wechat";

let browser: Browser, root: string;
let create: typeof createWechatBitSession;
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZfQAAAAASUVORK5CYII=",
  "base64",
);
const account: WebsiteAccount = {
  id: "web_bit_wechat",
  provider: "wechat",
  alias: "离线公众号",
  uid: "gh_fixture123",
  status: "connected",
  createdAt: "2026-11-10",
  updatedAt: "2026-11-10",
};

before(async () => {
  root = await mkdtemp(join(tmpdir(), "panxu-wechat-bit-"));
  const output = join(root, "session.mjs");
  await build({
    entryPoints: [
      fileURLToPath(
        new URL("../desktop/wechat-bit-session.ts", import.meta.url),
      ),
    ],
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    plugins: [
      {
        name: "isolated-image-codec",
        setup(build) {
          build.onResolve({ filter: /^electron$/ }, () => ({
            path: "electron",
            namespace: "fixture",
          }));
          build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
            contents: `
        export class BrowserWindow { constructor(){ throw Error('Bit flow must not create an Electron window'); } }
        export const nativeImage={createFromBuffer(bytes){return {isEmpty:()=>!bytes.length,getSize:()=>({width:1,height:1}),toPNG:()=>bytes,toBitmap:()=>bytes};}};
      `,
            loader: "js",
          }));
        },
      },
    ],
  });
  create = (await import(pathToFileURL(output).href)).createWechatBitSession;
  browser = await chromium.launch({
    executablePath:
      process.env.PANXU_CHROME_PATH ||
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  });
});
after(async () => {
  await browser?.close();
  if (root) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const workspace = await mkdtemp(join(root, "workspace-"));
  const calls: {
    path: string;
    method: string;
    page: Page;
    fields?: URLSearchParams;
  }[] = [];
  const tiebaReferers: (string | undefined)[] = [];
  let uid = account.uid,
    multi = false,
    badReceipt = false,
    editorUnavailable = false,
    loggedIn = true;
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.hostname === "mmbiz.qpic.cn")
      return route.fulfill({ contentType: "image/png", body: png });
    if (url.hostname === "tiebapic.baidu.com") {
      tiebaReferers.push(request.headers().referer);
      return route.fulfill({ contentType: "image/png", body: png });
    }
    if (url.origin !== "https://mp.weixin.qq.com") return route.abort();
    const fields =
      request.method() === "POST" && url.pathname === "/cgi-bin/operate_appmsg"
        ? new URLSearchParams(request.postData() ?? "")
        : undefined;
    calls.push({
      path: url.pathname,
      method: request.method(),
      page: request.frame().page(),
      fields,
    });
    if (url.pathname === "/" && loggedIn)
      return route.fulfill({
        status: 302,
        headers: { location: "/cgi-bin/home?token=123456" },
      });
    if (url.pathname === "/cgi-bin/filetransfer")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          base_resp: { ret: 0 },
          cdn_url: "https://mmbiz.qpic.cn/fixture/0",
          file_id: "300001",
        }),
      });
    if (url.pathname === "/cgi-bin/operate_appmsg")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          badReceipt
            ? { base_resp: { ret: 0 } }
            : {
                base_resp: { ret: 0 },
                appMsgId: fields?.get("appmsgid") || "100001",
              },
        ),
      });
    if (editorUnavailable && url.pathname === "/cgi-bin/appmsg")
      return route.fulfill({ status: 503, body: "编辑页暂时不可用" });
    const html = `<!doctype html><meta charset="utf-8"><script>${loggedIn ? `window.wx={data:{user_name:${JSON.stringify(uid)},nick_name:'离线公众号',token:'123456'}};` : ""}window.appmsgData={app_id:'100001',multi_item:${JSON.stringify(multi ? [{}, {}] : [{}])}};</script><p>公众号离线页面</p>`;
    await route.fulfill({ contentType: "text/html", body: html });
  });
  const image = await saveContentImage(workspace, png, "插图.png");
  const imageUrl = `panxu-media://wechat/${image.file}`;
  const payload: WechatDraftPayload = {
    key: "fixture",
    aiAssisted: false,
    body: "资料说明",
    uid: account.uid!,
    title: "资源说明",
    author: "",
    digest: "资料介绍",
    html: `<p>资料</p><img src="${imageUrl}">`,
    coverUrl: imageUrl,
    sourceUrl: "https://pan.baidu.com/s/example",
  };
  const sessionFor = create(
    () => workspace,
    async () => {
      throw Error("Article reader not used");
    },
  );
  return {
    context,
    calls,
    tiebaReferers,
    payload,
    session: sessionFor(context, account),
    newSession: () => sessionFor(context, account),
    setUid(value: string) {
      uid = value;
    },
    setMulti() {
      multi = true;
    },
    setBad() {
      badReceipt = true;
    },
    setEditorUnavailable() {
      editorUnavailable = true;
    },
    setLoggedOut() {
      loggedIn = false;
    },
    async close() {
      await context.close();
    },
  };
}

test("比特公众号在所选环境读取贴吧配图并将其作为微信素材上传", async () => {
  const f = await fixture();
  try {
    const original = "https://tiebapic.baidu.com/forum/pic/item/fixture.png";
    await f.session.port.saveDraft(
      account,
      {
        ...f.payload,
        coverUrl: original,
        html: `<p>资料</p><img src="${original}">`,
      },
      async () => {},
    );
    assert(f.tiebaReferers.length > 0);
    assert(
      f.tiebaReferers.every((value) => value === "https://tieba.baidu.com/"),
    );
    assert.equal(
      f.calls.filter((c) => c.path === "/cgi-bin/filetransfer").length,
      1,
    );
    const html = f.calls.find(({ fields }) => fields)?.fields?.get("content0");
    assert.match(html ?? "", /mmbiz\.qpic\.cn/);
    assert.doesNotMatch(html ?? "", /tiebapic\.baidu\.com/);
    assert.equal(f.context.pages().length, 1);
  } finally {
    await f.close();
  }
});

test("比特公众号保存并查看复用发稿页，更新后保留已打开的页面", async () => {
  const f = await fixture();
  try {
    const unrelated = await f.context.newPage();
    const state = await f.session.verify();
    assert.equal(state.uid, account.uid);
    assert.equal(state.hasSession, true);
    let before = 0,
      receipts = 0;
    const saved = await f.session.port.saveDraft(
      account,
      f.payload,
      async () => {
        before++;
      },
      async () => {
        receipts++;
      },
    );
    assert.equal(saved.draftId, "100001");
    assert.equal(saved.draftEditorOpened, true);
    assert.equal(saved.url.includes("token="), false);
    assert.equal(
      f.calls.filter((c) => c.path === "/cgi-bin/filetransfer").length,
      1,
    );
    const submissions = () => f.calls.filter((c) => c.fields);
    const savedPage = submissions()[0].page;
    const editorRequests = () => f.calls.filter((c) => c.path === "/cgi-bin/appmsg");
    assert.deepEqual(editorRequests().map((c) => c.page), [savedPage]);
    assert.deepEqual(f.context.pages(), [unrelated, savedPage]);
    assert.equal(new URL(savedPage.url()).searchParams.get("appmsgid"), "100001");
    await f.newSession().port.open(account, saved.url);
    assert.deepEqual(f.context.pages(), [unrelated, savedPage]);
    assert.equal(editorRequests().length, 1, "再次查看直接聚焦现有编辑页");
    const posted = f.calls.find((c) => c.fields)?.fields!;
    assert.equal(posted.get("sourceurl0"), f.payload.sourceUrl);
    assert.match(posted.get("content0")!, /mmbiz.qpic.cn/);
    const updated = await f.session.port.saveDraft(
      account,
      { ...f.payload, draftId: saved.draftId },
      async () => {
        before++;
      },
    );
    assert.equal(
      f.calls.filter((c) => c.path === "/cgi-bin/filetransfer").length,
      1,
      "更新及封面复用素材",
    );
    assert.equal(before, 2);
    assert.equal(receipts, 1);
    assert.equal(updated.draftEditorOpened, true);
    const updatedPage = submissions()[1].page;
    assert.deepEqual(f.context.pages(), [unrelated, savedPage, updatedPage]);
    assert.equal(new URL(updatedPage.url()).searchParams.get("appmsgid"), "100001");
  } finally {
    await f.close();
  }
});

test("保存成功后编辑页打开失败，保留成功回执且不会再次提交", async () => {
  const f = await fixture();
  try {
    f.setEditorUnavailable();
    let acknowledged = false;
    const result = await f.session.port.saveDraft(
      account,
      f.payload,
      async () => {},
      async (proof) => {
        assert.equal(f.calls.some((c) => c.path === "/cgi-bin/appmsg"), false);
        assert.equal(proof.draftId, "100001");
        acknowledged = true;
      },
    );
    assert(acknowledged);
    assert.equal(result.draftId, "100001");
    assert.equal(result.draftEditorOpened, false);
    assert.equal(f.calls.filter((c) => c.fields).length, 1);
    assert.equal(f.context.pages().length, 0);
  } finally {
    await f.close();
  }
});

test("错号与退出不上传草稿，多篇旧稿禁止覆盖，无有效回执不报成功且不重发", async () => {
  const f = await fixture();
  try {
    f.setUid("gh_other123");
    await assert.rejects(
      f.session.port.saveDraft(account, f.payload, async () => {}),
      { code: "WECHAT_ACCOUNT_MISMATCH" },
    );
    assert.equal(
      f.calls.some((c) => c.method === "POST"),
      false,
    );
    f.setUid(account.uid!);
    f.setMulti();
    await assert.rejects(
      f.session.port.saveDraft(
        account,
        { ...f.payload, draftId: "100001" },
        async () => {},
      ),
      /单篇/,
    );
    assert.equal(
      f.calls.some((c) => c.method === "POST"),
      false,
    );
    f.setBad();
    await assert.rejects(
      f.session.port.saveDraft(account, f.payload, async () => {}),
      { code: "WECHAT_DRAFT_UNCERTAIN" },
    );
    assert.equal(
      f.calls.filter((c) => c.path === "/cgi-bin/operate_appmsg").length,
      1,
    );
    f.setLoggedOut();
    assert.equal((await f.session.verify()).hasSession, false);
    assert.equal(f.context.pages().length, 0);
  } finally {
    await f.close();
  }
});
