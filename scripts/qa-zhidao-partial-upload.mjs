import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { devSessionRequest } from "./dev-session-client.mjs";

export async function run({ page, windowId }) {
  const out = `/tmp/panxu-zhidao-partial-upload/${windowId}`;
  await mkdir(out, { recursive: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.route("**/src/api/client.ts*", async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    const replaced = body.replace(
      /return window\.panxu\.invoke[^;]+;/,
      "return publishingMock(method,args);",
    );
    assert.notEqual(replaced, body);
    await route.fulfill({
      response,
      body:
        'import { publishingMock } from "/scripts/qa-zhidao-publishing-mock.mjs";\n' +
        replaced,
      contentType: "application/javascript",
    });
  });
  const [blocked, ready] = await page.evaluate(async () => {
    const { dataPath } = await window.panxu.invoke("snapshot");
    const { windowStorage } = await import("/src/storage/window-storage.ts");
    const resources = ["数学推理练习", "办公表格练习"].map((title, index) => ({
      key: crypto.randomUUID(),
      resourceId: `qa-${index}`,
      copyId: `qa-copy-${index}`,
      title,
      link: `https://pan.baidu.com/s/source-${index}`,
      category: "学习资料",
      summary: "包含例题和答案，适合完成基础学习后复习。",
      image: "",
      keywords: [title],
    }));
    const records = Object.fromEntries(
      resources.map((resource, index) => {
        const rows = Array.from({ length: index + 1 }, (_, rowIndex) => ({
          id: crypto.randomUUID(),
          keyword: resource.title,
          question: `${resource.title}${rowIndex ? "包含哪些内容" : "的百度网盘链接在哪"}？`,
          answer: `<p>${resource.title}包含例题和答案，适合完成基础学习后复习。</p>`,
          reviewed: true,
        }));
        return [
          resource.key,
          {
            id: resource.key,
            resource,
            copyId: resource.copyId,
            libraryResourceId: resource.resourceId,
            accountId: "qa-drive",
            stage: "failed",
            contentFirst: true,
            linkedAnswerFormat: true,
            generation: {
              id: crypto.randomUUID(),
              status: "completed",
              targets: [],
              drafts: [],
            },
            transferBlocked: true,
            transferRecovery: {
              jobId: `qa-transfer-${index}`,
              stage: "needs_review",
            },
            message: "上次转存结果未知，请核对原任务。",
            operations: [],
            links: [],
            rows,
            updatedAt: new Date().toISOString(),
          },
        ];
      }),
    );
    sessionStorage.setItem(
      "zhidao-publishing-qa",
      JSON.stringify({ records, calls: [] }),
    );
    windowStorage.setItem(
      `panxu-zhidao-publishing-workflow:${dataPath}/publishing-qa`,
      JSON.stringify({
        flowVersion: 2,
        step: 3,
        accountId: "",
        activeKey: resources[0].key,
        rows: resources.map((resource) => ({
          ...resource,
          keywords: { seeds: resource.title, text: resource.title },
          checked: true,
          prepared: false,
        })),
      }),
    );
    return resources;
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const next = button("下一步：上传与审核");
  const click = async (locator) => {
    await devSessionRequest("dev.session.focus", { id: windowId });
    await locator.click();
  };
  const markReady = (id) =>
    page.evaluate((id) => {
      const key = "zhidao-publishing-qa";
      const state = JSON.parse(sessionStorage.getItem(key));
      const record = state.records[id];
      const links = record.rows.map((row) => ({
        url: `https://pan.baidu.com/s/${row.id}`,
        code: "abcd",
      }));
      Object.assign(record, {
        links,
        rowShares: Object.fromEntries(
          record.rows.map((row, index) => [row.id, links[index]]),
        ),
        stage: "ready",
        transferBlocked: false,
        transferRecovery: undefined,
        message: "独立链接已准备",
      });
      sessionStorage.setItem(key, JSON.stringify(state));
    }, id);
  const read = () =>
    page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("zhidao-publishing-qa")),
    );
  try {
    await page.reload();
    await button("核对并恢复").first().waitFor();
    assert.ok(await next.isDisabled());
    await click(button("移出本批").first());
    await click(button("移出本批"));
    await page
      .getByRole("heading", { name: "录入资源", exact: true })
      .waitFor();
    await click(button("撤销移除"));
    await button("核对并恢复").waitFor();
    assert.ok(await next.isDisabled());
    // Restore both inputs for the mixed-outcome scenario.
    await page.evaluate(async (resource) => {
      const { dataPath } = await window.panxu.invoke("snapshot");
      const { windowStorage } = await import("/src/storage/window-storage.ts");
      const key = `panxu-zhidao-publishing-workflow:${dataPath}/publishing-qa`;
      const draft = JSON.parse(windowStorage.getItem(key));
      draft.rows.unshift({
        ...resource,
        keywords: { seeds: resource.title, text: resource.title },
        checked: true,
        prepared: false,
      });
      windowStorage.setItem(key, JSON.stringify(draft));
    }, blocked);
    await markReady(ready.key);
    await page.reload();
    await page
      .getByText("可先上传 1 份资源 · 2 条问答，1 份待处理。", { exact: true })
      .waitFor();
    await page.screenshot({ path: `${out}/04-partial.png` });
    await click(next);
    await page.getByText(/本次 1 份资源 · 2 条问答。另有 1 份待处理/).waitFor();
    await page.screenshot({ path: `${out}/05-partial.png` });
    await click(button("预览完整问答"));
    const dialog = page.getByRole("dialog");
    await dialog.getByText(ready.title, { exact: true }).waitFor();
    assert.equal(
      await dialog.getByText(blocked.title, { exact: true }).count(),
      0,
    );
    assert.equal(await dialog.locator(".publishing-preview-share").count(), 2);
    await click(dialog.getByRole("button", { name: "关闭弹窗", exact: true }));
    await click(button("下载已审核表格"));
    await page
      .getByText("表格已保存：/tmp/百度知道问答.xlsx", { exact: true })
      .waitFor();
    const initial = await read();
    assert.deepEqual(
      initial.calls.find((call) => call.method === "zhidao.workflow.export")
        .args.ids,
      [ready.key],
    );
    assert.equal(
      initial.records[blocked.key].transferRecovery.stage,
      "needs_review",
    );
    await click(button("上一步"));
    await click(button("移出本批"));
    assert.equal(
      await page.getByText(blocked.title, { exact: true }).count(),
      0,
    );
    assert.deepEqual(
      (await read()).records[blocked.key],
      initial.records[blocked.key],
    );
    await click(next);
    await page
      .getByText("本次 1 份资源 · 2 条问答。上传后仍需等待百度审核。", {
        exact: true,
      })
      .waitFor();
    await click(button("上一步"));
    await click(button("撤销移除"));
    await button("核对并恢复").waitFor();
    await click(next);
    await markReady(blocked.key);
    await page.reload();
    await click(
      page.getByRole("combobox", { name: "百度知道发布账号", exact: true }),
    );
    await click(
      page.getByRole("option", { name: "学习答主 · 备用账号", exact: true }),
    );
    await click(button("上传2条问答"));
    await page.getByText("上传已完成", { exact: true }).waitFor();
    await page.reload();
    await page.getByText("上传已完成", { exact: true }).waitFor();
    assert.equal(await button("再发一条").count(), 0);
    assert.equal(
      (await read()).records[blocked.key].publicationRunId,
      undefined,
    );
    await click(button("上一步"));
    await button("已有上传任务").waitFor();
    await click(next);
    await click(button("上传1条问答"));
    await page.getByText("上传已完成", { exact: true }).waitFor();
    await button("再发一条").waitFor();
    const result = await read();
    assert.deepEqual(
      result.calls
        .filter((call) => call.method === "zhidao.workflow.publish")
        .map((call) => call.args.ids),
      [[ready.key], [blocked.key]],
    );
    assert.notEqual(
      result.records[ready.key].publicationRunId,
      result.records[blocked.key].publicationRunId,
    );
    assert.equal(
      result.calls.filter((call) =>
        ["zhidao.workflow.prepare", "zhidao.workflow.shares"].includes(
          call.method,
        ),
      ).length,
      0,
    );
    assert.deepEqual(errors, []);
    return { out, partialUploadSizes: [2, 1], actualUploads: 0 };
  } catch (error) {
    await page.screenshot({ path: `${out}/failure.png` }).catch(() => {});
    throw error;
  }
}
