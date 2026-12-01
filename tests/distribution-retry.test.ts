import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { distributionReceipt } from "../desktop/distribution-page";
import {
  pikasooPageScript,
  pikasooReceipt,
  type PikasooFormCheck,
} from "../desktop/pikasoo-distribution-page";
import { yisoPageScript } from "../desktop/yiso-distribution-page";
import { distributionBatchSize, distributionPlatform } from "../shared/distribution";
import { fixture } from "./helpers";

test("皮卡搜索单批最多 200 条，并保留较小的自定义批次", () => {
  const platform = distributionPlatform("pikasoo");
  assert.equal(distributionBatchSize(platform), 200);
  assert.equal(distributionBatchSize(platform, 201), 200);
  assert.equal(distributionBatchSize(platform, 50), 50);
});

test("仅平台服务器错误进入自动重试，验证码和未知结果各用原流程", () => {
  assert.equal(
    distributionReceipt(502, "<h1>Bad Gateway</h1>").status,
    "server_error",
  );
  assert.equal(pikasooReceipt(503, "").status, "server_error");
  assert.equal(
    pikasooReceipt(200, '{"code":-1,"msg":"服务器异常，请稍后再试"}').status,
    "server_error",
  );
  assert.equal(
    pikasooReceipt(200, '{"code":-403}').status,
    "verification_required",
  );
  assert.equal(pikasooReceipt(0, "").status, "uncertain");
  assert.equal(pikasooReceipt(200, '{"code":0}').status, "accepted");
});

test("皮卡搜索填入链接后由用户点击官网按钮，回执后锁住当前表单", () => {
  const link = "https://pan.quark.cn/s/testShare";
  let visible = true;
  let notice: { id: string; style: Record<string, string> } | null = null;
  let submissionClicks = 0;
  const geometry = () => ({ width: visible ? 100 : 0, height: 20 });
  class Links {
    private text = "";
    readOnly = false;
    get value() {
      return this.text;
    }
    set value(value: string) {
      this.text = value;
    }
    getBoundingClientRect = geometry;
    dispatchEvent() {}
    focus() {}
  }
  const links = new Links();
  const captcha = { value: "", getBoundingClientRect: geometry, focus() {} };
  const image = { complete: true, naturalWidth: 100 };
  const button = {
    textContent: "立即提交",
    getBoundingClientRect: geometry,
    disabled: true,
    inert: true,
    before: (element: NonNullable<typeof notice>) => {
      notice = element;
    },
    click: () => {
      submissionClicks++;
    },
  };
  const fields: Record<string, unknown> = {
    "#share-feedback-content": links,
    "#share-feedback-captcha": captcha,
    "#captcha-img": image,
    "#submit-share-feedback": button,
  };
  const run = (action: "check" | "fill" | "lock"): PikasooFormCheck | null =>
    runInNewContext(pikasooPageScript(action, link), {
      document: {
        querySelector: (selector: string) => fields[selector],
        getElementById: () => notice,
        createElement: () => ({ id: "", style: {} }),
      },
      HTMLTextAreaElement: Links,
      Event,
      location: { protocol: "https:", hostname: "pikasoo.top" },
      getComputedStyle: () => ({ visibility: "visible" }),
      __name: (fn: unknown) => fn,
    });

  assert.equal(run("check")?.status, "needs_form");
  run("fill");
  assert.equal(links.value, link);
  assert.equal(links.readOnly, true);
  assert.equal(button.disabled, false);
  assert.equal(button.inert, false);
  assert.equal(run("check")?.status, "ready");
  assert.equal(submissionClicks, 0);
  run("lock");
  assert.equal(button.inert, true);
  visible = false;
  assert.equal(run("check")?.status, "needs_form");
  visible = true;
  notice = null;
  links.value = "";
  assert.equal(run("check")?.status, "needs_form");
  links.value = "https://pan.quark.cn/s/anotherShare";
  assert.equal(run("check")?.status, "invalid");
  assert.equal(submissionClicks, 0);
});

