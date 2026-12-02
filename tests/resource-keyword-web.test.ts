import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setImmediate } from "node:timers/promises";

const electronFixture = `
import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
export const app = new EventEmitter();
const profiles = new Map();
export const session = {
  fromPartition(name) {
    if (!profiles.has(name)) profiles.set(name, {
      name, setPermissionRequestHandler() {}, on() {}
    });
    return profiles.get(name);
  }
};
export class BrowserWindow extends EventEmitter {
  static created = [];
  static holdTable = false;
  static waitingForTable = false;
  static holdLoad = false;
  static requireLogin = false;
  constructor(options) {
    super();
    this.profile = options.webPreferences.session;
    this.visible = options.show;
    this.url = "";
    this.destroyed = false;
    this.webContents = new EventEmitter();
    Object.assign(this.webContents, {
      getURL: () => this.url,
      setWindowOpenHandler: () => {},
      stop: () => this.releaseTable?.(["候选词"]),
      executeJavaScript: async script => {
        if (script.includes("/share/list")) return {errno:0,list:[{fs_id:1,server_filename:"目录资料.pdf",isdir:0,size:120}]};
        if (script.includes("SHARE_UK")) return {kind:"ready",shareId:"100",uk:"200",title:"分享资料"};
        if (script.includes("table.list-table")) {
          if (BrowserWindow.holdTable) {
            BrowserWindow.waitingForTable = true;
            return new Promise(resolve => { this.releaseTable = resolve; });
          }
          const link = { innerText: "候选词", getClientRects: () => [1] };
          const rows = [
            { cells: [{ innerText: "关键词" }] },
            { cells: [{ getClientRects: () => [1], querySelectorAll: () => [link] }] },
          ];
          const document = {
            querySelector: () => ({ value: this.searchEcho }),
            querySelectorAll: () => [{ rows }],
          };
          const words = runInNewContext(script, { document });
          return words && Array.from(words);
        }
        if (script.includes("button.click()")) {
          const input = { value: "", dispatchEvent() {} };
          const button = {
            textContent: "搜索",
            click: () => {
              this.searchEcho = input.value.replaceAll("《", "").replaceAll("》", "");
              this.url = "https://www.5118.com/seo/newwords/fixture/";
            },
          };
          const form = { querySelector: () => input, querySelectorAll: () => [button] };
          return runInNewContext(script, { document: { querySelector: () => form }, Event });
        }
        if (script.includes("form.seo-search-box")) return true;
        throw new Error("未识别的页面操作");
      }
    });
    BrowserWindow.created.push(this);
  }
  async loadURL(url) {
    this.url = BrowserWindow.requireLogin && url === "https://ci.5118.com/"
      ? "https://account.5118.com/signin"
      : url;
    this.loads = (this.loads || 0) + 1;
    queueMicrotask(() => this.webContents.emit("dom-ready"));
    if (BrowserWindow.holdLoad) return new Promise(() => {});
  }
  show() { this.visible = true; }
  hide() { this.visible = false; this.emit("hide"); }
  focus() {}
  isVisible() { return this.visible; }
  isDestroyed() { return this.destroyed; }
  isMinimized() { return false; }
  restore() {}
  destroy() { this.destroyed = true; this.emit("closed"); }
  close() {
    let prevented = false;
    this.emit("close", {preventDefault: () => { prevented = true; }});
    if (!prevented) this.destroy();
  }
}
`;

