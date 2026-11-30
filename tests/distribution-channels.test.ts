import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import type { BrowserWindow } from "electron";
import {
  distributionBatchSize,
  distributionPlatform,
} from "../shared/distribution";
import {
  qqqCategories,
  qqqCategory,
} from "../shared/distribution-qqq-categories";
import { defaultResourceCategories } from "../shared/resource-categories";
import {
  channelFields,
  channelForm,
  channelPageReceiptStateScript,
  channelPageScript,
} from "../desktop/distribution-channel-page";
import {
  haisouDraftScript,
  haisouReceiptObserverScript,
  haisouReceiptScript,
} from "../desktop/haisou-distribution-page";
import { channelReceipt } from "../desktop/distribution-channel-receipts";
import {
  matchesChannelRequest,
  submitChannelForm,
} from "../desktop/distribution-channel-submit";
import { submitPansearch } from "../desktop/pansearch-distribution";
import { vde51Draft, vde51PageScript } from "../desktop/vde51-distribution-page";
import { wpfxBatchData } from "../desktop/wpfx-distribution-page";
import { ziliaohuiFields, ziliaohuiPageScript } from "../desktop/ziliaohui-distribution-page";
import { fixture } from "./helpers";

const first = {
  link: "https://pan.quark.cn/s/abc123?pwd=abcd",
  title: "第一份资源",
  category: "书籍",
  provider: "quark",
  code: "abcd",
};
const second = {
  link: "https://pan.quark.cn/s/def456",
  title: "第二份资源",
  category: "未分类",
  provider: "quark",
  code: "",
};