test("易搜逐条失败卡片区分服务器异常和网络超时", () => {
  const link = "https://pan.quark.cn/s/expectedShare";
  const parseFailure = (message: string) => {
    const input = { value: "", disabled: false };
    const button = {
      textContent: "提交收录",
      classList: { contains: () => false },
    };
    const rect = { width: 100, height: 20 };
    Object.assign(input, { getBoundingClientRect: () => rect });
    Object.assign(button, { getBoundingClientRect: () => rect });
    const entry = {
      querySelector: (selector: string) => ({
        textContent: selector === ".text-danger.small" ? message : link,
      }),
    };
    const card = {
      querySelector: () => ({
        classList: { contains: (name: string) => name === "bg-danger" },
      }),
      querySelectorAll: () => [entry],
    };
    return runInNewContext(yisoPageScript("result", link), {
      document: {
        body: { innerText: "" },
        querySelector: (selector: string) =>
          selector === "textarea#subId" ? input : button,
        querySelectorAll: (selector: string) =>
          selector === ".card" ? [card] : [],
      },
      location: {
        protocol: "https:",
        hostname: "yiso.fun",
        pathname: "/submit",
      },
      getComputedStyle: () => ({ visibility: "visible" }),
      __name: (fn: unknown) => fn,
    }).status;
  };
  assert.equal(parseFailure("服务器异常，请稍后再试"), "server_error");
  assert.equal(parseFailure("网络请求超时"), "uncertain");
});

test("易搜同一次官网提交逐条匹配成功、失败和未完成的链接", () => {
  const links = ["good", "bad", "pending"].map(
    (key) => `https://pan.quark.cn/s/${key}`,
  );
  const rectangle = () => ({ width: 100, height: 20 });
  const input = {
    value: links.join("\n"),
    disabled: true,
    getBoundingClientRect: rectangle,
  };
  const button = {
    textContent: "正在处理",
    disabled: true,
    classList: { contains: () => true },
    getBoundingClientRect: rectangle,
  };
  function card(color: string, link: string) {
    return {
      querySelector: () => ({
        classList: { contains: (name: string) => name === color },
      }),
      querySelectorAll: () => [
        {
          querySelector: (name: string) => ({
            textContent:
              name === ".text-danger.small" ? "服务器异常，请稍后再试" : link,
          }),
        },
      ],
    };
  }
  const result = runInNewContext(yisoPageScript("result", links.join("\n")), {
    document: {
      body: { innerText: "" },
      querySelector: (selector: string) =>
        selector === "textarea#subId" ? input : button,
      querySelectorAll: (selector: string) =>
        selector === ".card"
          ? [
              card("bg-success", links[0]),
              card("bg-danger", links[1]),
              card("bg-success", "unrelated"),
            ]
          : [],
    },
    location: { protocol: "https:", hostname: "yiso.fun", pathname: "/submit" },
    getComputedStyle: () => ({ visibility: "visible" }),
    __name: (fn: unknown) => fn,
  });
  assert.equal(result.status, "per_link");
  assert.equal(result.processing, true);
  assert.deepEqual(
    Array.from(result.results, ({ link, status }) => [link, status]),
    [
      [links[0], "accepted"],
      [links[1], "server_error"],
    ],
  );
});

