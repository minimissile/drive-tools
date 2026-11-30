import assert from "node:assert/strict";
import { devSessionRequest } from "./dev-session-client.mjs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

/** Current account read checks. No transfers, shares, uploads or session resets. */
export async function run({ page, windowId, checkpoint }) {
  const revision = await devSessionRequest("dev.updates");
  if (process.env.PANXU_THUNDER_MIN_REVISION)
    assert.ok(
      revision.runningRevision >=
        Number(process.env.PANXU_THUNDER_MIN_REVISION),
    );
  const state = await page.evaluate(async () => {
    const accounts = (
      await window.panxu.invoke("snapshot", {})
    ).accounts.filter((a) => a.provider === "xunlei" && a.enabled);
    if (accounts.length !== 1) throw Error("需要明确唯一迅雷账号");
    const a = accounts[0];
    return {
      id: a.id,
      alias: a.alias,
      capacity: a.capacity,
      membership: a.membership,
    };
  });
  const results = [];
  for (let n = 0; n < 2; n++) {
    await checkpoint();
    const since = Date.now();
    const result = await page.evaluate(async (id) => {
      const a = await window.panxu.invoke("account.capacity", { id });
      let directory;
      try {
        const d = await window.panxu.invoke("drive.directory", {
          accountId: id,
          path: "/",
        });
        directory = { ok: true, files: d.files.length };
      } catch (e) {
        directory = { ok: false, error: e.message };
      }
      return {
        status: a.status,
        capacity: a.capacity,
        membership: a.membership,
        directory,
      };
    }, state.id);
    results.push(result);
    console.log(
      JSON.stringify({
        phase: "read",
        windowId,
        runningRevision: revision.runningRevision,
        attempt: n + 1,
        ...result,
      }),
    );
    if (process.env.PANXU_THUNDER_VERIFY === "1") {
      assert.equal(result.capacity.error, null);
      assert.ok(Date.parse(result.capacity.updatedAt) >= since);
      assert.ok(result.directory.ok);
    }
  }
  console.log(
    JSON.stringify({
      phase: "reads-finished",
      baseline: state,
      results: results.length,
    }),
  );
  if (process.env.PANXU_THUNDER_SCAN === "1") {
    let view = await page.evaluate(
      (accountId) => window.panxu.invoke("driveSync.index", { accountId }),
      state.id,
    );
    let run = view.run;
    if (!run || run.status === "completed")
      run = await page.evaluate(
        (accountId) => window.panxu.invoke("driveSync.start", { accountId }),
        state.id,
      );
    else if (!["running", "pausing"].includes(run.status))
      run = await page.evaluate(
        (accountId) => window.panxu.invoke("driveSync.resume", { accountId }),
        state.id,
      );
    const runId = run.id;
    for (
      let n = 0;
      n < 400 && ["running", "pausing"].includes(run.status);
      n++
    ) {
      await checkpoint();
      await page.waitForTimeout(1500);
      view = await page.evaluate(
        (accountId) => window.panxu.invoke("driveSync.index", { accountId }),
        state.id,
      );
      run = view.run;
      assert.equal(run.id, runId);
      if (n % 10 === 0)
        console.log(
          JSON.stringify({
            phase: "scan",
            status: run.status,
            files: run.files,
            folders: run.folders,
            pending: run.pending,
            failed: run.failed,
            message: run.message,
          }),
        );
    }
    assert.equal(run.status, "completed", run.message);
    assert.equal(run.failed, 0);
    assert.equal(run.pending, 0);
    const snapshot = await page.evaluate(() =>
      window.panxu.invoke("snapshot", {}),
    );
    const account = snapshot.accounts.find((a) => a.id === state.id);
    const db = new DatabaseSync(join(snapshot.dataPath, "panxu.db"), {
      readOnly: true,
    });
    try {
      const count = db
        .prepare(
          "SELECT count(*) AS n,sum(is_directory=0) AS files FROM drive_index_entries WHERE account_id=? AND owner_uid=? AND last_seen=? AND missing=0",
        )
        .get(state.id, account.uid, runId);
      assert.equal(count.files, run.files);
      assert.ok(
        db
          .prepare(
            "SELECT completed_at FROM drive_sync_runs WHERE id=? AND status='completed'",
          )
          .get(runId)?.completed_at,
      );
      console.log(
        JSON.stringify({
          phase: "scan-database-verified",
          runId,
          files: run.files,
          foldersIncludingRoot: run.folders,
          localEntries: count.n,
        }),
      );
    } finally {
      db.close();
    }
  }
}
