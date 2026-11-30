import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { distributionPlatform } from "../shared/distribution";
import { channelFields } from "../desktop/distribution-channel-page";

test("官方投稿渠道复用有头窗口", async (t) => {
  const windows: TestWindow[] = [];

  class Button extends EventTarget {
    disabled = false;
    constructor(
      public textContent: string,
      public click: () => void,
    ) {
      super();
    }
    getClientRects() {
      return [1];
    }
    userClick() {
      const event = new Event("click", { cancelable: true });
      Object.defineProperty(event, "isTrusted", { value: true });
      if (!this.disabled && this.dispatchEvent(event)) this.click();
    }
  }
  class Form extends EventTarget {
    button: Button;
    fields = new Map<string, TextArea>();
    constructor(onClick: () => void, label = "提交资源") {
      super();
      this.button = new Button(label, onClick);
    }
    querySelector(selector: string) {
      return this.fields.get(selector) ?? this.button;
    }
  }
  class TextArea extends EventTarget {
    #value = "";
    readOnly = false;
    dataset: Record<string, string> = {};
    constructor(private form: Form | null) {
      super();
    }
    get value() {
      return this.#value;
    }
    set value(value: string) {
      this.#value = value;
    }
    closest() {
      return this.form;
    }
    getClientRects() {
      return [1];
    }
  }
  class TestWindow extends EventEmitter {
    url = "";
    navigations = 0;
    reloads = 0;
    destroyed = false;
    visible: boolean;
    minimized = false;
    focuses = 0;
    receipt = "";
    submitStatuses: number[] = [];
    submissions: string[] = [];
    qqqRequest = "";
    qqqBinding = "";
    qqqDocument?: {
      confirm(message: string): boolean;
      alert(message: string): void;
    };
    qqqNativeDialogs = 0;
    pausedCuppaso = new Map<string, { link: string; status: number }>();
    deniedRequests: string[] = [];
    popup?: (details: { url: string }) => { action: string };
    form = new Form(() => this.submitFromPage());
    text = new TextArea(this.form);
    debug = Object.assign(new EventEmitter(), {
      attach() {},
      detach() {},
      isAttached: () => true,
      sendCommand: async (
        command: string,
        params?: {
          requestId?: string;
          accept?: boolean;
          name?: string;
          source?: string;
          runImmediately?: boolean;
        },
      ) => {
        if (command === "Runtime.enable")
          this.debug.emit("message", {}, "Runtime.executionContextCreated", {
            context: {
              id: 1,
              origin: new URL(this.url).origin,
              auxData: { isDefault: true },
            },
          });
        if (command === "Runtime.addBinding") this.qqqBinding = params!.name!;
        if (command === "Page.addScriptToEvaluateOnNewDocument") {
          assert.equal(params?.runImmediately, true);
          const native = {
            confirm: () => {
              this.show();
              return false;
            },
            alert: () => {
              this.show();
            },
            prompt: () => null,
          };
          this.qqqDocument = Object.assign(native, {
            top: native,
            [this.qqqBinding]: (payload: string) =>
              this.debug.emit("message", {}, "Runtime.bindingCalled", {
                name: this.qqqBinding,
                payload,
                executionContextId: 1,
              }),
          });
          runInNewContext(params!.source!, {
            window: this.qqqDocument,
            location: new URL(this.url),
          });
          return { identifier: "qqq-local-dialogs" };
        }
        if (command === "Runtime.removeBinding") this.qqqBinding = "";
        if (command === "Fetch.failRequest")
          this.deniedRequests.push(params!.requestId!);
        if (
          command === "Page.handleJavaScriptDialog" &&
          params?.accept &&
          this.qqqRequest
        ) {
          this.qqqPost();
        }
        if (command === "Fetch.continueRequest") {
          if (params?.requestId === "qqq-post") {
            const message =
              "批量投稿成功！共提交2条\n当前审核模式：【自动审核】\n资源已自动发布到首页！";
            if (this.qqqBinding && this.qqqDocument) {
              this.qqqDocument.alert(message);
              return;
            }
            this.qqqNativeDialogs++;
            this.show();
            this.debug.emit("message", {}, "Page.javascriptDialogOpening", {
              type: "alert",
              url: this.url,
              message,
            });
            return;
          }
          const request = this.pausedCuppaso.get(params?.requestId ?? "");
          if (request) {
            this.submissions.push(request.link);
            this.debug.emit("message", {}, "Network.responseReceived", {
              requestId: params!.requestId,
              response: { status: request.status },
            });
            if (request.status === 200)
              this.text.value += `\n${request.link}----提交成功!`;
            this.debug.emit("message", {}, "Network.loadingFinished", {
              requestId: params!.requestId,
            });
            return;
          }
          if (this.url.includes("hunhepan.com")) {
            this.receipt = "提交成功，请耐心等待";
            this.text.value = "";
          }
          if (this.url.includes("melost.cn")) {
            this.submissions.push(this.text.value);
            this.receipt = "资源提交成功，后台正在处理中...";
            this.text.value = "";
          }
          this.debug.emit("message", {}, "Network.responseReceived", {
            requestId: "post",
            response: { status: 200 },
          });
          this.debug.emit("message", {}, "Network.loadingFinished", {
            requestId: "post",
          });
        }
        if (command === "Network.getResponseBody") {
          return {
            body: JSON.stringify(
              this.url.includes("autopan.org")
                ? { submission: { id: `autopan-${this.submissions.length}` } }
                : this.url.includes("iwangpan.cc") || this.url.includes("melost.cn")
                  ? { code: 200, msg: "资源提交成功" }
                  : this.url.includes("hunhepan.com")
                    ? { code: 200 }
                    : this.url.includes("cuppaso.com")
                      ? { msg: "提交成功!" }
                      : {
                          initial_results: [
                            { url: this.text.value, status: "accepted" },
                          ],
                        },
            ),
          };
        }
      },
    });
    webContents = Object.assign(new EventEmitter(), {
      debugger: this.debug,
      getURL: () => this.url,
      reload: () => {
        this.reloads++;
        this.loadDocument(this.url);
        this.webContents.emit("did-finish-load");
      },
      setWindowOpenHandler: (handler: TestWindow["popup"]) => {
        this.popup = handler;
      },
      executeJavaScript: async (source: string) => {
        if (this.url === distributionPlatform("qqq").submitUrl) {
          if (this.qqqDocument && source.startsWith("window["))
            return runInNewContext(source, { window: this.qqqDocument });
          if (source.includes(')("lock",')) return { status: "unavailable" };
          if (source.includes(')("click",')) {
            const message = "确认提交投稿吗？请确保分享内容中不含任何广告。";
            if (this.qqqBinding && this.qqqDocument) {
              if (this.qqqDocument.confirm(message)) this.qqqPost();
              return { status: "ready" };
            }
            this.qqqNativeDialogs++;
            this.show();
            this.debug.emit("message", {}, "Page.javascriptDialogOpening", {
              type: "confirm",
              url: this.url,
              message,
            });
            throw new Error("Execution context was destroyed by navigation");
          }
          return { status: "ready", message: "投稿表单已就绪" };
        }
        return runInNewContext(source, {
          location: new URL(this.url),
          document: {
            body: { innerText: `投稿\n${this.receipt}` },
            querySelectorAll: (selector: string) =>
              selector === "button" ? [this.form.button] : [this.text],
            querySelector: () => this.text,
          },
          HTMLTextAreaElement: TextArea,
          HTMLInputElement: class {},
          HTMLSelectElement: class {},
          getComputedStyle: () => ({ visibility: "visible" }),
          Event,
          __name: (value: unknown) => value,
        });
      },
    });
    constructor(options: { show: boolean }) {
      super();
      this.visible = options.show;
      windows.push(this);
    }
    async loadURL(url: string) {
      if (url.includes("autopan.org/#submit") && this.url === url) return;
      this.loadDocument(url);
    }
    loadDocument(url: string) {
      this.url = url;
      this.navigations++;
      this.receipt = "";
      const hunhepan = url.includes("hunhepan.com");
      this.form = new Form(
        () => this.submitFromPage(),
        hunhepan
          ? "提交"
          : url.includes("autopan.org")
            ? "提交分享"
            : url.includes("cuppaso.com")
              ? "提交投稿"
              : "提交资源",
      );
      if (url.includes("autopan.org")) {
        this.form.fields.set("#submission-title", new TextArea(this.form));
        this.form.fields.set("#submission-password", new TextArea(this.form));
      }
      this.text = new TextArea(hunhepan ? null : this.form);
      this.webContents.emit("did-navigate");
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
      this.emit("closed");
    }
    setTitle() {}
    show() {
      this.visible = true;
    }
    showInactive() {
      this.show();
    }
    hide() {
      this.visible = false;
    }
    isVisible() {
      return this.visible;
    }
    isMinimized() {
      return this.minimized;
    }
    restore() {
      this.minimized = false;
      this.show();
    }
    focus() {
      this.focuses++;
    }
    qqqPost() {
      const postData = this.qqqRequest;
      this.qqqRequest = "";
      this.debug.emit("message", {}, "Fetch.requestPaused", {
        requestId: "qqq-post",
        networkId: "qqq-post",
        request: { url: this.url, method: "POST", postData },
      });
    }
    submitFromPage() {
      const requestId = "posted";
      if (this.url.includes("autopan.org")) {
        const url = this.text.value;
        this.submissions.push(url);
        this.debug.emit("message", {}, "Network.requestWillBeSent", {
          requestId,
          request: {
            url: "https://www.autopan.org/api/submissions",
            method: "POST",
            postData: JSON.stringify({ url }),
          },
        });
        this.text.value = "";
        this.debug.emit("message", {}, "Network.responseReceived", {
          requestId,
          response: { status: 201 },
        });
        this.debug.emit("message", {}, "Network.loadingFinished", {
          requestId,
        });
        return;
      }
      if (this.url.includes("cuppaso.com")) {
        const links = this.text.value.split("\n");
        this.text.value = "";
        for (const [index, link] of links.entries()) {
          const id = `cuppaso-${this.navigations}-${index}`;
          const target = new URL("/submit", this.url);
          target.searchParams.set("s", link);
          this.pausedCuppaso.set(id, {
            link,
            status: this.submitStatuses[index] ?? 200,
          });
          this.debug.emit("message", {}, "Fetch.requestPaused", {
            requestId: id,
            networkId: id,
            request: { url: target.href, method: "GET" },
          });
        }
        return;
      }
      if (this.url.includes("melost.cn")) {
        this.debug.emit("message", {}, "Fetch.requestPaused", {
          requestId: "melost-post",
          networkId: "post",
          request: {
            url: "https://www.melost.cn/v1/task/import_disk",
            method: "POST",
            postData: JSON.stringify({ text: this.text.value }),
          },
        });
        return;
      }
      this.debug.emit("message", {}, "Network.requestWillBeSent", {
        requestId,
        request: {
          url: "https://www.iwangpan.cc/v1/task/import_disk",
          method: "POST",
          postData: JSON.stringify({ text: this.text.value }),
        },
      });
      this.debug.emit("message", {}, "Network.responseReceived", {
        requestId,
        response: { status: 200 },
      });
      this.debug.emit("message", {}, "Network.loadingFinished", { requestId });
    }
  }

  const mockElectron = {
    BrowserWindow: TestWindow,
    dialog: {},
    session: {
      fromPartition: () => ({
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
      }),
    },
  };
  const key = Symbol.for("panxu.test.distribution-window-electron");
  const moduleSource = `const electron = globalThis[Symbol.for(${JSON.stringify(Symbol.keyFor(key))})];
    export const {BrowserWindow,dialog,session} = electron;`;
  const mockUrl = `data:text/javascript,${encodeURIComponent(moduleSource)}`;
  Reflect.set(globalThis, key, mockElectron);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        specifier === "electron" &&
        /\/desktop\/(distribution-sessions|pikasoo-distribution-session)\.ts$/.test(
          context.parentURL ?? "",
        )
      )
        return { url: mockUrl, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  try {
    const { createDistributionSessions } =
      await import("../desktop/distribution-sessions");
    const sessions = createDistributionSessions(() => "test-workspace");
    await t.test("玉白盘两次上传共用原窗口，每批分别保存回执", async () => {
      const before = windows.length;
      await sessions.open("yubaipan", "submit");
      const original = windows[before];
      const batches = [
        ["https://pan.quark.cn/s/yu-first", "https://pan.quark.cn/s/yu-second"],
        ["https://pan.quark.cn/s/yu-third"],
      ];
      let index = 0;
      let checkpoints = 0;
      const send = original.debug.sendCommand;
      original.debug.sendCommand = async (command, params) => {
        if (command === "Fetch.continueRequest") {
          assert.equal(checkpoints, index + 1);
          original.debug.emit("message", {}, "Network.responseReceived", {
            requestId: "yu-post", response: { status: 200 },
          });
          original.debug.emit("message", {}, "Network.loadingFinished", { requestId: "yu-post" });
          return;
        }
        if (command === "Network.getResponseBody")
          return { body: JSON.stringify({ code: 0, data: batches[index].map(() => "上传成功") }) };
        return send(command, params);
      };
      original.webContents.executeJavaScript = async (source) => {
        if (source.startsWith("(function parsedUploadPage") && source.includes(')("upload",')) {
          original.debug.emit("message", {}, "Fetch.requestPaused", {
            requestId: "yu-fetch",
            networkId: "yu-post",
            request: {
              url: "https://fc-resource-node-api.krzb.net/api/v1/pan/submitResource",
              method: "POST",
              postData: JSON.stringify({ data: batches[index].map((url) => ({ url, pwd: "" })) }),
            },
          });
        }
        return { status: "ready" };
      };
      for (const links of batches) {
        const result = await sessions.submit(
          "yubaipan",
          links.join("\n"),
          async () => { checkpoints++; },
          new AbortController().signal,
          undefined,
          true,
          links.map((link) => ({
            link, title: "资源", category: "其他", provider: "quark", code: "",
          })),
        );
        assert.deepEqual(result.results?.map(({ link, status }) => [link, status]),
          links.map((link) => [link, "accepted"]));
        assert.equal(windows.length, before + 1);
        assert.equal(original.reloads, index++);
        assert.equal(original.destroyed, false);
        assert.equal(original.visible, true);
      }
      original.destroy();
      windows.splice(before);
    });
    await t.test(
      "Auto Pan 恢复最小化的有头窗口，并在原窗口刷新每批表单",
      async () => {
        const before = windows.length;
        await sessions.open("autopan", "submit");
        const original = windows[before];
        original.minimized = true;
        original.hide();
        assert.equal((await sessions.inspect("autopan", true)).status, "ready");
        assert.equal(original.minimized, false);
        assert.equal(original.visible, true);
        assert.equal(original.focuses, 1);

        let checkpoints = 0;
        const links = ["first", "second", "third", "fourth"].map(
          (suffix) => `https://pan.quark.cn/s/auto-${suffix}`,
        );
        for (const [index, link] of links.entries()) {
          const headed = index < 2;
          const result = await sessions.submit(
            "autopan",
            link,
            async () => {
              checkpoints++;
            },
            new AbortController().signal,
            undefined,
            headed,
            [
              {
                link,
                title: "资源",
                category: "书籍",
                provider: "quark",
                code: "",
              },
            ],
          );
          assert.equal(result.status, "accepted");
          assert.equal(original.visible, headed);
          assert.equal(original.reloads, index);
          assert.equal(windows.length, before + 1);
        }
        assert.equal(checkpoints, 4);
        assert.deepEqual(original.submissions, links);
        assert.equal(original.focuses, 1);
        await sessions.finishRun?.("autopan");
        assert.equal(original.destroyed, true);
        windows.splice(before);
      },
    );
    await t.test(
      "3Q 成功弹窗登记回执，连续批次与后台模式复用同一个官网窗口",
      async () => {
        const before = windows.length;
        await sessions.inspect("qqq", true, "batch");
        const official = windows[before];
        assert.equal(official.visible, true);
        const items = (offset: number) =>
          [1, 2].map((index) => ({
            title: `资源${offset + index}`,
            link: `https://pan.quark.cn/s/batch${offset + index}`,
            category: "书籍",
            provider: "quark",
            code: "",
          }));
        let checkpoints = 0;
        for (const [index, visible] of [true, true, false, false].entries()) {
          const batch = items(index * 2);
          official.qqqRequest = new URLSearchParams({
            submit_type: "batch",
            batch_category_id: "5",
            batch_content: channelFields("qqq", "", batch, "batch").link,
          }).toString();
          const result = await sessions.submit(
            "qqq",
            "",
            async () => {
              checkpoints++;
            },
            new AbortController().signal,
            undefined,
            visible,
            batch,
            "batch",
          );
          assert.equal(result.status, "accepted");
          assert.equal(official.visible, visible);
          assert.equal(official.destroyed, false);
          assert.equal(official.navigations, index + 1);
        }
        assert.equal(checkpoints, 4);
        assert.equal(official.qqqNativeDialogs, 4);
        assert.equal(windows.length, before + 1);
        await sessions.finishRun?.("qqq");
        assert.equal(official.destroyed, true);
        windows.splice(before);
      },
    );
    await t.test(
      "97 盘搜在原窗口保留回执，并在下一批刷新官网表单",
      async () => {
        const platform = distributionPlatform("pansoo97");
        await sessions.open(platform.id, "submit");
        const original = windows[0];

        async function submit(suffix: string) {
          const link = `https://pan.quark.cn/s/${suffix}`;
          let checkpoint = false;
          const receipt = await sessions.submit(
            platform.id,
            link,
            async () => {
              checkpoint = true;
            },
            new AbortController().signal,
            () => {
              assert.equal(windows.length, 1);
              assert.equal(original.text.value, link);
              assert.equal(original.text.readOnly, false);
              original.debug.emit("message", {}, "Fetch.requestPaused", {
                requestId: "paused",
                networkId: "post",
                request: {
                  url: "https://pansoo.net/api/submit_resources",
                  method: "POST",
                  postData: JSON.stringify({ urls: [{ url: link }] }),
                },
              });
            },
            true,
            [
              {
                link,
                title: "资源",
                category: "其他",
                provider: "quark",
                code: "",
              },
            ],
          );
          assert.ok(checkpoint);
          assert.deepEqual(
            receipt.results?.map(({ link, status }) => ({ link, status })),
            [{ link, status: "accepted" }],
          );
          assert.equal(original.form.button.disabled, true);
          assert.equal(
            original.form.dispatchEvent(
              new Event("submit", { cancelable: true }),
            ),
            false,
          );
        }

        await submit("first");
        await sessions.finishRun?.(platform.id);
        await sessions.open(platform.id, "submit");
        assert.equal(original.navigations, 1);
        assert.equal(original.destroyed, false);
        assert.equal(
          (await sessions.inspect(platform.id, true)).status,
          "ready",
        );
        assert.equal(original.navigations, 2);
        await submit("second");
        assert.equal(windows.length, 1);
        assert.equal(original.navigations, 2);
        assert.equal(original.listenerCount("closed"), 1);
        original.destroy();
      },
    );

    for (const id of ["iwangpan", "melost"] as const) {
      const platform = distributionPlatform(id);
      await t.test(
        `${platform.name}检查、登录跳转与两次投稿共用同一个窗口`,
        async () => {
          const before = windows.length;
          assert.equal((await sessions.inspect(platform.id, true)).status, "ready");
          const original = windows[before];
          assert.equal(original.navigations, 1);

          assert.deepEqual(original.popup?.({ url: platform.loginUrl! }), {
            action: "deny",
          });
          assert.equal(original.url, platform.loginUrl);
          assert.equal(
            (await sessions.inspect(platform.id, true)).status,
            "login_required",
          );
          await original.loadURL(new URL("/", platform.submitUrl).href);
          assert.equal((await sessions.inspect(platform.id, true)).status, "ready");
          assert.equal(original.url, platform.submitUrl);
          assert.equal(original.navigations, 4);

          for (const [index, suffix] of ["first", "second"].entries()) {
            const link = `https://pan.quark.cn/s/${suffix}`;
            const receipt = await sessions.submit(
              platform.id,
              link,
              async () => {
                assert.equal(original.text.value, link);
                if (id === "melost")
                  assert.equal(original.submissions.length, index);
              },
              new AbortController().signal,
              () => assert.fail("明确回执无需人工验证"),
              true,
              [
                {
                  link,
                  title: "资源",
                  category: "其他",
                  provider: "quark",
                  code: "",
                },
              ],
            );
            assert.equal(receipt.status, "accepted");
            await sessions.finishRun?.(platform.id);
            const completedNavigationCount: number = original.navigations;
            await sessions.open(platform.id, "submit");
            assert.equal(original.navigations, completedNavigationCount);
            assert.equal(original.form.button.disabled, true);
            assert.equal(original.destroyed, false);
            assert.equal(windows.length, before + 1);
            assert.equal(original.listenerCount("closed"), 1);
          }
          assert.equal(original.navigations, 5);
          if (id === "melost") assert.equal(original.submissions.length, 2);
        },
      );
    }

    await t.test(
      "混合盘手动提交后登记官网提示，两批使用同一个窗口",
      async () => {
        const platform = distributionPlatform("hunhepan");
        const before = windows.length;
        await sessions.open(platform.id, "submit");
        const original = windows[before];
        for (const [index, suffix] of ["first", "second"].entries()) {
          const link = `https://pan.quark.cn/s/${suffix}`;
          let sent = false;
          const result = await sessions.submit(
            platform.id,
            link,
            async () => {
              sent = true;
            },
            new AbortController().signal,
            () => {
              assert.equal(original.text.value, link);
              assert.equal(sent, false);
              original.debug.emit("message", {}, "Fetch.requestPaused", {
                requestId: "paused",
                networkId: "post",
                request: {
                  url: "https://hunhepan.com/api/raw-disk/share-text",
                  method: "POST",
                  postData: JSON.stringify({ text: link }),
                },
              });
            },
            true,
            [
              {
                link,
                title: "资源",
                category: "其他",
                provider: "quark",
                code: "",
              },
            ],
          );
          assert.equal(sent, true);
          assert.equal(result.status, "accepted");
          assert.equal(result.message, "提交成功，请耐心等待");
          assert.equal(original.form.button.disabled, true);
          assert.equal(original.navigations, index + 1);
          assert.equal(windows.length, before + 1);
          assert.equal(original.destroyed, false);
          await sessions.open(platform.id, "submit");
          assert.equal(original.navigations, index + 1);
        }
      },
    );
    await t.test(
      "咔帕搜索自动提交多条，记录限流前后回执并复用原窗口",
      async () => {
        const platform = distributionPlatform("cuppaso");
        const before = windows.length;
        assert.equal(
          (await sessions.inspect(platform.id, true)).status,
          "ready",
        );
        const original = windows[before];
        const links = ["FirstLink", "SecondLink", "ThirdLink", "NextBatch"].map(
          (suffix) => `https://pan.quark.cn/s/${suffix}`,
        );
        const batches = [links.slice(0, 3), links.slice(3)];
        let checkpoints = 0;
        for (const [index, batch] of batches.entries()) {
          original.submitStatuses = index ? [200] : [200, 429, 200];
          const countBefore = original.submissions.length;
          const receipt = await sessions.submit(
            platform.id,
            batch.join("\n"),
            async () => {
              assert.equal(original.submissions.length, countBefore);
              checkpoints++;
            },
            new AbortController().signal,
            () => assert.fail("咔帕搜索自动投稿无需人工提交"),
            true,
            batch.map((link) => ({
              link,
              title: "资源",
              category: "其他",
              provider: "quark",
              code: "",
            })),
          );
          assert.equal(checkpoints, index + 1);
          assert.equal(receipt.status, index ? "per_link" : "rate_limited");
          assert.deepEqual(
            receipt.results?.map(({ status }) => status),
            index ? ["accepted"] : ["accepted", "rate_limited", "accepted"],
          );
          assert.equal(original.navigations, index + 1);
          assert.equal(original.text.readOnly, true);
          assert.equal(original.form.button.disabled, true);
        }
        await sessions.finishRun?.(platform.id);
        assert.equal(original.text.readOnly, true);
        await sessions.finishRun?.(platform.id, { resetOfficialForm: true });
        assert.equal(windows.length, before + 1);
        assert.equal(original.destroyed, false);
        assert.equal(original.navigations, 3);
        assert.equal(original.text.value, "");
        assert.equal(original.text.readOnly, false);
        assert.equal(original.form.button.disabled, false);
        assert.deepEqual(original.submissions, links);
        assert.deepEqual(original.deniedRequests, []);
        original.text.value = "用户正在填写的链接";
        await sessions.finishRun?.(platform.id, { resetOfficialForm: true });
        assert.equal(original.text.value, "用户正在填写的链接");
        assert.equal(original.navigations, 3);
      },
    );
  } finally {
    for (const window of windows) if (!window.destroyed) window.destroy();
    hooks.deregister();
    Reflect.deleteProperty(globalThis, key);
  }
});