test("平台设置控制易搜的官网单批条数，混合回执只重试服务器错误项", async () => {
  const attempts: { links: string[]; at: number; observe?: boolean }[] = [];
  const observationModes: (boolean | undefined)[] = [];
  const f = await fixture(
    {},
    {
      distributionSessions: {
        async open() {},
        isOpen: () => false,
        async inspect(_platform, observe) {
          observationModes.push(observe);
          return {
            status: "ready",
            message: "官网就绪",
            checkedAt: new Date().toISOString(),
          };
        },
        async submit(
          platformId,
          text,
          beforeSubmit,
          _signal,
          _onWaiting,
          observe,
          items,
        ) {
          assert.equal(platformId, "yiso");
          assert.ok(items?.every(({ code }) => code === ""), "易搜投稿资料不包含提取码");
          await beforeSubmit();
          const links = text.split("\n");
          attempts.push({
            links: links.map((link) => link.split("/").at(-1)!),
            at: performance.now(),
            observe,
          });
          if (links.length === 1)
            return { status: "accepted", message: "已接收", receipt: "" };
          return {
            status: "per_link",
            message: "逐条回执",
            receipt: "",
            results: [
              { link: links[0], status: "accepted", message: "已接收" },
              ...(attempts.length === 1
                ? [
                    {
                      link: links[1],
                      status: "server_error" as const,
                      message: "服务器异常",
                    },
                  ]
                : []),
            ],
          };
        },
      },
    },
  );
  const waitForIdle = async (timeout: number) => {
    const deadline = Date.now() + timeout;
    while (f.app.distribution.isBusy && Date.now() < deadline) await wait(20);
    assert.equal(f.app.distribution.isBusy, false);
  };
  try {
    let embeddedCopyId = "";
    let encryptedCopyId = "";
    for (const title of [
      "limitedFirst",
      "limitedSecond",
      "limitedThird",
      "limitedFourth",
      "embeddedProtected",
      "encryptedProtected",
    ]) {
      const { copyId } = await f.add(false, {
        title,
        sourceText: `https://pan.quark.cn/s/source-${title}`,
      });
      const base = `https://pan.quark.cn/s/${title}`;
      const shareUrl = title === "embeddedProtected" ? `${base}?pwd=abcd` : base;
      if (title === "embeddedProtected") embeddedCopyId = copyId;
      if (title === "encryptedProtected") {
        encryptedCopyId = copyId;
        await f.app.secrets.set(`share:${copyId}`, "xy89");
      } else if (title !== "embeddedProtected")
        await f.app.secrets.set(`share:${copyId}`, "", { preserveEmpty: true });
      f.app.db.run(
        "UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?",
        f.provider.uid,
        f.provider.uid,
        title,
        shareUrl,
        copyId,
      );
    }
    const settings = {
      headed: false,
      maxLinks: 2,
      wait: { minSeconds: 1, maxSeconds: 1 },
    };
    assert.deepEqual(
      await f.app.invoke("distribution.configureRun", {
        platformId: "yiso",
        settings,
      }),
      settings,
    );
    await assert.rejects(
      () =>
        f.app.invoke("distribution.configureRun", {
          platformId: "yiso",
          settings: { ...settings, wait: { minSeconds: 2, maxSeconds: 1 } },
        }),
      /最短等待/,
    );
    const platform = (id: string) =>
      f.app.distribution
        .overview()
        .platforms.find((item) => item.platform.id === id)!;
    assert.deepEqual(platform("yiso").settings, settings);
    assert.equal(platform("pansearch").settings.maxLinks, null);
    assert.equal(platform("pikasoo").settings.headed, true);

    f.app.distribution.prepare("yiso");
    await waitForIdle(2000);
    assert.equal(platform("yiso").skipped, 2);
    assert.equal(platform("yiso").total, 4);
    for (const [index, title] of [
      "limitedFirst",
      "limitedSecond",
      "limitedThird",
      "limitedFourth",
    ].entries()) {
      f.app.db.run(
        "UPDATE distribution_tasks SET created_at=? WHERE title=?",
        `2000-01-0${index + 1}`,
        title,
      );
    }
    f.app.distribution.start("yiso");
    await waitForIdle(10_000);
    assert.deepEqual(
      attempts.map(({ links }) => links),
      [
        ["limitedFirst", "limitedSecond"],
        ["limitedSecond"],
        ["limitedThird", "limitedFourth"],
      ],
    );
    assert.ok(attempts.every(({ observe }) => observe === false));
    assert.deepEqual(observationModes, [false, false]);
    for (const index of [1, 2]) {
      const delay = attempts[index].at - attempts[index - 1].at;
      assert.ok(delay >= 995 && delay < 2500, `等待间隔为 ${delay} 毫秒`);
    }
    assert.equal(platform("yiso").delivered, 3);
    assert.equal(platform("yiso").pending, 0);
    assert.equal(platform("yiso").uncertain, 1);
    assert.equal(platform("yiso").run.state, "completed");
    assert.equal(
      f.app.db.get<{ share_url: string }>("SELECT share_url FROM copies WHERE id=?", embeddedCopyId)?.share_url,
      "https://pan.quark.cn/s/embeddedProtected?pwd=abcd",
    );
    assert.equal(await f.app.secrets.get(`share:${encryptedCopyId}`), "xy89");
    const history = f.app.distribution.batches("yiso", 1).items;
    assert.deepEqual(
      history.map(({ status, count }) => [status, count]),
      [
        ["uncertain", 2],
        ["submitted", 1],
        ["partial", 2],
      ],
    );
  } finally {
    f.app.distribution.pause("yiso");
    await waitForIdle(2000);
    await f.cleanup();
  }
});

