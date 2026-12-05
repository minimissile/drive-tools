import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

// Run after the user manually applies the staged backend. Reads real Weibo
// data and keeps useful collection records; no publication, model, drive
// transfer, share creation, credential extraction or account reset is invoked.
export async function run({ page, checkpoint, windowId }) {
  const dir = new URL(
    "../.impeccable/review/weibo-collection-2026-12-03/",
    import.meta.url,
  ).pathname;
  await mkdir(dir, { recursive: true });
  const invoke = (method, args) =>
    page.evaluate(({ method, args }) => window.panxu.invoke(method, args), {
      method,
      args,
    });
  const initial = await invoke("weibo.collection.overview");
  assert.equal(
    initial.busy,
    false,
    "已有微博采集运行中，保留其他任务，不启动本轮验证。",
  );
  const accounts = (await invoke("websiteAccounts.list")).filter(
    (a) => a.provider === "weibo",
  );
  let account = accounts.find((a) => a.status === "connected" && !a.unverified);
  if (!account) {
    // A cold process cache is not evidence of logout. Verify known identities
    // once, using the same explicit login check exposed by account management.
    for (const candidate of accounts.filter((a) => a.uid)) {
      await checkpoint();
      const checked = await invoke("websiteAccounts.check", {
        id: candidate.id,
      });
      if (checked.status === "connected" && !checked.unverified) {
        account = checked;
        break;
      }
    }
  }
  assert.ok(
    account,
    "没有已登录并核实身份的微博账号，请在账号管理完成登录检查后继续。",
  );
  const results = [];
  const revision = await invoke("dev.updates");
  let ownJobId = "";
  try {
    for (const source of [
      {
        kind: "links",
        targets: ["https://weibo.com/7700761013/RucuntBv5"],
        maxPosts: 1,
      },
      { kind: "author", targets: ["7700761013"], maxPosts: 3 },
      { kind: "search", targets: ["漫剧 网盘"], maxPosts: 3 },
    ]) {
      await checkpoint();
      const job = await invoke("weibo.collection.start", {
        accountId: account.id,
        pages: 1,
        commentPages: 1,
        ...source,
      });
      ownJobId = job.id;
      console.log(
        JSON.stringify({ phase: "started", kind: source.kind, jobId: job.id }),
      );
      let current = job;
      const deadline = Date.now() + 120_000;
      while (current.status === "running" && Date.now() < deadline) {
        await page.waitForTimeout(1000);
        await checkpoint();
        current = (await invoke("weibo.collection.overview")).jobs.find(
          (j) => j.id === job.id,
        );
        assert.ok(current, "本轮任务状态丢失，保留现场待核对。");
      }
      assert.notEqual(
        current.status,
        "running",
        "采集超过本轮等待时间，保留断点。",
      );
      assert.equal(current.status, "completed", current.message);
      const rows = await invoke("weibo.collection.list", { jobId: job.id });
      results.push({
        kind: source.kind,
        jobId: job.id,
        status: current.status,
        total: rows.total,
        posts: rows.items.map((post) => ({
          id: post.id,
          authorId: post.authorId,
          textLength: post.text.length,
          metrics: post.metrics,
          uniqueDriveLinks: new Set(
            post.links.filter((l) => l.provider).map((l) => l.url),
          ).size,
          providers: [
            ...new Set(
              post.links.filter((l) => l.provider).map((l) => l.provider),
            ),
          ],
          commentScope: post.commentScope,
        })),
      });
      console.log(
        JSON.stringify({
          phase: "completed",
          kind: source.kind,
          total: rows.total,
        }),
      );
      if (source.kind === "links") {
        assert.equal(rows.items[0]?.id, "5371978517055667");
        assert.equal(rows.items[0]?.authorId, "7700761013");
      }
      ownJobId = "";
    }
    const report = {
      windowId,
      verifiedAt: new Date().toISOString(),
      runningRevision: revision?.runningRevision,
      environmentAccountId: account.id,
      results,
      publishingInvoked: false,
      paidCallsInvoked: false,
    };
    await writeFile(
      `${dir}/live-validation.json`,
      JSON.stringify(report, null, 2),
    );
    return report;
  } finally {
    // Cancel only this runner's unfinished job; never stop another collector.
    if (ownJobId) {
      const own = (
        await invoke("weibo.collection.overview").catch(() => ({ jobs: [] }))
      ).jobs.find((j) => j.id === ownJobId);
      if (own?.status === "running")
        await invoke("weibo.collection.stop", { id: ownJobId }).catch(() => {});
    }
  }
}
