import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

// Explicitly authorized real automatic discovery. Leaves the user's requested
// discovery loop enabled after a successful round; no user-supplied sources.
export async function run({ page, checkpoint, windowId }) {
  const dir = "/private/tmp/panxu-weibo-auto-live-20261203";
  await mkdir(dir, { recursive: true });
  const invoke = (method, args) => page.evaluate(({ method, args }) => window.panxu.invoke(method, args), { method, args });
  const revision = await invoke("dev.updates");
  const initial = await invoke("weibo.collection.automatic");
  const accounts = (await invoke("websiteAccounts.list")).filter(a => a.provider === "weibo");
  let account = accounts.find(a => a.status === "connected" && !a.unverified);
  if (!account) for (const candidate of accounts.filter(a => a.uid)) {
    await checkpoint(); const checked = await invoke("websiteAccounts.check", { id: candidate.id });
    if (checked.status === "connected" && !checked.unverified) { account = checked; break; }
  }
  assert.ok(account, "请在账号管理完成微博登录核验后继续。");
  const startedAt = new Date().toISOString(), targetRound = initial.rounds + 1;
  const provided = initial.config || { accountId: account.id, direction: "all", intervalMinutes: 30, maxPosts: 3, commentPages: 1 };
  let state = initial.enabled ? initial : await invoke("weibo.collection.automaticStart", provided);
  if (initial.enabled && !initial.busy) state = await invoke("weibo.collection.automaticRun");
  const jobIds = new Set();
  const deadline = Date.now() + 480_000;
  let lastMessage = "";
  try {
    while (state.rounds < targetRound && Date.now() < deadline) {
      await checkpoint();
      if (state.activeJobId) jobIds.add(state.activeJobId);
      if (state.message !== lastMessage) { console.log(JSON.stringify({ phase: state.phase, message: state.message, sources: state.sources.length })); lastMessage = state.message; }
      assert.equal(state.enabled, true, state.message);
      await page.waitForTimeout(1500);
      state = await invoke("weibo.collection.automatic");
    }
    assert.ok(state.rounds >= targetRound, "自动循环尚未完成，保留现有进度供继续观察。");
    assert.equal(state.enabled, true);
    assert.ok(state.nextAt);
    assert.ok(state.sources.length > 0, "本轮尚未发现有资源链接的博主，请核对来源与评论范围。");
    assert.ok(state.sources.some(a => a.checkedAt), "本轮尚未完成资源博主自动跟进。");
    assert.ok(state.lastRun?.resources > 0);
    const overview = await invoke("weibo.collection.overview");
    const jobs = overview.jobs.filter(j => jobIds.has(j.id));
    const rows = await invoke("weibo.collection.list", {});
    const report = { windowId, startedAt, verifiedAt: new Date().toISOString(), runningRevision: revision?.runningRevision, config: state.config,
      userProvidedSourceInputs: false, enabledAfterVerification: state.enabled, nextAt: state.nextAt, rounds: state.rounds, lastRun: state.lastRun,
      discoveredAuthors: state.sources.map(a => ({ uid: a.uid, name: a.name, checkedAt: a.checkedAt })), expandedKeywords: state.keywords,
      observedJobs: jobs.map(j => ({ id: j.id, kind: j.input.kind, targets: j.input.targets, status: j.status, processed: j.processed })),
      totalStoredPosts: rows.total, logs: state.logs, paidCallsInvoked: false, publishingInvoked: false };
    await writeFile(`${dir}/validation.json`, JSON.stringify(report, null, 2));
    return report;
  } catch (error) {
    await writeFile(`${dir}/incomplete.json`, JSON.stringify({ windowId, startedAt, state, error: error.message }, null, 2));
    throw error;
  }
}