test("易搜跳过待核对记录和同资源链接，当前链接异常后继续下一条", async () => {
  const sent: string[] = [];
  const f = await fixture(
    {},
    {
      distributionSessions: {
        async open() {},
        isOpen: () => false,
        async inspect() {
          return {
            status: "ready",
            message: "官网就绪",
            checkedAt: new Date().toISOString(),
          };
        },
        async submit(_platform, text, beforeSubmit) {
          await beforeSubmit();
          const link = text.split("/").at(-1)!;
          sent.push(link);
          if (link === "timedOut") throw new Error("官网连接中断");
          return { status: "accepted", message: "已提交", receipt: "received" };
        },
      },
    },
  );
  const platform = () =>
    f.app.distribution
      .overview()
      .platforms.find((item) => item.platform.id === "yiso")!;
  const task = (title: string) =>
    f.app.db.get<{ id: string; status: string }>(
      "SELECT id,status FROM distribution_tasks WHERE platform_id='yiso' AND title=?",
      title,
    )!;
  const waitForIdle = async (timeout: number) => {
    const deadline = Date.now() + timeout;
    while (f.app.distribution.isBusy && Date.now() < deadline) await wait(20);
    assert.equal(f.app.distribution.isBusy, false);
  };
  try {
    const resources = await Promise.all(
      [
        "oldUnknown",
        "oldVariant",
        "timedOut",
        "timedOutVariant",
        "nextLink",
      ].map(async (title) => {
        const { copyId, resourceId } = await f.add(false, {
          title,
          sourceText: `https://pan.quark.cn/s/source-${title}`,
        });
        await f.app.secrets.set(`share:${copyId}`, "", { preserveEmpty: true });
        f.app.db.run(
          "UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?",
          f.provider.uid,
          f.provider.uid,
          title,
          `https://pan.quark.cn/s/${title}`,
          copyId,
        );
        return { title, copyId, resourceId };
      }),
    );
    f.app.distribution.prepare("yiso");
    await waitForIdle(2000);
    for (const [index, resource] of resources.entries()) {
      f.app.db.run(
        "UPDATE distribution_tasks SET created_at=? WHERE platform_id='yiso' AND id=?",
        `2000-01-0${index + 1}`,
        task(resource.title).id,
      );
    }
    for (const [original, variant] of [
      [resources[0], resources[1]],
      [resources[2], resources[3]],
    ]) {
      f.app.db.run(
        "INSERT INTO distribution_task_sources VALUES('yiso',?,?,?,?,NULL,0)",
        `copy:historical-${variant.copyId}`,
        task(variant.title).id,
        original.resourceId,
        original.copyId,
      );
    }
    f.app.db.run(
      "UPDATE distribution_tasks SET status='uncertain' WHERE id=?",
      task("oldUnknown").id,
    );
    f.app.distribution.prepare("yiso");
    await waitForIdle(2000);
    assert.equal(platform().run.state, "ready");
    assert.equal(platform().pending, 3);
    assert.deepEqual(sent, []);

    f.app.distribution.start("yiso");
    await waitForIdle(14_000);
    assert.deepEqual(sent, ["timedOut", "nextLink"]);
    assert.equal(task("oldUnknown").status, "uncertain");
    assert.equal(task("oldVariant").status, "ready");
    assert.equal(task("timedOut").status, "uncertain");
    assert.equal(task("timedOutVariant").status, "ready");
    assert.equal(task("nextLink").status, "submitted");
    assert.equal(platform().run.state, "completed");
    assert.equal(platform().pending, 0);
    assert.equal(platform().uncertain, 2);
  } finally {
    f.app.distribution.pause("yiso");
    await waitForIdle(2000);
    await f.cleanup();
  }
});

