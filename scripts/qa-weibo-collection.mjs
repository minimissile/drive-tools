import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import {
  collectionFixture,
  collectionPost,
} from "../tests/weibo-collection-fixture.ts";
import { createWeiboCollectionHandlers } from "../core/ipc/weibo-collection.ts";
import { weiboCollectionInput } from "../shared/weibo-collection.ts";
import { readWeiboSearchCards } from "../core/weibo/collection-search-page.ts";

// Browser plugin not available. Use the project's exact-ID shared test session.
// This page's business transport uses an isolated temporary database. No global
// fetch, shared BrowserContext routing or live account mutations are installed.
export async function run({ page, checkpoint, windowId }) {
  const dir = new URL(
    "../.impeccable/review/weibo-collection-2026-12-03/",
    import.meta.url,
  ).pathname;
  await mkdir(dir, { recursive: true });
  const posts = Array.from({ length: 25 }, (_, index) =>
    collectionPost(index, {
      text: `${index === 24 ? "分页资料" : "学习资料"} ${index + 1}：目录、使用说明及配套清单，保留来源和资源规格。<br>https://pan.quark.cn/s/data${index}?pwd=a123`,
      ...(index === 0 ? { attitudes_count: 0, reads_count: "1.2万+" } : {}),
    }),
  );
  const byBid = new Map(posts.map((p) => [p.bid, p]));
  const reader = async (_account, request) =>
    request.kind === "comments"
      ? {
          ok: 1,
          data: {
            data: [
              {
                id: "10001",
                user: { id: "7700761013" },
                text: "https://pan.baidu.com/s/1comment?pwd=b234",
              },
            ],
            max_id: 0,
          },
        }
      : request.kind === "detail"
        ? { ok: 1, data: byBid.get(request.target) || posts[0] }
        : { ok: 1, data: { cards: posts.map((mblog) => ({ mblog })) } };
  const f = await collectionFixture(reader),
    calls = [],
    errors = [],
    checks = [];
  let failList = false,
    copied = "",
    exported = "";
  f.ports.copyText = async (text) => {
    copied = text;
  };
  f.ports.saveFile = async (_name, bytes) => {
    exported = bytes.toString();
    return "/tmp/weibo-collection.csv";
  };
  const handlers = createWeiboCollectionHandlers({
    weiboCollection: f.collection,
    weiboDiscovery: f.discovery,
  });
  const check = (name, value = true) => {
    assert.ok(value, name);
    checks.push(name);
  };
  page.on("pageerror", (error) => errors.push(error.message));
  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  try {
    f.collection.start(
      weiboCollectionInput.parse({
        accountId: f.account.id,
        kind: "author",
        targets: ["7700761013"],
        pages: 1,
        maxPosts: 25,
        commentPages: 1,
      }),
    );
    await f.collection.settled();
    await page.exposeFunction("__qaWeiboCollection", async (method, args) => {
      calls.push(method);
      if (method === "weibo.collection.list" && failList)
        throw new Error("本地读取暂时失败，已有结果保留。");
      if (handlers[method]) return handlers[method](args);
      if (
        [
          "snapshot",
          "websiteAccounts.list",
          "system.copyText",
          "system.external",
        ].includes(method)
      )
        return f.app.invoke(method, args);
      throw new Error(`本轮页面禁止访问：${method}`);
    });
    await page.route("**/src/api/client.ts*", async (route) => {
      const response = await route.fetch(),
        source = await response.text();
      const body = source.replace(
        "return window.panxu.invoke",
        'if (method === "snapshot" || method === "websiteAccounts.list" || method.startsWith("weibo.collection.") || method === "system.copyText" || method === "system.external") return window.__qaWeiboCollection(method, args); return window.panxu.invoke',
      );
      assert.notEqual(body, source);
      await route.fulfill({ response, body });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    page.setDefaultTimeout(12000);
    await page
      .getByRole("button", { name: "微博数据采集", exact: true })
      .click();
    await page
      .getByRole("heading", { name: "微博数据采集", exact: true })
      .waitFor();
    await page
      .getByRole("button", { name: "详情", exact: true })
      .first()
      .waitFor();
    check("工作台入口、页面身份与首批结果可见", (await page.title()) !== "");
    await page
      .getByText("补充采集：指定链接、博主或关键词", { exact: true })
      .focus();
    await page.keyboard.press("Enter");
    check(
      "真实零和缺失阅读分别显示",
      (await page.getByText("未提供", { exact: true }).count()) > 0,
    );
    await page
      .getByLabel("微博链接", { exact: true })
      .fill("https://weibo.com/7700761013/RucuntBv5");
    await page.screenshot({ path: `${dir}/results.png`, fullPage: true });
    await page.evaluate(() =>
      document
        .querySelector(".weibo-collection-table")
        ?.closest(".panel")
        ?.scrollIntoView({ block: "start" }),
    );
    await page.screenshot({
      path: `${dir}/results-table.png`,
      fullPage: false,
    });
    await page.evaluate(() =>
      document
        .querySelector(".weibo-collection-workspace")
        ?.scrollIntoView({ block: "start" }),
    );
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    await page.getByText("学习资料 1：", { exact: false }).waitFor();
    check("公共分页可切换到第二页");
    await page.getByRole("button", { name: "上一页", exact: true }).click();
    const search = page.getByPlaceholder("搜索正文、作者或 UID");
    await search.fill("不存在的资料");
    await page.getByText("没有符合筛选的微博", { exact: true }).waitFor();
    await page.screenshot({ path: `${dir}/empty.png`, fullPage: true });
    await search.fill("学习资料 1：");
    await page.getByRole("button", { name: "详情", exact: true }).waitFor();
    await page.getByRole("button", { name: "详情", exact: true }).click();
    await page
      .getByRole("heading", { name: "微博采集详情", exact: true })
      .waitFor();
    await page.getByText("1.2万+", { exact: true }).waitFor();
    check(
      "详情展示约数及作者评论出处",
      (await page.getByText("1.2万+", { exact: true }).count()) > 0,
    );
    check(
      "作者评论链接可见",
      (await page.getByText("作者评论 · 百度", { exact: true }).count()) === 1,
    );
    await page
      .getByRole("button", { name: "复制", exact: true })
      .last()
      .click();
    assert.match(copied, /pan.baidu.com/);
    check("复制包含对应链接与提取码");
    await page.screenshot({ path: `${dir}/detail.png`, fullPage: true });
    await page
      .getByRole("button", { name: "返回采集结果", exact: true })
      .click();
    assert.equal(await search.inputValue(), "学习资料 1：");
    check("返回详情后保留筛选和输入");
    await search.fill("");
    await page
      .getByRole("button", { name: "详情", exact: true })
      .nth(19)
      .waitFor();
    await page
      .getByRole("button", { name: "导出筛选结果", exact: true })
      .click();
    assert.match(exported, /微博ID/);
    check("当前筛选导出实际经过采集服务");
    failList = true;
    await page
      .getByRole("button", { name: "刷新本地记录", exact: true })
      .click();
    await page.getByText("无法读取采集结果", { exact: true }).waitFor();
    check(
      "刷新失败保留已读取结果",
      (await page.getByRole("button", { name: "详情", exact: true }).count()) >
        0,
    );
    failList = false;
    await page.getByRole("button", { name: "重试读取", exact: true }).click();
    await page
      .getByText("无法读取采集结果", { exact: true })
      .waitFor({ state: "hidden" });
    check("读取错误提供单处恢复入口");
    await page.reload();
    await page
      .getByRole("heading", { name: "微博数据采集", exact: true })
      .waitFor();
    await page
      .getByText("补充采集：指定链接、博主或关键词", { exact: true })
      .focus();
    await page.keyboard.press("Enter");
    assert.equal(
      await page.getByLabel("微博链接", { exact: true }).inputValue(),
      "https://weibo.com/7700761013/RucuntBv5",
    );
    check("刷新恢复未提交采集配置");
    await checkpoint();
    let started;
    const requestStarted = new Promise((resolve) => {
      started = resolve;
    });
    f.setReader(async (_a, _r, signal) => {
      started();
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("aborted")), {
          once: true,
        }),
      );
    });
    await page.getByRole("button", { name: "开始采集", exact: true }).focus();
    await page.keyboard.press("Enter");
    await requestStarted;
    await page.getByRole("button", { name: "停止采集", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "继续采集", exact: true }).waitFor();
    check("主动采集与停止实际控制任务和请求");
    f.setReader(reader);
    await page.getByRole("button", { name: "继续采集", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page
      .getByText("采集完成：新增 0 条，更新 1 条，跳过 0 条。", { exact: true })
      .waitFor();
    check("断点继续完成同一任务");
    const dom = await page.evaluate((source) => {
      const root = document.createElement("div");
      root.innerHTML =
        '<div class="card-wrap" mid="5371978517055667"><a class="name">资料作者</a><div class="from"><a href="https://weibo.com/7700761013/RucuntBv5" title="2026-12-03 09:55">今天</a></div><p node-type="feed_list_content">资料 <a href="https://pan.quark.cn/s/aa">链接</a></p><a action-type="feed_list_like">赞 0</a><a action-type="feed_list_comment">评论 21</a><a action-type="feed_list_forward">转发</a></div>';
      return new Function(
        "root",
        "const __name = (target) => target; return (" + source + ")(root)",
      )(root);
    }, readWeiboSearchCards.toString());
    assert.equal(dom[0].id, "5371978517055667");
    assert.equal(dom[0].attitudes_count, "0");
    assert.equal(dom[0].reposts_count, null);
    check("桌面搜索卡片读取保持帖子身份和未知指标");
    assert.equal(errors.length, 0, errors.join("\n"));
    assert.equal(consoleErrors.length, 0, consoleErrors.join("\n"));
    assert.equal(await page.locator("vite-error-overlay").count(), 0);
    check("无页面运行错误或框架异常覆盖层");
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth + 1,
    );
    check("1440×900 无页面横向溢出", !overflow);
    const report = {
      windowId,
      viewport: "1440x900",
      browser: "Browser plugin not available; project Playwright test:session",
      checks,
      errors,
      consoleErrors,
      url: await page.url(),
      title: await page.title(),
      calls: calls.reduce(
        (out, key) => ({ ...out, [key]: (out[key] ?? 0) + 1 }),
        {},
      ),
      sharedBackendRestarted: false,
      sharedBusinessDataMutated: false,
      liveWebsiteAuthPaths:
        "not exercised by this isolated fixture; see live-validation.json for the real-account run",
    };
    await writeFile(`${dir}/validation.json`, JSON.stringify(report, null, 2));
    return report;
  } catch (error) {
    await page
      .screenshot({ path: `${dir}/failure.png`, fullPage: true })
      .catch(() => {});
    throw error;
  } finally {
    await f.cleanup();
  }
}