test("5118检索、检查和打开官网复用账号管理的会话，后台窗口用完释放", async () => {
  const folder = await mkdtemp(join(tmpdir(), "panxu-keyword-browser-"));
  const output = join(folder, "session.mjs");
  try {
    await build({
      stdin: {
        contents: `export {createResourceKeywordWeb} from ${JSON.stringify(resolve("desktop/resource-keyword-web.ts"))}; export {createBaiduShareReader} from ${JSON.stringify(resolve("desktop/baidu-share-reader.ts"))}; export {AppError} from ${JSON.stringify(resolve("core/errors.ts"))}; export {BrowserWindow, session} from "electron";`,
        resolveDir: process.cwd(),
      },
      outfile: output,
      bundle: true,
      platform: "node",
      format: "esm",
      plugins: [
        {
          name: "isolated-electron",
          setup(build) {
            build.onResolve({ filter: /^electron$/ }, () => ({
              path: "electron",
              namespace: "fixture",
            }));
            build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
              contents: electronFixture,
              loader: "js",
            }));
          },
        },
      ],
    });
    const { createResourceKeywordWeb, createBaiduShareReader, BrowserWindow, AppError, session } =
      await import(pathToFileURL(output).href);
    const firstAccount = { id: "web_first", status: "connected" };
    const secondAccount = { id: "web_second", status: "connected" };
    let managed: (typeof firstAccount)[] = [];
    let verified = true;
    const loginRequests: string[] = [];
    const accountUses: string[] = [];
    const profileFor = (account: { id: string }) =>
      session.fromPartition(`persist:environment-${account.id}`);
    const browser = createResourceKeywordWeb(() => ({
      list: async (provider: string) => {
        assert.equal(provider, "5118");
        return managed;
      },
      use: async (id: string, provider: string, action: (account: unknown) => unknown) => {
        assert.equal(provider, "5118");
        accountUses.push(id);
        if (!verified) throw new AppError("WEBSITE_LOGIN_REQUIRED", "请登录 5118");
        return action(managed.find((account) => account.id === id));
      },
      login: async (id: string) => { loginRequests.push(id); },
    }), profileFor);
    const signal = new AbortController().signal;
    await assert.rejects(browser.check(signal), { code: "KEYWORD_5118_LOGIN_REQUIRED" });
    assert.equal(BrowserWindow.created.length, 0);
    managed = [firstAccount, secondAccount];
    verified = false;
    await assert.rejects(browser.read("资料", signal), { code: "WEBSITE_LOGIN_REQUIRED" });
    assert.equal(BrowserWindow.created.length, 0);
    await browser.open();
    assert.deepEqual(loginRequests, [firstAccount.id]);
    verified = true;
    await browser.check(signal);
    const background = BrowserWindow.created[0];
    assert.equal(background.destroyed, true);
    assert.equal(background.profile, profileFor(firstAccount));
    assert.equal(browser.isOpen(), false);
    await browser.open();
    const first = BrowserWindow.created[1];
    await browser.read("资料", signal);
    await browser.read("练习", signal);
    assert.deepEqual(
      await browser.read("《从万米高空降临》", AbortSignal.timeout(2_000)),
      ["候选词"],
    );
    assert.equal(BrowserWindow.created.length, 2);
    assert.equal(first.profile, background.profile);
    assert.equal(first.destroyed, false);
    assert.equal(browser.isOpen(), true);
    BrowserWindow.requireLogin = true;
    await assert.rejects(browser.check(signal), {
      code: "KEYWORD_5118_LOGIN_REQUIRED",
    });
    BrowserWindow.requireLogin = false;
    await browser.check(signal);
    assert.equal(BrowserWindow.created.length, 2);
    BrowserWindow.holdTable = true;
    const controller = new AbortController();
    const reading = browser.read("取消操作", controller.signal);
    await setImmediate();
    assert.equal(BrowserWindow.waitingForTable, true);
    await assert.rejects(browser.check(signal), {
      code: "KEYWORD_BROWSER_BUSY",
    });
    controller.abort();
    await assert.rejects(reading, { name: "AbortError" });
    assert.equal(first.destroyed, false);
    BrowserWindow.holdTable = false;
    await browser.read("恢复检索", signal);
    first.close();
    assert.equal(first.destroyed, true);
    assert.equal(browser.isOpen(), false);
    managed = [{ ...firstAccount, status: "disconnected" }, secondAccount];
    await browser.check(signal);
    assert.equal(BrowserWindow.created.length, 3);
    assert.equal(BrowserWindow.created[2].profile, profileFor(secondAccount));
    assert.equal(accountUses.at(-1), secondAccount.id);
    browser.close();
    assert.ok(
      BrowserWindow.created.every(
        (window: { destroyed: boolean }) => window.destroyed,
      ),
    );
    const reader = createBaiduShareReader(() => "second");
    BrowserWindow.holdLoad = true;
    const source = {
      provider: "baidu",
      shareKey: "1fixture",
      code: "abcd",
      url: "https://pan.baidu.com/s/1fixture",
    };
    const share = await reader.inspect(source, "0", 1);
    assert.equal(share.files[0].name, "目录资料.pdf");
    const page = BrowserWindow.created.at(-1);
    assert.equal(
      page.loads,
      1,
      "目录读取从DOM就绪后继续，无需等待整页资源加载",
    );
    await reader.open(source);
    await reader.open(source);
    await reader.inspect(source, "0", 1);
    assert.equal(page.loads, 1, "打开官方分享和再次读取不重复加载页面");
    reader.close(true);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