test("海搜依次准备两条链接并停在最终提交前，只读取官网逐条回执", () => {
  class Field extends EventTarget {
    #value = "";
    maxLength = -1;
    getClientRects() { return [1]; }
    get value() { return this.#value; }
    set value(value: string) { this.#value = value; }
  }
  class LinkInput extends Field {
    labels = [{ textContent: "输入链接和提取码" }];
    override get value() { return super.value; }
    override set value(value: string) { super.value = value; }
  }
  const field = new LinkInput();
  const bareFirst = "https://pan.quark.cn/s/abc123";
  const cells = (values: string[]) => ({
    getClientRects: () => [1],
    querySelectorAll: () => values.map((textContent) => ({ textContent })),
  });
  const fields = [bareFirst, second.link].map((link) => {
    const [title, url, code] = [new Field(), new Field(), new Field()];
    url.value = link;
    return [title, url, code];
  });
  fields[1][0].value = "保留已有标题";
  const buttons = (label: string, nextStep?: string) => ({
    textContent: label,
    getClientRects: () => [1],
    click() {
      assert.ok(nextStep, "准备草稿不点击最终提交");
      step.textContent = nextStep;
    },
  });
  let recognized = [cells(["1", "", bareFirst, "abcd"])];
  const receipts = [
    cells(["1", first.title, bareFirst, first.code, "提交成功，已加入队列"]),
    cells(["2", second.title, second.link, "", "提交失败"]),
  ];
  const scope = {
    querySelector: () => null,
    querySelectorAll(selector: string) {
      if (selector === "textarea") return [field];
      if (selector === "tbody tr") {
        if (step.textContent === "3 识别") return recognized;
        if (step.textContent === "5 提交") return receipts;
        return [...fields, []].map((row) => ({ getClientRects: () => [1], querySelectorAll: () => row }));
      }
      if (step.textContent === "1 提示") return [buttons("下一步", "2 输入")];
      if (step.textContent === "2 输入") return [buttons("识别", "3 识别")];
      if (step.textContent === "3 识别") return [buttons("下一步", "4 编辑")];
      if (step.textContent === "4 编辑") return [buttons("开始提交")];
      return [buttons("提交更多", "1 提示")];
    },
  };
  const step = { textContent: "1 提示", closest: () => scope };
  const document = { body: { innerText: "" }, querySelector: () => step };
  const run = (script: string, url = "https://haisou.cc/submit") =>
    runInNewContext(script, {
      document,
      location: new URL(url),
      URL,
      HTMLTextAreaElement: LinkInput,
      HTMLInputElement: Field,
      getComputedStyle: () => ({ visibility: "visible" }),
      Event,
      __name: (value: unknown) => value,
    });
  const draft = haisouDraftScript([first, second]);
  assert.equal(run(draft, "https://example.org/submit").status, "unavailable");
  document.body.innerText = "登录后即可提交分享";
  assert.equal(run(draft).status, "login_required");
  document.body.innerText = "";
  assert.equal(run(draft).action, "notice");
  field.value = "已有草稿";
  assert.equal(run(draft).status, "unavailable");
  assert.equal(field.value, "已有草稿");
  field.value = "";
  assert.equal(run(draft).status, "working");
  assert.equal(field.value, `${first.link}\n${second.link}`);
  assert.equal(run(draft).action, "recognize");
  assert.equal(run(draft).status, "unavailable");
  recognized = [...recognized, cells(["2", "", second.link, ""])];
  assert.equal(run(draft).action, "review");
  assert.equal(run(draft).status, "ready");
  assert.equal(fields[0][0].value, first.title);
  assert.equal(fields[0][2].value, first.code);
  assert.equal(fields[1][0].value, "保留已有标题");
  assert.equal(step.textContent, "4 编辑");
  assert.equal(run(haisouReceiptScript()).complete, false);
  step.textContent = "5 提交";
  const outcome = run(haisouReceiptScript());
  assert.equal(outcome.complete, true);
  assert.equal(outcome.results[0].link, bareFirst);
  assert.equal(outcome.results[0].status, "accepted");
  assert.equal(outcome.results[1].status, "uncertain");
  assert.equal(run(draft).status, "unavailable");
  assert.equal(run(haisouDraftScript([first, second], [], true)).action, "reset");
});

test("海搜观察人工点击，回到输入页后仍能读取逐条回执", async () => {
  class SubmitButton {
    textContent = "开始提交";
    closest(selector: string) { return selector === "button" ? this : scope; }
  }
  const active = { textContent: "4编辑", closest: () => scope };
  const scope = {
    querySelector: (selector: string) => selector === ".v-stepper-item--selected" ? active : null,
    querySelectorAll: (selector: string) => {
      if (selector.includes("input")) return [{ value: first.link }, { value: second.link }];
      if (selector === "button") return [{ textContent: "提交更多", getClientRects: () => [1] }];
      return [first, second].map(({ link }) => ({
        getClientRects: () => [1],
        querySelectorAll: () => [link, "提交成功，已加入队列"].map((textContent) => ({ textContent })),
      }));
    },
  };
  let onMutation: (() => void) | undefined;
  let onClick: ((event: { isTrusted: boolean; target: SubmitButton }) => void) | undefined;
  const world = {
    location: new URL("https://haisou.cc/submit"),
    URL,
    queueMicrotask,
    Element: SubmitButton,
    document: {
      documentElement: {},
      querySelector: () => active,
      addEventListener: (_event: string, callback: typeof onClick) => { onClick = callback; },
      removeEventListener: () => { onClick = undefined; },
    },
    MutationObserver: class {
      constructor(callback: () => void) { onMutation = callback; }
      observe() {}
      disconnect() { onMutation = undefined; }
    },
    __name: (value: unknown) => value,
  };
  const run = (source: string) => runInNewContext(source, world);
  assert.equal(run(haisouReceiptObserverScript([first.link, second.link])), true);
  const target = new SubmitButton();
  onClick?.({ isTrusted: false, target });
  active.textContent = "5提交";
  onMutation?.();
  assert.ok(onClick, "未点击提交时不读取旧回执");
  active.textContent = "4编辑";
  onClick?.({ isTrusted: true, target });
  active.textContent = "5提交";
  assert.equal(run(haisouReceiptObserverScript([first.link, second.link])), false);
  onMutation?.();
  active.textContent = "2输入";

  const next = () => run("globalThis.panxuHaisouReceipts.next()");
  const started = await next();
  assert.equal(started.complete, false);
  assert.equal(started.results.length, 0);
  const accepted = await next();
  assert.equal(accepted.complete, true);
  assert.equal(accepted.results.length, 2);
  assert.equal(accepted.results.every(({ status }: { status: string }) => status === "accepted"), true);
  assert.equal(await next(), null);
});

test("资源荟填好单条资料，按人工发布后的新成功提示登记", async () => {
  const item = { ...first, category: "图书文献" };
  const draft = ziliaohuiFields(item);
  assert.equal(draft.category, "ebook");
  assert.equal(ziliaohuiFields({ ...item, category: "待分类" }).category, "pack");
  const title = { value: "", dispatchEvent() {} };
  const category = { ...title, options: [{ value: "ebook" }] };
  const provider = { ...title, options: [{ value: "quark" }] };
  const link = { ...title };
  const code = { ...title };
  const button = { textContent: "立即发布" };
  const login = { textContent: "登录 / 注册", getClientRects: () => [1] };
  const toast = { textContent: "", classList: { contains: () => true } };
  let onSubmit: ((event: { isTrusted: boolean; submitter: unknown }) => void) | undefined;
  let onMutation: (() => void) | undefined;
  let loggedIn = false;
  const form = {
    querySelectorAll: () => [link],
    querySelector: (selector: string) => ({
      'input[name="title"]': title,
      "#publishCat": category,
      'select[name="panType"]': provider,
      "input.lk-code": code,
      'button[type="submit"]': button,
    })[selector],
    getClientRects: () => [1],
    addEventListener: (_event: string, listener: typeof onSubmit) => { onSubmit = listener; },
    removeEventListener: () => { onSubmit = undefined; },
  };
  const world = {
    location: new URL("https://ziliao.popc.top/#/publish"),
    document: {
      querySelector: () => form,
      getElementById: () => toast,
      querySelectorAll: () => loggedIn ? [] : [login],
    },
    MutationObserver: class {
      constructor(callback: () => void) { onMutation = callback; }
      observe() {}
      disconnect() { onMutation = undefined; }
    },
    Event,
    __name: (value: unknown) => value,
  };
  const run = (source: string) => runInNewContext(source, world);
  assert.equal(run(ziliaohuiPageScript(item)).status, "ready");
  assert.deepEqual([title.value, category.value, provider.value, link.value, code.value], [
    item.title, "ebook", "quark", "https://pan.quark.cn/s/abc123", "abcd",
  ]);
  onSubmit?.({ isTrusted: true, submitter: button });
  toast.textContent = "资料发布成功";
  onMutation?.();
  assert.ok(onSubmit, "登录前的点击不启动回执跟踪");
  toast.textContent = "";
  loggedIn = true;
  onSubmit?.({ isTrusted: false, submitter: button });
  onSubmit?.({ isTrusted: true, submitter: button });
  toast.textContent = "资料发布成功";
  onMutation?.();
  const next = () => run("globalThis.panxuZiliaohuiReceipts.next()");
  const started = await next();
  assert.equal(started.complete, false);
  const accepted = await next();
  assert.equal(accepted.complete, true);
  assert.equal(accepted.results[0].link, draft.link);
  assert.equal(accepted.results[0].status, "accepted");
  assert.equal(await next(), null);
});

test("51 影源网只关联当前单条主题及分类，收到新主题编号才登记", () => {
  const platform = distributionPlatform("vde51");
  const item = { ...first, category: "图书文献", description: " 资源库说明。 " };
  const draft = vde51Draft(item);
  assert.equal(distributionBatchSize(platform, 10), 1);
  assert.deepEqual(platform.supportedProviders, ["quark"]);
  assert.deepEqual(draft.tags.map(({ name }) => name), ["书籍", "夸克网盘"]);
  assert.deepEqual(vde51Draft(second).tags.map(({ name }) => name), ["其他", "夸克网盘"]);
  assert.equal(draft.content, `资源库说明。\n\n夸克网盘分享\n${item.link}`);
  const attributes = { title: draft.title, content: draft.content };
  const tags = draft.tags.map(({ id }) => ({ type: "tags", id }));
  const request = (changes = {}) => ({
    method: "POST",
    url: "https://51vde.com/api/discussions",
    postData: JSON.stringify({
      data: { type: "discussions", attributes, relationships: { tags: { data: tags } }, ...changes },
    }),
  });
  assert.equal(matchesChannelRequest(platform, request(), [item]), item.link);
  assert.equal(matchesChannelRequest(platform, request(), [item, second]), undefined);
  assert.equal(matchesChannelRequest(platform, request({ attributes: { ...attributes, content: second.link } }), [item]), undefined);
  assert.equal(matchesChannelRequest(platform, request({ relationships: { tags: { data: tags.slice(0, 1) } } }), [item]), undefined);
  assert.equal(matchesChannelRequest(platform, { ...request(), url: "https://example.org/api/discussions" }, [item]), undefined);
  const response = JSON.stringify({
    data: { type: "discussions", id: "102", attributes: { title: draft.title, isApproved: false } },
  });
  assert.equal(channelReceipt(platform.id, 201, response).receipt, "102");
  assert.equal(channelReceipt(platform.id, 201, response).status, "accepted");
  assert.equal(channelReceipt(platform.id, 200, '{"data":{"id":"102"}}').status, "uncertain");
  assert.equal(channelReceipt(platform.id, 500, "").status, "uncertain");
  assert.equal(channelReceipt(platform.id, 403, "").status, "verification_required");
});

test("51 影源网填写官网编辑器，遇到登录和已有草稿时暂停", async () => {
  const draft = vde51Draft({ ...first, category: "图书文献" });
  const visible = { getClientRects: () => [1] };
  const field = () => Object.assign(new EventTarget(), visible, { value: "" });
  const title = field(), content = field();
  let loggedIn = false, composing = false, choosing = false, clicks = 0;
  const selected: string[] = [];
  const button = { ...visible, disabled: false, textContent: "发布", click: () => clicks++ };
  const start = { ...visible, disabled: false, click: () => { composing = true; } };
  const query = (selector: string) => {
    if (selector === ".LogInModal, #header-secondary .item-logIn") return loggedIn ? [] : [visible];
    if (selector === "button.IndexPage-newDiscussion") return [start];
    if (selector.includes(".ComposerBody-header input")) return composing ? [title] : [];
    if (selector.includes("textarea.TextEditor-editor")) return composing ? [content] : [];
    if (selector.includes(".TextEditor-controls .item-submit")) return composing ? [button] : [];
    if (selector.endsWith(".TagLabel-name"))
      return choosing ? [] : selected.map((textContent) => ({ ...visible, textContent }));
    if (selector.endsWith(".DiscussionComposer-changeTags:not(.disabled)"))
      return [{ ...visible, click: () => { choosing = true; } }];
    if (selector.includes(".TagSelectionModal-form-submit"))
      return [{ ...visible, click: () => { choosing = false; } }];
    const matched = draft.tags.find(({ id }) => selector.endsWith(`[data-index="${id}"]`));
    return matched && choosing ? [{
      ...visible,
      classList: { contains: () => selected.includes(matched.name) },
      querySelector: () => ({ textContent: matched.name }),
      click: () => selected.push(matched.name),
    }] : [];
  };
  const window = { get top() { return this; } };
  const run = (action: "inspect" | "fill" | "click") => runInNewContext(vde51PageScript(action, draft), {
    window, location: new URL("https://51vde.com/"), document: { querySelectorAll: query },
    Event, setTimeout, getComputedStyle: () => ({ visibility: "visible" }),
    __name: (fn: unknown) => fn,
  });
  assert.equal((await run("inspect")).status, "login_required");
  loggedIn = true;
  assert.equal((await run("inspect")).status, "ready");
  assert.equal((await run("fill")).status, "ready");
  assert.equal(title.value, draft.title);
  assert.equal(content.value, draft.content);
  assert.deepEqual(selected, ["书籍", "夸克网盘"]);
  assert.equal(clicks, 0);
  assert.equal((await run("click")).status, "ready");
  assert.equal(clicks, 1);
  title.value = "用户草稿";
  assert.equal((await run("fill")).status, "unavailable");
  assert.equal((await run("click")).status, "unavailable");
  assert.equal(title.value, "用户草稿");
  assert.equal(clicks, 1);
});

test("王牌分享只关联最终批量投稿，按实际接收数量登记", async () => {
  const platform = distributionPlatform("wpfx");
  const items = [{ ...first, title: "资料｜第一份", description: "简介\n第二行" }, second];
  const text = wpfxBatchData(items);
  assert.equal(distributionBatchSize(platform), 20);
  assert.equal(distributionBatchSize(platform, 41), 40);
  assert.deepEqual(platform.supportedProviders, ["quark"]);
  assert.equal(text, `资料 第一份 | ${first.link} | 简介 第二行\n${second.title} | ${second.link}`);
  const form = new FormData();
  form.append("batch_data", text);
  form.append("skip_duplicates", "0");
  const request = {
    method: "POST",
    url: "https://wpfx.net/submit.html",
    postData: await new Response(form).text(),
  };
  assert.equal(matchesChannelRequest(platform, request, items), first.link);
  assert.equal(matchesChannelRequest(platform, { ...request, url: "https://wpfx.net/pages/submit.php" }, items), first.link);
  assert.equal(matchesChannelRequest(platform, { ...request, url: "https://wpfx.net/pages/check_link.php" }, items), undefined);
  assert.equal(matchesChannelRequest(platform, { ...request, url: "https://example.com/submit.html" }, items), undefined);
  assert.equal(matchesChannelRequest(platform, request, [first]), undefined);
  assert.equal(channelReceipt(platform.id, 200, '{"succesS":true,"count":2}', 2).status, "uncertain");
  assert.equal(channelReceipt(platform.id, 200, '{"success":true,"count":2}', 2).status, "accepted");
  assert.equal(channelReceipt(platform.id, 200, '{"success":true,"count":1}', 2).status, "uncertain");
  assert.equal(channelReceipt(platform.id, 200, '{"success":true}', 2).status, "uncertain");
  assert.equal(channelReceipt(platform.id, 500, "", 2).status, "uncertain");
});

test("Free4Share 只关联本条完整投稿，凭官网投稿编号登记成功", async () => {
  const item = { ...first, description: " 已保存的资源简介。 " };
  const platform = distributionPlatform("free4share");
  const fields = channelFields(platform.id, "", [item]);
  const payload = {
    action: "SUBMIT_REVIEW",
    title: first.title,
    description: "已保存的资源简介。",
    tags: [first.category],
    coverAction: "KEEP",
    links: [{
      url: "https://pan.quark.cn/s/abc123",
      accessCode: first.code,
      cloudDriveProviderId: 2,
    }],
  };
  const request = async (data = payload) => {
    const form = new FormData();
    form.append("payload", new Blob([JSON.stringify(data)], { type: "application/json" }));
    return {
      url: "https://www.free4share.com/api/submissions",
      method: "POST",
      postData: await new Response(form).text(),
    };
  };
  assert.equal(fields.description, payload.description);
  assert.equal(fields.link, payload.links[0].url);
  assert.equal(channelFields(platform.id, "", [{ ...item, category: "未分类" }]).category, "其他");
  assert.equal(matchesChannelRequest(platform, await request(), [item]), item.link);
  assert.equal(matchesChannelRequest(platform, await request({ ...payload, action: "SAVE_DRAFT" }), [item]), undefined);
  assert.equal(matchesChannelRequest(platform, await request({ ...payload, description: "改动过的简介" }), [item]), undefined);
  assert.equal(matchesChannelRequest(platform, await request({ ...payload, links: [...payload.links, ...payload.links] }), [item]), undefined);
  assert.equal(matchesChannelRequest(platform, await request({ ...payload, coverAction: "REPLACE" }), [item]), undefined);
  assert.equal(matchesChannelRequest(platform, { ...await request(), url: "https://example.org/api/submissions" }, [item]), undefined);
  const receipt = channelReceipt(platform.id, 201, '{"code":0,"data":{"groupId":102,"moderationState":"PENDING_REVIEW"}}');
  assert.equal(receipt.status, "accepted");
  assert.equal(receipt.receipt, "102");
  assert.equal(channelReceipt(platform.id, 200, '{"code":0,"data":{"groupId":102,"moderationState":"DRAFT"}}').status, "uncertain");
  assert.equal(channelReceipt(platform.id, 200, '{"code":0,"data":{}}').status, "uncertain");
});

for (const platformId of ["dashengpan", "yubaipan"] as const) {
  const platform = distributionPlatform(platformId);
  test(`${platform.name}只关联官网最终上传请求，并按原链接登记逐条回执`, () => {
    const items = [first, second];
    const urls = ["https://pan.quark.cn/s/abc123", second.link];
    const links = items.map(({ link }) => link);
    const rows = [{ url: urls[0], pwd: "abcd" }, { url: urls[1], pwd: "" }];
    assert.equal(distributionBatchSize(platform, 501), 500);
    assert.equal(channelFields(platform.id, "", items).link, `${urls[0]},abcd\n${urls[1]}`);
    const request = {
      url: "https://fc-resource-node-api.krzb.net/api/v1/pan/submitResource?t=1",
      method: "POST",
      postData: JSON.stringify({ data: rows }),
    };
    assert.equal(matchesChannelRequest(platform, request, items), first.link);
    assert.equal(matchesChannelRequest(platform, { ...request, method: "OPTIONS" }, items), undefined);
    assert.equal(matchesChannelRequest(platform, { ...request, url: request.url.replace("fc-resource-node-api.krzb.net", platform.host) }, items), undefined);
    assert.equal(matchesChannelRequest(platform, { ...request, postData: JSON.stringify({ data: [{ ...rows[0], pwd: "" }, rows[1]] }) }, items), undefined);
    const receipt = (code: number, messages: unknown) =>
      channelReceipt(platform.id, 200, JSON.stringify({ code, data: messages }), 2, links);
    assert.deepEqual(receipt(0, ["上传成功", "上传失败"]).results?.map(({ link, status }) => [link, status]), [
      [first.link, "accepted"],
      [second.link, "rejected"],
    ]);
    assert.equal(receipt(0, ["上传成功"]).status, "uncertain");
    assert.equal(receipt(-1, ["上传成功", "上传成功"]).status, "uncertain");
    assert.equal(receipt(0, ["上传成功", "等待上传"]).results?.[1].status, "uncertain");
    assert.deepEqual(receipt(0, [null, ""]).results?.map(({ status, message }) => [status, message]), [
      ["accepted", "上传成功"],
      ["accepted", "上传成功"],
    ]);
    assert.equal(receipt(0, ["上传成功", { message: "上传失败" }]).results?.[1].status, "uncertain");
    assert.equal(receipt(-1, [null, null]).status, "uncertain");
    assert.equal(channelReceipt(platform.id, 502, "").status, "uncertain");
    assert.equal(channelReceipt(platform.id, 200, '{"code":-1,"message":"请先登录"}').status, "login_required");
  });

  test(`${platform.name}发出请求前保存断点，接口回执不可读时读取官网结果`, async () => {
    const order: string[] = [];
    const debug = Object.assign(new EventEmitter(), {
      attach() {},
      detach() {},
      isAttached: () => true,
      async sendCommand(command: string) {
        if (command === "Fetch.continueRequest") {
          order.push("sent");
          debug.emit("message", {}, "Network.responseReceived", { requestId: "post", response: { status: 200 } });
          debug.emit("message", {}, "Network.loadingFinished", { requestId: "post" });
        }
        if (command === "Network.getResponseBody")
          throw new Error("No resource with given identifier found");
      },
    });
    const window = Object.assign(new EventEmitter(), {
      webContents: {
        debugger: debug,
        async executeJavaScript(script: string) {
          if (script.startsWith("(function parsedUploadPage") && script.includes(')("receipt",')) {
            order.push("read-result");
            return { status: "ready", messages: ["上传成功"] };
          }
          if (script.startsWith("(function parsedUploadPage")) {
            order.push("upload");
            debug.emit("message", {}, "Fetch.requestPaused", {
              requestId: "fetch",
              networkId: "post",
              request: {
                method: "POST",
                url: "https://fc-resource-node-api.krzb.net/api/v1/pan/submitResource",
                postData: JSON.stringify({ data: [{ url: second.link, pwd: "" }] }),
              },
            });
          } else if (script.includes(')("click",')) {
            order.push("parse");
          } else {
            order.push("fill");
          }
          return { status: "ready" };
        },
      },
      isDestroyed: () => false,
    });
    const result = await submitChannelForm(
      window as unknown as BrowserWindow,
      platform,
      second.link,
      [second],
      async () => { order.push("checkpoint"); },
      new AbortController().signal,
      () => assert.fail("官网常规上传无需预先等待人工操作"),
      () => {},
    );
    assert.deepEqual(order, ["fill", "parse", "upload", "checkpoint", "sent", "read-result"]);
    assert.equal(result.results?.[0].status, "accepted");
  });
}

test("97 盘搜仅关联原批请求，并读取对应链接的逐条回执", () => {
  const platform = distributionPlatform("pansoo97");
  const body = (links: string[]) =>
    JSON.stringify({ urls: links.map((url) => ({ url })) });
  const request = {
    url: "https://pansoo.net/api/submit_resources",
    method: "POST",
    postData: body([first.link, second.link]),
  };
  assert.equal(
    matchesChannelRequest(platform, request, [first, second]),
    first.link,
  );
  assert.equal(
    matchesChannelRequest(
      platform,
      { ...request, postData: body([first.link]) },
      [first, second],
    ),
    undefined,
  );
  assert.equal(
    matchesChannelRequest(
      platform,
      { ...request, url: "https://example.com/api/submit_resources" },
      [first, second],
    ),
    undefined,
  );
  const parsed = channelReceipt(
    platform.id,
    200,
    JSON.stringify({
      total_submitted: 3,
      initial_results: [
        { url: first.link, status: "accepted" },
        { url: second.link, status: "invalid_url" },
        { url: "https://pan.quark.cn/s/xyz789", status: "unknown" },
      ],
    }),
  );
  assert.equal(parsed.status, "per_link");
  assert.deepEqual(
    parsed.results?.map(({ link, status }) => [link, status]),
    [
      [first.link, "accepted"],
      [second.link, "rejected"],
    ],
  );
  assert.equal(
    channelReceipt(platform.id, 200, '{"accepted_for_processing":2}').status,
    "uncertain",
  );
});

test("投稿成功提示只从各自的官网投稿页读取", () => {
  const channels = [
    ["iwangpan", "资源提交成功，后台正在处理中..."],
    ["melost", "资源提交成功，后台正在处理中..."],
    ["hunhepan", "提交成功，请耐心等待"],
  ] as const;
  for (const [id, message] of channels) {
    const read = (url: string, text: string, value: string) =>
      runInNewContext(channelPageReceiptStateScript(id)!, {
        location: new URL(url),
        document: {
          body: { innerText: text },
          querySelector: () => ({ value }),
        },
      });
    const page = distributionPlatform(id).submitUrl;
    const accepted = read(page, `提交资源\n${message}\n`, "");
    assert.equal(accepted.message, message);
    assert.equal(accepted.formCleared, true);
    assert.equal(read(page, message, first.link).formCleared, false);
    assert.equal(read(page, "正在提交资源，请稍候...", "").message, "");
    assert.equal(read("https://example.com/submit", message, "").message, "");
    assert.equal(read(new URL("/docs", page).href, message, "").message, "");
  }
});

test("影盘社只认自己官网的完整批次，区分接收、登录和未知回执", () => {
  const platform = distributionPlatform("melost");
  const items = [first, second];
  const request = {
    method: "POST",
    url: "https://www.melost.cn/v1/task/import_disk",
    postData: JSON.stringify({ text: items.map(({ link }) => link).join("\n") }),
  };
  assert.equal(matchesChannelRequest(platform, request, items), first.link);
  assert.equal(matchesChannelRequest(platform, request, [first]), undefined);
  assert.equal(matchesChannelRequest(platform, request, [second, first]), undefined);
  assert.equal(matchesChannelRequest(platform, {
    ...request, url: request.url.replace("www.melost.cn", "www.iwangpan.cc"),
  }, items), undefined);
  assert.deepEqual(channelReceipt(platform.id, 200, '{"code":200,"data":{"task_id":"batch"}}'), {
    status: "accepted",
    message: "平台已接受本批提交，等待后台处理；不代表已收录。",
    receipt: "batch",
  });
  assert.equal(channelReceipt(platform.id, 200, '{"code":403,"msg":"请先登录"}').notAccepted, true);
  assert.equal(channelReceipt(platform.id, 200, '{"code":403,"msg":"请完成人机验证"}').status, "verification_required");
  assert.equal(channelReceipt(platform.id, 200, '{"code":429}').status, "rate_limited");
  assert.equal(channelReceipt(platform.id, 200, '{"task_id":"batch"}').status, "uncertain");
  assert.equal(channelReceipt(platform.id, 503, "").status, "uncertain");
});

test("混合盘识别真实投稿请求，忽略查询和改动过的链接", () => {
  const platform = distributionPlatform("hunhepan");
  const request = {
    url: "https://hunhepan.com/api/raw-disk/share-text",
    method: "POST",
    postData: JSON.stringify({ text: [first.link, second.link].join("\n") }),
  };
  assert.equal(
    matchesChannelRequest(platform, request, [first, second]),
    first.link,
  );
  assert.equal(
    matchesChannelRequest(platform, request, [second, first]),
    undefined,
  );
  assert.equal(
    matchesChannelRequest(
      platform,
      {
        ...request,
        url: "https://hunhepan.com/api/disk-task/check",
      },
      [first, second],
    ),
    undefined,
  );
  assert.equal(
    channelReceipt(platform.id, 200, '{"code":200}').status,
    "uncertain",
  );
  assert.equal(
    channelReceipt(platform.id, 200, '{"code":429}').status,
    "rate_limited",
  );
});

test("混合盘试投优先使用可投稿的分享，分发时跳过已知单文件", async () => {
  const platformId = "hunhepan";
  const submissions: string[] = [];
  const f = await fixture(
    {},
    {
      distributionSessions: {
        async open() {},
        isOpen: () => false,
        async inspect() {
          return {
            status: "ready",
            message: "就绪",
            checkedAt: new Date().toISOString(),
          };
        },
        async submit(id, links, beforeSubmit) {
          assert.equal(id, platformId);
          await beforeSubmit();
          submissions.push(links);
          return {
            status: "accepted",
            message: "提交成功，请耐心等待",
            receipt: "",
          };
        },
      },
    },
  );
  const waitForIdle = async () => {
    for (let i = 0; i < 150 && f.app.distribution.isBusy; i++) await delay(10);
    assert.equal(f.app.distribution.isBusy, false);
  };
  const progress = () =>
    f.app.distribution
      .overview()
      .platforms.find(({ platform }) => platform.id === platformId)!;
  try {
    for (const [suffix, files] of [
      ["file", [{ isDirectory: false }]],
      ["folder", [{ isDirectory: true }]],
      ["legacy", []],
    ] as const) {
      const { copyId } = await f.add(false, {
        title: suffix,
        sourceText: `https://pan.quark.cn/s/source-${suffix}`,
      });
      f.app.db.run(
        `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,files=?,
         verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
        f.provider.uid,
        f.provider.uid,
        suffix,
        `https://pan.quark.cn/s/${suffix}`,
        JSON.stringify(files),
        copyId,
      );
    }
    f.app.distribution.prepare(platformId);
    await waitForIdle();
    f.app.db.run(
      "UPDATE distribution_tasks SET created_at='2026-01-01' WHERE platform_id=? AND title='file'",
      platformId,
    );
    f.app.db.run(
      "UPDATE distribution_tasks SET created_at='2026-01-02' WHERE platform_id=? AND title='folder'",
      platformId,
    );
    f.app.distribution.trial(platformId);
    await waitForIdle();
    assert.deepEqual(submissions, ["https://pan.quark.cn/s/folder"]);

    f.app.distribution.start(platformId);
    await waitForIdle();
    assert.deepEqual(submissions, [
      "https://pan.quark.cn/s/folder",
      "https://pan.quark.cn/s/legacy",
    ]);
    assert.equal(progress().skipped, 1);
    assert.equal(progress().delivered, 2);
  } finally {
    f.app.distribution.pause(platformId);
    await waitForIdle();
    await f.cleanup();
  }
});

test("爱网盘保留 800 条尝试记录，按确认接收计算限额并遵守官网限额回执", async () => {
  const platformId = "iwangpan";
  const attempts: string[] = [];
  const f = await fixture(
    {},
    {
      distributionSessions: {
        async open() {},
        isOpen: () => false,
        async inspect() {
          return {
            status: "ready",
            message: "就绪",
            checkedAt: new Date().toISOString(),
          };
        },
        async submit(id, link, beforeSubmit) {
          assert.equal(id, platformId);
          await beforeSubmit();
          attempts.push(link);
          return attempts.length === 1
            ? { status: "accepted", message: "官网已接收", receipt: "" }
            : channelReceipt(
                platformId,
                200,
                '{"code":429,"msg":"每日分享额度已用完"}',
              );
        },
      },
    },
  );
  const waitForIdle = async () => {
    for (let i = 0; i < 150 && f.app.distribution.isBusy; i++) await delay(10);
    assert.equal(f.app.distribution.isBusy, false);
  };
  const progress = () =>
    f.app.distribution
      .overview()
      .platforms.find(({ platform }) => platform.id === platformId)!;
  try {
    for (const suffix of ["uncertain", "next", "remaining"]) {
      const { copyId } = await f.add(false, {
        title: suffix,
        sourceText: `https://pan.quark.cn/s/source-${suffix}`,
      });
      f.app.db.run(
        `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
        verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
        f.provider.uid,
        f.provider.uid,
        suffix,
        `https://pan.quark.cn/s/${suffix}`,
        copyId,
      );
    }
    f.app.distribution.prepare(platformId);
    await waitForIdle();
    const prior = f.app.db.get<{ id: string }>(
      "SELECT id FROM distribution_tasks WHERE platform_id=? AND title='uncertain'",
      platformId,
    )!;
    f.app.db.run(
      "UPDATE distribution_tasks SET status='uncertain' WHERE id=?",
      prior.id,
    );
    f.app.db.run(
      `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<800)
      INSERT INTO distribution_attempts(id,platform_id,task_id,sent_at)
      SELECT 'attempt-'||n,?,?,? FROM seq`,
      platformId,
      prior.id,
      new Date().toISOString(),
    );
    assert.equal(progress().submittedToday, 800);
    f.app.distribution.configureRun(platformId, {
      headed: false,
      maxLinks: 1,
      wait: { minSeconds: 0, maxSeconds: 0 },
    });
    f.app.distribution.start(platformId);
    await waitForIdle();
    assert.deepEqual(
      new Set(attempts),
      new Set([
        "https://pan.quark.cn/s/next",
        "https://pan.quark.cn/s/remaining",
      ]),
    );
    assert.equal(progress().submittedToday, 802);
    assert.equal(progress().delivered, 1);
    assert.equal(progress().uncertain, 1);
    assert.equal(progress().pending, 1);
    assert.equal(progress().run.state, "paused");
    assert.match(progress().run.message, /每日分享额度已用完/);

    f.app.db.run(
      `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<799)
      INSERT INTO distribution_tasks(id,platform_id,share_record_id,resource_id,copy_id,title,provider,share_key,share_url,share_version,status,created_at,updated_at,accepted_at)
      SELECT 'known-'||n,platform_id,'known:'||n,resource_id,copy_id,title,provider,'known-'||n,share_url,share_version,'submitted',created_at,updated_at,accepted_at
      FROM distribution_tasks CROSS JOIN seq WHERE platform_id=? AND status='submitted'`,
      platformId,
    );
    f.app.distribution.start(platformId);
    await waitForIdle();
    assert.equal(progress().delivered, 800);
    assert.equal(attempts.length, 2);
    assert.match(progress().run.message, /盘序按官网已确认接收/);
  } finally {
    f.app.distribution.pause(platformId);
    await waitForIdle();
    await f.cleanup();
  }
});

test(
  "爱网盘等到本批出现新的成功提示并清空表单后即登记提交",
  { timeout: 5000 },
  async () => {
    const platform = distributionPlatform("iwangpan");
    const message = "资源提交成功，后台正在处理中...";
    const observations = [
      { message, formCleared: false }, // 上一批的提示在点击前仍可见。
      { message, formCleared: true },
      { message: "", formCleared: false },
      { message, formCleared: false },
      { message, formCleared: true },
    ];
    let reads = 0;
    let checkpoint = false;
    const debuggerPort = Object.assign(new EventEmitter(), {
      attach() {},
      detach() {},
      isAttached: () => true,
      async sendCommand(command: string) {
        if (command === "Network.getResponseBody")
          return { body: "unrecognized" };
      },
    });
    const window = Object.assign(new EventEmitter(), {
      webContents: {
        debugger: debuggerPort,
        async executeJavaScript(script: string) {
          if (script === channelPageReceiptStateScript("iwangpan"))
            return observations[reads++];
          if (script.includes(')("click",')) {
            assert.equal(checkpoint, true);
            debuggerPort.emit("message", {}, "Network.requestWillBeSent", {
              requestId: "posted",
              request: {
                url: "https://www.iwangpan.cc/v1/task/import_disk",
                method: "POST",
                postData: JSON.stringify({ text: first.link }),
              },
            });
            debuggerPort.emit("message", {}, "Network.responseReceived", {
              requestId: "posted",
              response: { status: 200 },
            });
            debuggerPort.emit("message", {}, "Network.loadingFinished", {
              requestId: "posted",
            });
          }
          return { status: "ready" };
        },
      },
      isDestroyed: () => false,
    });
    const result = await submitChannelForm(
      window as unknown as BrowserWindow,
      platform,
      first.link,
      [first],
      async () => {
        checkpoint = true;
      },
      new AbortController().signal,
      () => assert.fail("成功提示无需进入人工验证"),
      () => {},
    );
    assert.equal(reads, observations.length);
    assert.deepEqual(result, { status: "accepted", message, receipt: "" });
  },
);

test("97 盘搜同一官网表单容纳 2000 条，写入完整回执并留下下一批", async () => {
  const platform = distributionPlatform("pansoo97");
  const batchSize = 2000;
  let submittedRequests = 0;
  assert.equal(distributionBatchSize(platform), batchSize);
  assert.equal(
    distributionBatchSize(distributionPlatform("esoua"), Infinity),
    100,
  );

  const f = await fixture(
    {},
    {
      distributionSessions: {
        async open() {},
        isOpen: () => false,
        async inspect() {
          return {
            status: "ready",
            message: "投稿表单已就绪",
            checkedAt: new Date().toISOString(),
          };
        },
        async submit(
          platformId,
          text,
          beforeSubmit,
          signal,
          onWaiting,
          headed,
          items = [],
        ) {
          assert.equal(platformId, platform.id);
          assert.equal(headed, true);
          assert.equal(items.length, batchSize);
          assert.equal(text.split("\n").length, batchSize);
          const urls = items.map(({ link }) => ({ url: link }));
          const requestBody = JSON.stringify({ urls });
          const responseBody = JSON.stringify({
            initial_results: urls.map(({ url }) => ({
              url,
              status: "accepted",
            })),
          });
          assert.ok(Buffer.byteLength(requestBody) > 256_000);
          assert.ok(Buffer.byteLength(responseBody) > 256_000);
          const debug = Object.assign(new EventEmitter(), {
            attach() {},
            detach() {},
            isAttached: () => true,
            async sendCommand(
              command: string,
              options?: Record<string, number>,
            ) {
              if (command === "Network.enable") {
                assert.ok(
                  options!.maxPostDataSize >= Buffer.byteLength(requestBody),
                );
                assert.ok(
                  options!.maxResourceBufferSize >=
                    Buffer.byteLength(responseBody),
                );
              }
              if (command === "Fetch.continueRequest") {
                submittedRequests++;
                debug.emit("message", {}, "Network.responseReceived", {
                  requestId: "post",
                  response: { status: 200 },
                });
                debug.emit("message", {}, "Network.loadingFinished", {
                  requestId: "post",
                });
              }
              if (command === "Network.getResponseBody")
                return { body: responseBody };
            },
          });
          const window = Object.assign(new EventEmitter(), {
            webContents: {
              debugger: debug,
              async executeJavaScript(script: string) {
                assert.ok(script.includes(JSON.stringify(text)));
                return { status: "ready" };
              },
            },
            show() {},
            focus() {},
            isDestroyed: () => false,
          });
          return submitChannelForm(
            window as unknown as BrowserWindow,
            platform,
            text,
            items,
            beforeSubmit,
            signal,
            () => {
              onWaiting?.();
              debug.emit("message", {}, "Fetch.requestPaused", {
                requestId: "paused",
                networkId: "post",
                request: {
                  url: "https://pansoo.net/api/submit_resources",
                  method: "POST",
                  postData: requestBody,
                },
              });
            },
            () => {},
          );
        },
      },
    },
  );
  async function untilIdle() {
    const deadline = Date.now() + 10_000;
    while (f.app.distribution.isBusy && Date.now() < deadline) await delay(20);
    assert.equal(f.app.distribution.isBusy, false);
  }
  const progress = () =>
    f.app.distribution
      .overview()
      .platforms.find((item) => item.platform.id === platform.id)!;
  try {
    const sequence =
      "WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<=?)";
    f.app.db.run(
      `${sequence}
      INSERT INTO resources (id,title,source_url,source_key,provider,category,tags,summary,created_at,updated_at)
      SELECT 'bulk-resource-'||n,'资源'||n,'https://pan.quark.cn/s/source-'||n,'source-'||n,
             'quark','其他','[]','',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP FROM seq`,
      batchSize,
    );
    f.app.db.run(
      `${sequence}
      INSERT INTO copies (id,resource_id,account_id,directory,status,owner_uid,verified_at,share_id,share_url,share_owner_uid,share_verified_at,created_at,updated_at)
      SELECT 'bulk-copy-'||n,'bulk-resource-'||n,?,'/测试','ready',?,CURRENT_TIMESTAMP,'bulk-share-'||n,
             'https://pan.quark.cn/s/bulk-'||?||n,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP FROM seq`,
      batchSize,
      f.account.id,
      f.provider.uid,
      "x".repeat(125),
      f.provider.uid,
    );
    f.app.distribution.prepare(platform.id);
    await untilIdle();
    assert.equal(progress().pending, batchSize + 1);
    const settings = { headed: true, maxLinks: batchSize, wait: null };
    assert.deepEqual(
      f.app.distribution.configureRun(platform.id, settings),
      settings,
    );
    assert.throws(
      () =>
        f.app.distribution.configureRun(platform.id, {
          ...settings,
          maxLinks: batchSize + 1,
        }),
      /最多提交 2000 条/,
    );
    f.app.distribution.start(platform.id);
    await untilIdle();
    assert.equal(submittedRequests, 1);
    assert.equal(progress().delivered, batchSize);
    assert.equal(progress().pending, 1);
    assert.equal(progress().run.state, "waiting_next_batch");
    const [batch] = f.app.distribution.batches(platform.id, 1).items;
    assert.equal(batch.status, "submitted");
    assert.equal(batch.count, batchSize);
  } finally {
    f.app.distribution.pause(platform.id);
    await untilIdle();
    await f.cleanup();
  }
});

test("3Q 单条表单拆开链接和提取码，无法关联批量或替换过的链接", () => {
  const platform = distributionPlatform("qqq");
  assert.equal(distributionBatchSize(platform), 1);
  const fields = channelFields(platform.id, first.link, [first]);
  assert.deepEqual(fields, {
    link: "https://pan.quark.cn/s/abc123",
    title: first.title,
    code: "abcd",
    pan: "quark",
    category: "书籍",
  });
  const request = {
    url: platform.submitUrl,
    method: "POST",
    postData: `--form\r\nContent-Disposition: form-data; name="download_url"\r\n\r\n${fields.link}\r\n--form--\r\n`,
  };
  assert.equal(matchesChannelRequest(platform, request, [first]), first.link);
  assert.equal(
    matchesChannelRequest(platform, request, [first, second]),
    undefined,
  );
  assert.equal(
    matchesChannelRequest(
      platform,
      { ...request, postData: request.postData.replace("abc123", "def456") },
      [first],
    ),
    undefined,
  );
  assert.equal(
    channelReceipt("qqq", 200, '<script>let status = "投稿成功";</script>')
      .status,
    "uncertain",
  );
});

test("3Q 批量表单关联完整投稿，只有明确的全批成功回执才计数", () => {
  const platform = distributionPlatform("qqq");
  const items = [first, { ...second, category: first.category }];
  assert.equal(channelForm("qqq", 2)?.link, "#batch_content");
  assert.equal(channelForm("qqq", 1, "batch")?.link, "#batch_content");
  assert.equal(channelForm("qqq", 2, "single")?.link, "#download_url");
  const expected =
    "第一份资源，https://pan.quark.cn/s/abc123，abcd\n第二份资源，https://pan.quark.cn/s/def456";
  assert.equal(channelFields("qqq", "", items).link, expected);
  const request = (content: string) => ({
    url: platform.submitUrl,
    method: "POST",
    postData: new URLSearchParams({
      submit_type: "batch",
      batch_category_id: "5",
      batch_content: content,
    }).toString(),
  });
  assert.equal(
    matchesChannelRequest(
      platform,
      request(expected.replace("\n", "\r\n")),
      items,
    ),
    first.link,
  );
  assert.equal(
    matchesChannelRequest(platform, request(expected.split("\n")[0]), items),
    undefined,
  );
  assert.equal(
    matchesChannelRequest(
      platform,
      request(expected.split("\n")[0]),
      [first],
      "batch",
    ),
    first.link,
  );
  assert.equal(
    matchesChannelRequest(
      platform,
      request(expected.replace("abcd", "zzzz")),
      items,
    ),
    undefined,
  );
  for (const [html, result] of [
    [
      '<div class="alert alert-success">批量投稿成功！共提交2条</div>',
      "accepted",
    ],
    [
      '<div class="alert alert-success">批量投稿成功！共提交3条</div>',
      "uncertain",
    ],
    [
      '<div class="alert alert-success">批量投稿成功！共提交2条，成功1条</div>',
      "uncertain",
    ],
    [
      '<div class="alert alert-success">成功投稿 <strong>2</strong> 条</div>',
      "accepted",
    ],
    ['<div class="alert alert-success">批量投稿成功</div>', "uncertain"],
    [
      '<div class="alert alert-success">成功投稿 1 条，失败 1 条</div>',
      "uncertain",
    ],
    [
      "<script>const html = '<div class=\"alert-success\">成功投稿 2 条</div>';</script>",
      "uncertain",
    ],
  ])
    assert.equal(channelReceipt("qqq", 200, html, 2).status, result);
});

test("3Q 批量请求先记录提交断点，官网导航打断点击脚本后仍读取回执", async () => {
  const platform = distributionPlatform("qqq");
  const items = [first, { ...second, category: first.category }];
  const order: string[] = [];
  const request = {
    method: "POST",
    url: platform.submitUrl,
    postData: new URLSearchParams({
      submit_type: "batch",
      batch_category_id: "5",
      batch_content: channelFields("qqq", "", items).link,
    }).toString(),
  };
  const debug = Object.assign(new EventEmitter(), {
    attach() {},
    detach() {},
    isAttached: () => true,
    async sendCommand(command: string, params?: { accept?: boolean }) {
      if (command === "Page.handleJavaScriptDialog" && params?.accept) {
        order.push("confirmed");
        debug.emit("message", {}, "Fetch.requestPaused", {
          request,
          requestId: "fetch",
          networkId: "post",
        });
      }
      if (command === "Fetch.continueRequest") {
        order.push("sent");
        await delay(10);
        debug.emit("message", {}, "Network.responseReceived", {
          requestId: "post",
          response: { status: 200 },
        });
        debug.emit("message", {}, "Network.loadingFinished", {
          requestId: "post",
        });
      }
      if (command === "Network.getResponseBody")
        throw new Error("No resource with given identifier found");
    },
  });
  const window = Object.assign(new EventEmitter(), {
    webContents: {
      debugger: debug,
      getURL: () => platform.submitUrl,
      async executeJavaScript(script: string) {
        if (script.includes(".alert-success")) {
          order.push("read-feedback");
          return '<div class="alert alert-success">成功投稿 2 条</div>';
        }
        if (script.includes(')("click",')) {
          order.push("clicked");
          debug.emit("message", {}, "Page.javascriptDialogOpening", {
            url: platform.submitUrl,
            type: "confirm",
            message: "确认提交投稿吗？请确保分享内容中不含任何广告。",
          });
          throw new Error("Execution context was destroyed by navigation");
        }
        return { status: "ready" };
      },
    },
    isDestroyed: () => false,
  });
  const result = await submitChannelForm(
    window as unknown as BrowserWindow,
    platform,
    "",
    items,
    async () => {
      order.push("checkpoint");
    },
    new AbortController().signal,
    () => assert.fail("常规投稿确认框无需人工验证"),
    () => {},
  );
  assert.deepEqual(order, [
    "clicked",
    "confirmed",
    "checkpoint",
    "sent",
    "read-feedback",
  ]);
  assert.equal(result.status, "accepted");
});

test("3Q 分类映射覆盖当前资源库分类，细分使用明确标签和标题", () => {
  assert.deepEqual(
    Object.fromEntries(
      defaultResourceCategories.map((category) => [
        category,
        qqqCategory(category),
      ]),
    ),
    {
      影视: "其他",
      学习与考试: "教育",
      图书文献: "书籍",
      音乐音频: "音乐",
      "AI 与自动化": "其他",
      技术开发: "其他",
      软件与办公: "软件",
      求职与运营: "文档",
      创作素材: "素材",
      游戏与互动: "游戏",
      键盘皮肤: "素材",
      生活兴趣: "其他",
      擦边: "其他",
      数据档案: "文档",
      其他: "其他",
      待分类: "其他",
    },
  );
  for (const category of qqqCategories)
    assert.equal(qqqCategory(category), category);
  for (const [category, title, tags, expected] of [
    ["影视", "某部影视资源", '["影片"]', "电影"],
    ["影视资源", "某剧全 20 集", "[]", "剧集"],
    ["影视", "同一系列", '["电影","电视剧"]', "其他"],
    ["AI 与自动化", "生成模型实战教程", "[]", "教育"],
    ["AI 与自动化", "工具合集", '["客户端"]', "软件"],
    ["技术开发", "示例工程", '["源代码"]', "源码"],
    ["求职与运营", "实战训练营", "[]", "教育"],
    ["生活兴趣", "家庭园艺", '["电子书"]', "书籍"],
    ["", "示例电影", '["电影"]', "其他"],
    ["未分类", "实例教程", "malformed", "其他"],
    ["自定义分类", "一份资源", "[]", "其他"],
  ])
    assert.equal(qqqCategory(category, title, tags), expected);
});

test("3Q 单条和批量表单都选择映射后的官网分类", () => {
  class Input {
    #value = "";
    maxLength = -1;
    get value() {
      return this.#value;
    }
    set value(value: string) {
      this.#value = value;
    }
    getClientRects() {
      return [1];
    }
    dispatchEvent() {}
  }
  class Select extends Input {
    options = [
      { label: "请选择分类", value: "0" },
      { label: "书籍", value: "17" },
      { label: "软件", value: "19" },
      { label: "教育", value: "21" },
      { label: "其他", value: "42" },
    ];
    override get value() {
      return super.value;
    }
    override set value(value: string) {
      super.value = value;
    }
  }
  for (const [mode, category, expected] of [
    ["single", "书籍", "17"],
    ["single", "图书文献", "17"],
    ["batch", "图书文献", "17"],
    ["batch", "学习与考试", "21"],
    ["batch", "未分类", "42"],
    ["single", "效率办公", "19"],
  ] as const) {
    const select = new Select();
    const form = {
      querySelector: (selector: string) =>
        ({
          "#category_id": select,
          "#batch_category_id": select,
          "#title": new Input(),
          "#extract_code": new Input(),
          'button[type="submit"]': {
            textContent: mode === "batch" ? "批量提交投稿" : "提交投稿",
          },
        })[selector],
    };
    const link = Object.assign(new Input(), { closest: () => form });
    const items =
      mode === "batch"
        ? [
            { ...first, category },
            { ...second, category },
          ]
        : [{ ...first, category }];
    const definition = channelForm("qqq", items.length, mode)!;
    const fields = channelFields("qqq", first.link, items, mode);
    const result = runInNewContext(
      channelPageScript("fill", definition, "qqq.wiki", fields),
      {
        location: new URL("https://qqq.wiki/contribute.php"),
        document: {
          body: { innerText: "投稿" },
          querySelectorAll: () => [link],
        },
        HTMLInputElement: Input,
        HTMLSelectElement: Select,
        HTMLTextAreaElement: class {},
        getComputedStyle: () => ({ visibility: "visible" }),
        Event,
        __name: (value: unknown) => value,
      },
    );
    assert.equal(result.status, "ready");
    assert.equal(select.value, expected);
  }
});

test("盘搜索每次仅请求一条，先写检查点再登记官网资源 ID", async () => {
  let checkpoint = false;
  const receipt = await submitPansearch(
    first,
    async () => {
      checkpoint = true;
    },
    new AbortController().signal,
    async (url, request) => {
      assert.equal(checkpoint, true);
      assert.equal(url, "https://www.pansousuo.com/api/submit");
      assert.equal(request?.method, "POST");
      assert.deepEqual(JSON.parse(String(request?.body)), {
        title: first.title,
        share_url: "https://pan.quark.cn/s/abc123",
        pan: "quark",
        access_code: "abcd",
      });
      return Response.json({ ok: true, id: 42, existed: true });
    },
  );
  assert.equal(receipt.status, "accepted");
  assert.equal(receipt.receipt, "42");
  assert.equal(channelReceipt("pansearch", 429, "{}").status, "rate_limited");
});

test("3Q 从已入库标签区分电影和剧集，批次只使用同一个官网分类", async () => {
  const submitted: string[][] = [];
  const windowModes: boolean[] = [];
  const f = await fixture(
    {},
    {
      distributionSessions: {
        async open() {},
        isOpen: () => false,
        async inspect() {
          return {
            status: "ready",
            message: "投稿表单已就绪",
            checkedAt: new Date().toISOString(),
          };
        },
        async submit(
          platformId,
          text,
          beforeSubmit,
          _signal,
          _onWaiting,
          headed,
          items,
        ) {
          assert.equal(platformId, "qqq");
          windowModes.push(!!headed);
          assert.equal(items?.length, 2);
          assert.equal(text.split("\n").length, 2);
          await beforeSubmit();
          submitted.push(items!.map(({ category }) => category));
          return { status: "accepted", message: "官网已接收", receipt: "" };
        },
      },
    },
  );
  const untilIdle = async () => {
    for (let i = 0; i < 150 && f.app.distribution.isBusy; i++) await delay(10);
    assert.equal(f.app.distribution.isBusy, false);
  };
  const progress = () =>
    f.app.distribution
      .overview()
      .platforms.find(({ platform }) => platform.id === "qqq")!;
  try {
    const resources = [
      { category: "影视", tags: ["电影"] },
      { category: "影视", tags: ["剧集"] },
      { category: "影视", tags: ["影片"] },
      { category: "影视", tags: ["电视剧"] },
      { category: "图书文献", tags: [] },
      { category: "图书文献", tags: [] },
      { category: "未分类", tags: [] },
      { category: "其他", tags: [] },
    ];
    for (const [index, item] of resources.entries()) {
      const created = await f.add(false, {
        title: `第${index + 1}份资源`,
        category: item.category,
        tags: item.tags,
        sourceText: `https://pan.quark.cn/s/source-${index}`,
      });
      f.app.db.run(
        `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
         verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
        f.provider.uid,
        f.provider.uid,
        `share-${index}`,
        `https://pan.quark.cn/s/qqqfixture${index}`,
        created.copyId,
      );
    }
    f.app.distribution.prepare("qqq");
    await untilIdle();
    for (const index of resources.keys()) {
      f.app.db.run(
        "UPDATE distribution_tasks SET created_at=? WHERE platform_id='qqq' AND title=?",
        `2020-01-01T00:00:0${index}.000Z`,
        `第${index + 1}份资源`,
      );
    }
    assert.equal(progress().pending, 8);
    const settings = { maxLinks: 2, wait: { minSeconds: 0, maxSeconds: 0 } };
    assert.equal(
      f.app.distribution.configureRun("qqq", { ...settings, headed: false })
        .headed,
      false,
    );
    f.app.distribution.start("qqq", { maxBatches: 1 });
    await untilIdle();
    assert.deepEqual(submitted, [["电影", "电影"]]);
    assert.equal(progress().pending, 6);
    assert.equal(progress().delivered, 2);
    assert.equal(
      f.app.distribution.configureRun("qqq", { ...settings, headed: true })
        .headed,
      true,
    );
    f.app.distribution.start("qqq", { maxBatches: 3 });
    await untilIdle();
    assert.deepEqual(windowModes, [false, true, true, true]);
    assert.deepEqual(submitted, [
      ["电影", "电影"],
      ["剧集", "剧集"],
      ["书籍", "书籍"],
      ["其他", "其他"],
    ]);
    assert.equal(progress().delivered, 8);
  } finally {
    f.app.distribution.pause("qqq");
    await untilIdle();
    await f.cleanup();
  }
});