test(
  "同一链接服务器报错最多重试两次，失败后继续下一条",
  { timeout: 18_000 },
  async () => {
    const attempts: Array<{ text: string; at: number }> = [];
    const first = "https://pan.quark.cn/s/firstServerError";
    const second = "https://pan.quark.cn/s/laterLink";
    const f = await fixture(
      {},
      {
        distributionSessions: {
          open: async () => {},
          isOpen: () => false,
          inspect: async () => ({
            status: "ready",
            message: "就绪",
            checkedAt: new Date().toISOString(),
          }),
          async submit(_platform, text, beforeSubmit) {
            await beforeSubmit();
            attempts.push({ text, at: performance.now() });
            return text === second
              ? { status: "accepted", message: "已提交", receipt: "next" }
              : { status: "server_error", message: "服务器异常", receipt: "" };
          },
        },
      },
    );
    const until = async (predicate: () => boolean, timeout: number) => {
      const deadline = Date.now() + timeout;
      while (!predicate() && Date.now() < deadline) await wait(20);
      assert.ok(predicate(), "未达到预期的分发状态");
    };
    try {
      for (const [title, link] of [
        ["first", first],
        ["second", second],
      ]) {
        const { copyId } = await f.add(false, {
          title,
          sourceText: `https://pan.quark.cn/s/source-${title}`,
        });
        await f.app.secrets.set(`share:${copyId}`, "", { preserveEmpty: true });
        f.app.db.run(
          `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
         verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
          f.provider.uid,
          f.provider.uid,
          title,
          link,
          copyId,
        );
      }
      f.app.distribution.prepare("yiso");
      await until(() => !f.app.distribution.isBusy, 1500);
      f.app.db.run(
        "UPDATE distribution_tasks SET created_at='2000-01-01' WHERE title='first'",
      );

      f.app.distribution.start("yiso");
      await until(
        () =>
          f.app.db.get<{ status: string }>(
            "SELECT status FROM distribution_tasks WHERE title='second'",
          )?.status === "submitted",
        13_000,
      );
      assert.deepEqual(
        attempts.map(({ text }) => text),
        [first, first, first, second],
      );
      for (const index of [1, 2]) {
        const elapsed = attempts[index].at - attempts[index - 1].at;
        assert.ok(
          elapsed >= 995 && elapsed < 3600,
          `重试间隔超出范围：${elapsed} ms`,
        );
      }
      const failed = f.app.db.get<{ status: string; message: string }>(
        "SELECT status,message FROM distribution_tasks WHERE title='first'",
      )!;
      assert.equal(failed.status, "failed");
      assert.match(failed.message, /已重试 2 次/);
      assert.equal(
        f.app.db.get<{ n: number }>(
          "SELECT COUNT(*) n FROM distribution_attempts",
        )?.n,
        4,
      );
    } finally {
      f.app.distribution.pause("yiso");
      await until(() => !f.app.distribution.isBusy, 1500);
      await f.cleanup();
    }
  },
);
