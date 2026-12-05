import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { now } from "../core/database";
import { ProviderHttpError } from "../core/errors";
import type { DriveProvider, OwnShare } from "../core/providers/provider";
import { QuarkProvider } from "../core/providers/quark";
import { ShareBackfill } from "../core/share-backfill";
import type { ShareBackfillRun } from "../shared/share-backfill";
import { providerIds, providerSpecs } from "../shared/providers";
import { ownedFileSource } from "../shared/owned-file-source";
import type { Account, RemoteFile } from "../shared/types";
import { file, fixture } from "./helpers";

const folder: RemoteFile = {
  ...file,
  id: "folder",
  name: "资料",
  path: "/资料",
  size: null,
  isDirectory: true,
};
const child: RemoteFile = {
  ...file,
  id: "child",
  parentId: folder.id,
  path: "/资料/" + file.name,
};
const extra: RemoteFile = {
  ...file,
  id: "extra",
  name: "明细.pdf",
  path: "/明细.pdf",
};
const existing: RemoteFile = {
  ...file,
  id: "existing",
  name: "已录入.pdf",
  path: "/已录入.pdf",
};

function recorded(
  f: Awaited<ReturnType<typeof fixture>>,
  files: RemoteFile[],
  account = f.app.repo.getAccount(f.account.id),
) {
  for (const item of files) {
    const timestamp = now();
    f.app.db.run(
      "INSERT INTO resources(id,title,source_url,source_key,provider,category,tags,summary,source_kind,created_at,updated_at) VALUES(?,?,?,?,?,'资料','[]','','owned',?,?)",
      item.id,
      item.name,
      ownedFileSource(account.provider, account.id, account.uid!, item.id),
      item.id,
      account.provider,
      timestamp,
      timestamp,
    );
    f.app.db.run(
      "INSERT INTO copies(id,resource_id,account_id,directory,files,status,owner_uid,verified_at,created_at,updated_at) VALUES(?,?,?,'/',?,'recorded',?,?,?,?)",
      "copy-" + item.id,
      item.id,
      account.id,
      JSON.stringify([item]),
      account.uid,
      timestamp,
      timestamp,
      timestamp,
    );
  }
  return account;
}

test("其他网盘可补录同一资源的本人副本，已返回的分享ID可只读恢复", async () => {
  for (const provider of providerIds.filter((id) => id !== "quark")) {
    const f = await fixture();
    try {
      const account = (await f.app.invoke("account.add", {
        provider,
        alias: provider,
      })) as Account;
      await f.app.invoke("account.check", { id: account.id });
      const owner = f.app.repo.getAccount(account.id);
      const resource = {
        ...file,
        id: "resource-" + provider,
        name: "资料.pdf",
        path: "/资料.pdf",
      };
      recorded(f, [resource], owner);
      const original = f.app.repo.getAccount(f.account.id);
      const timestamp = now();
      const otherUrl = "https://pan.quark.cn/s/otherdisk";
      f.app.db.run(
        `INSERT INTO copies(id,resource_id,account_id,directory,files,status,owner_uid,verified_at,created_at,updated_at,
        share_id,share_url,share_owner_uid,share_verified_at) VALUES(?,?,?,'/',?,'ready',?,?,?,?,?,?,?,?)`,
        "quark-copy",
        resource.id,
        original.id,
        JSON.stringify([resource]),
        original.uid,
        timestamp,
        timestamp,
        timestamp,
        "quark-share",
        otherUrl,
        original.uid,
        timestamp,
      );
      const privateCode = provider === "baidu" || provider === "uc";
      const share: OwnShare = {
        id: "own-results",
        url:
          provider === "cmcc"
            ? "https://yun.139.com/shareweb/#/w/i/own-results"
            : `https://${providerSpecs[provider].shareHost}/s/own-results`,
        code: "",
        ownerUid: owner.uid!,
      };
      let creates = 0;
      let reads = 0;
      const create: NonNullable<
        DriveProvider["createShareWithOptions"]
      > = async (_account, _files, _title, options, onCreated) => {
        assert.equal(options.expiresInDays, 0);
        if (privateCode) assert.match(options.extractionCode!, /^[a-f0-9]{4}$/);
        else assert.equal(options.extractionCode, undefined);
        creates++;
        share.code =
          options.extractionCode ?? (provider === "cmcc" ? "a123" : "");
        await onCreated?.(share);
        if (provider === "baidu" || provider === "cmcc")
          throw new Error("读取建链结果时断开");
        return share;
      };
      Object.assign(f.provider, {
        list: async () => [resource],
        findOwnShare: async (
          _account: Account,
          _files: RemoteFile[],
          options: { complete?: boolean },
        ) => {
          assert.equal(options.complete, true);
          return null;
        },
        createShareWithOptions: create,
        readCreatedShare: async (_account: Account, id: string) => {
          assert.equal(id, share.id);
          reads++;
          return share;
        },
        verifyShareWithOptions: async (
          _account: Account,
          id: string,
          files: RemoteFile[],
        ) => id === share.id && files[0]?.id === resource.id,
      });
      assert.deepEqual(f.app.shareBackfill.preview({ accountId: owner.id }), {
        existing: 0,
        pending: 1,
        unavailable: 0,
        skipped: 0,
      });
      const run = (await f.app.invoke("shareBackfill.start", {
        accountId: owner.id,
        confirmed: true,
      })) as ShareBackfillRun;
      await eventually(() => !f.app.shareBackfill.isBusy);
      if (provider === "baidu" || provider === "cmcc") {
        assert.equal(f.app.shareBackfill.current(owner.id)?.status, "blocked");
        assert.equal((await f.app.shareBackfill.recheck(run.id)).created, 1);
        assert.equal(reads, 1);
      }
      assert.equal(creates, 1);
      assert.equal(
        f.app.repo.getCopy("copy-" + resource.id).shareUrl,
        share.url,
      );
      assert.equal(f.app.repo.getCopy("quark-copy").shareUrl, otherUrl);
      assert.equal(
        f.app.shareBackfill.preview({ accountId: owner.id }).existing,
        1,
      );
    } finally {
      await f.cleanup();
    }
  }
});

async function eventually(check: () => boolean) {
  for (let tries = 0; tries < 500; tries++) {
    if (check()) return;
    await setImmediate();
  }
  assert.ok(check(), "任务未到达预期状态");
}

const ownShare = (uid: string, name: string, code = ""): OwnShare => ({
  id: "share" + name,
  url: "https://pan.quark.cn/s/" + name,
  ownerUid: uid,
  code,
});

test("IPC 先复用已有本人分享，文件夹与子文件分别有链接", async () => {
  const f = await fixture();
  try {
    const account = recorded(f, [folder, child]);
    const create: NonNullable<DriveProvider["createShareWithOptions"]> = async (
      _account,
      [item],
      _title,
      options,
      onCreated,
    ) => {
      assert.equal(item.id, child.id);
      const share = ownShare(account.uid!, "child1", options.extractionCode);
      await onCreated?.(share);
      return share;
    };
    Object.assign(f.provider, {
      list: async (_account: unknown, parent: string) =>
        parent === folder.id ? [child] : [folder],
      ownShareLookup:
        async () =>
        async ([item]: RemoteFile[]) =>
          item.id === folder.id ? ownShare(account.uid!, "folder1") : null,
      createShareWithOptions: create,
    });
    const args = { accountId: account.id, category: "资料" };
    assert.deepEqual(await f.app.invoke("shareBackfill.preview", args), {
      pending: 2,
      existing: 0,
      unavailable: 0,
      skipped: 0,
    });
    await assert.rejects(f.app.invoke("shareBackfill.start", args));
    const run = (await f.app.invoke("shareBackfill.start", {
      ...args,
      confirmed: true,
    })) as ShareBackfillRun;
    await assert.rejects(
      f.app.invoke("shareBackfill.start", { ...args, confirmed: true }),
      /未完成|正在/,
    );
    await eventually(() => !f.app.shareBackfill.isBusy);
    const result = f.app.shareBackfill.current(account.id)!;
    assert.equal(result.id, run.id);
    assert.deepEqual(
      [result.status, result.reused, result.created, result.failed],
      ["completed", 1, 1, 0],
    );
    assert.equal(
      f.app.repo.getCopy("copy-folder").shareUrl,
      "https://pan.quark.cn/s/folder1",
    );
    assert.equal(
      f.app.repo.getCopy("copy-child").shareUrl,
      "https://pan.quark.cn/s/child1",
    );
    assert.match(
      (await f.app.secrets.get("share:copy-child"))!,
      /^[a-f0-9]{4}$/,
    );
    assert.deepEqual(
      result.logs.map((log) => log.id),
      result.logs.map((log) => log.id).sort((a, b) => b - a),
    );
    assert.deepEqual(await f.app.invoke("shareBackfill.preview", args), {
      pending: 0,
      existing: 2,
      unavailable: 0,
      skipped: 0,
    });
  } finally {
    await f.cleanup();
  }
});

test("恢复补录时，按实际文件名跳过图片和无中文文件，且不查询或创建它们的分享", async () => {
  const f = await fixture();
  try {
    const eligible = { ...file, id: "eligible", name: "第 1 课 PDF 2026.pdf" };
    const image = { ...file, id: "image", name: "预览图.JPG" };
    const numericVideo = {
      ...file,
      id: "video",
      name: "4_5991251143357892126.mp4",
      path: "/中文目录/4_5991251143357892126.mp4",
    };
    const account = recorded(f, [eligible, image, numericVideo]);
    f.app.db.run(
      "UPDATE resources SET created_at='2026-01-01' WHERE id=?",
      eligible.id,
    );
    f.app.db.run(
      "UPDATE resources SET title='人工填写的中文标题' WHERE id=?",
      numericVideo.id,
    );
    const lookedUp: string[] = [];
    const created: string[] = [];
    const create: NonNullable<DriveProvider["createShareWithOptions"]> = async (
      _account,
      [item],
      _title,
      options,
    ) => {
      created.push(item.id);
      return ownShare(account.uid!, item.id, options.extractionCode);
    };
    Object.assign(f.provider, {
      list: async () => [eligible, image, numericVideo],
      ownShareLookup:
        async () =>
        async ([item]: RemoteFile[]) => {
          lookedUp.push(item.id);
          return null;
        },
      createShareWithOptions: create,
    });

    const worker = f.app.shareBackfill;
    const run = worker.start({ accountId: account.id });
    worker.pause(run.id);
    await eventually(() => !worker.isBusy);
    const paused = worker.current(account.id)!;
    assert.equal(paused.status, "paused");
    assert.equal(paused.pending, 3);

    worker.resume(run.id);
    await eventually(() => !worker.isBusy);
    const result = worker.current(account.id)!;
    assert.equal(result.status, "completed");
    assert.equal(result.pending, 0);
    assert.equal(result.skipped, 2);
    assert.equal(result.created, 1);
    assert.deepEqual(lookedUp, [eligible.id]);
    assert.deepEqual(created, [eligible.id]);
    assert.equal(f.app.repo.getCopy("copy-image").shareUrl, null);
    assert.equal(f.app.repo.getCopy("copy-video").shareUrl, null);
    assert.ok(
      result.logs.some((log) =>
        /预览图\.JPG.*图片文件，已跳过/.test(log.message),
      ),
    );
    assert.ok(
      result.logs.some((log) =>
        /人工填写的中文标题.*文件名没有中文，已跳过/.test(log.message),
      ),
    );
    assert.deepEqual(worker.preview({ accountId: account.id }), {
      existing: 1,
      pending: 0,
      unavailable: 0,
      skipped: 2,
    });
  } finally {
    await f.cleanup();
  }
});

test("暂停时保留随机建链间隔，继续时遵从更长的服务端限流等待", async () => {
  const f = await fixture();
  const account = recorded(f, [child, folder, extra]);
  let clock = Date.now();
  const created: Array<{ id: string; at: number }> = [],
    waits: number[] = [];
  let hold = true,
    limited = false;
  const create: NonNullable<DriveProvider["createShareWithOptions"]> = async (
    _account,
    [item],
    _title,
    options,
  ) => {
    created.push({ id: item.id, at: clock });
    if (created.length === 2 && !limited) {
      limited = true;
      throw new ProviderHttpError(429, "", "HTTP 429", false, 42_000);
    }
    return ownShare(account.uid!, item.id + "1", options.extractionCode);
  };
  const provider = Object.assign(f.provider, {
    list: async (_account: unknown, parent: string) =>
      parent === folder.id ? [child] : [folder, extra],
    ownShareLookup: async () => async () => null,
    createShareWithOptions: create,
  });
  const worker = new ShareBackfill({
    repo: f.app.repo,
    secrets: f.app.secrets,
    authenticated: async (_id, action) => action(account, provider),
    assertIdle() {},
    assertMutable() {},
    async afterSaved() {},
    changed() {},
    clock: () => clock,
    wait(ms, signal) {
      waits.push(ms);
      if (hold)
        return new Promise<void>((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          }),
        );
      clock += ms;
      return Promise.resolve();
    },
  });
  try {
    const run = worker.start({ accountId: account.id });
    await eventually(() => waits.length > 0);
    assert.equal(created.length, 1);
    assert.ok(waits[0] >= 2_000 && waits[0] <= 5_000);
    worker.pause(run.id);
    await eventually(() => !worker.isBusy);
    assert.equal(worker.current(account.id)?.status, "paused");
    assert.equal(worker.current(account.id)?.nextCreateAt, clock + waits[0]);
    const settings = { accountId: account.id, interval: { min: 9, max: 9 } };
    assert.deepEqual(
      await f.app.invoke("shareBackfill.saveInterval", settings),
      settings.interval,
    );
    assert.deepEqual(
      await f.app.invoke("shareBackfill.interval", { accountId: account.id }),
      settings.interval,
    );
    await assert.rejects(
      f.app.invoke("shareBackfill.saveInterval", {
        ...settings,
        interval: { min: 20, max: 10 },
      }),
    );
    assert.equal(worker.current(account.id)?.nextCreateAt, clock + waits[0]);
    hold = false;
    worker.resume(run.id);
    await eventually(() => !worker.isBusy);
    const blocked = worker.current(account.id)!;
    assert.equal(blocked.status, "blocked");
    assert.equal(blocked.nextCreateAt, clock + 42_000);
    assert.equal(created[1].at - created[0].at, waits[0]);
    worker.resume(run.id);
    await eventually(() => !worker.isBusy);
    assert.equal(created[2].at - created[1].at, 42_000);
    assert.equal(created[2].id, created[1].id);
    assert.equal(created[3].at - created[2].at, 9_000);
    assert.equal(worker.current(account.id)?.created, 3);
    assert.equal(worker.current(account.id)?.status, "completed");
  } finally {
    worker.close();
    await f.cleanup();
  }
});

test("后端中断后保留已提交分享的 ID，只读核对并回填，不再建链", async () => {
  const f = await fixture();
  const account = recorded(f, [existing]);
  let lookupShare: OwnShare | undefined,
    calls = 0,
    release!: () => void;
  const write = new Promise<void>((resolve) => {
    release = resolve;
  });
  const create: NonNullable<DriveProvider["createShareWithOptions"]> = async (
    _account,
    _files,
    _title,
    options,
    onCreated,
  ) => {
    calls++;
    lookupShare = ownShare(account.uid!, "restored1", options.extractionCode);
    await onCreated?.(lookupShare);
    await write;
    throw new Error("响应中断");
  };
  const provider = Object.assign(f.provider, {
    list: async () => [existing],
    ownShareLookup:
      async () => async (_items: RemoteFile[], shareId?: string) =>
        shareId && lookupShare?.id === shareId ? lookupShare : null,
    createShareWithOptions: create,
  });
  const open = () =>
    new ShareBackfill({
      repo: f.app.repo,
      secrets: f.app.secrets,
      authenticated: async (_id, action) => action(account, provider),
      assertIdle() {},
      assertMutable() {},
      async afterSaved() {},
      changed() {},
    });
  let worker = open();
  try {
    const run = worker.start({ accountId: account.id });
    await eventually(
      () =>
        !!f.app.db.get(
          "SELECT 1 FROM operation_items WHERE status='sending' AND json_extract(data,'$.shareId')=?",
          "sharerestored1",
        ),
    );
    worker.close();
    release();
    await eventually(() => !worker.isBusy);
    worker = open();
    assert.equal(worker.current(account.id)?.current?.state, "uncertain");
    assert.throws(() => worker.resume(run.id), /先核对/);
    assert.match(
      (
        (await f.app.invoke("account.deletePreview", { id: account.id })) as {
          blockers: string[];
        }
      ).blockers.join(" "),
      /待核对/,
    );
    const result = await worker.recheck(run.id);
    assert.equal(result.status, "paused");
    assert.equal(result.created, 1);
    worker.resume(run.id);
    await eventually(() => !worker.isBusy);
    assert.equal(worker.current(account.id)?.status, "completed");
    assert.equal(calls, 1);
  } finally {
    worker.close();
    release();
    await f.cleanup();
  }
});

test("旧任务核对收到 HTTP 404/41010 后解除暂停卡点，只补录下一条资源", async () => {
  const writes: string[] = [];
  let restrictionConfirmed = false;
  let code = "";
  const provider = new QuarkProvider({
    text: async () => "",
    json: async (_account, raw, init) => {
      const path = new URL(raw).pathname.replace("/1/clouddrive/", "");
      if (path === "/account/info")
        return { success: true, code: "OK", data: { uid: "owner-1" } };
      if (path === "share/mypage/detail")
        return {
          code: 0,
          data: {
            list: writes.map((id) => ({
              share_id: "share" + id,
              first_fid: id,
              file_num: 1,
              status: 1,
              expired_at: Date.parse("2099-12-31T16:00:00.000Z"),
            })),
          },
          metadata: { _total: writes.length },
        };
      if (path === "share") {
        const input = JSON.parse(String(init?.body));
        assert.equal(input.expired_type, 1);
        const id = input.fid_list[0];
        code = input.passcode;
        writes.push(id);
        return { code: 0, data: { share_id: "share" + id } };
      }
      if (path === "share/password") {
        const { share_id } = JSON.parse(String(init?.body));
        return {
          code: 0,
          data: {
            share_url: "https://pan.quark.cn/s/" + share_id,
            passcode: code,
            expired_type: 1,
          },
        };
      }
      if (path === "share/sharepage/token") {
        const { pwd_id } = JSON.parse(String(init?.body));
        if (pwd_id === "shareexisting")
          throw restrictionConfirmed
            ? new ProviderHttpError(404, "41010", "文件涉及违规内容", true)
            : new ProviderHttpError(502, "", "应答暂时不可用", true);
        return { code: 0, data: { stoken: "fixture" } };
      }
      if (path === "share/sharepage/detail")
        return {
          code: 0,
          data: {
            list: [
              {
                fid: extra.id,
                pdir_fid: "0",
                file_name: extra.name,
                dir: false,
                size: extra.size,
              },
            ],
          },
        };
      throw Error("unexpected provider path " + path);
    },
  });
  provider.list = async () => [existing, extra];
  const f = await fixture({ quark: provider });
  try {
    const account = recorded(f, [existing]);
    recorded(f, [extra]);
    f.app.db.run(
      "UPDATE resources SET created_at='2026-01-01' WHERE id=?",
      existing.id,
    );
    const run = (await f.app.invoke("shareBackfill.start", {
      accountId: account.id,
      confirmed: true,
    })) as ShareBackfillRun;
    await eventually(() => !f.app.shareBackfill.isBusy);
    const blocked = f.app.shareBackfill.current(account.id)!;
    assert.equal(blocked.status, "blocked");
    assert.equal(blocked.current?.title, existing.name);
    assert.deepEqual(writes, [existing.id]);

    restrictionConfirmed = true;
    const checked = (await f.app.invoke("shareBackfill.recheck", {
      runId: run.id,
    })) as ShareBackfillRun;
    assert.equal(checked.status, "paused");
    assert.equal(checked.current, null);
    assert.equal(checked.skipped, 1);
    assert.equal(checked.pending, 1);
    assert.match(checked.logs[0].message, /受限内容，已跳过/);
    assert.deepEqual(writes, [existing.id]);
    f.app.db.setSetting(`share-backfill:next:${account.id}`, 0);
    await f.app.invoke("shareBackfill.resume", { runId: run.id });
    await eventually(() => !f.app.shareBackfill.isBusy);
    assert.equal(f.app.shareBackfill.current(account.id)?.status, "completed");
    assert.deepEqual(writes, [existing.id, extra.id]);
    assert.equal(f.app.repo.getCopy("copy-existing").shareUrl, null);
    assert.equal(
      f.app.repo.getCopy("copy-extra").shareUrl,
      "https://pan.quark.cn/s/shareextra",
    );
    assert.deepEqual(f.app.shareBackfill.preview({ accountId: account.id }), {
      existing: 1,
      pending: 0,
      unavailable: 0,
      skipped: 1,
    });
  } finally {
    await f.cleanup();
  }
});

test("尚未核对的资源可以手动跳过，旧窗口不能跳过另一条资源", async () => {
  const f = await fixture();
  try {
    const account = recorded(f, [existing]);
    let writes = 0;
    Object.assign(f.provider, {
      list: async () => [existing],
      ownShareLookup: async () => async () => null,
      createShareWithOptions: async () => {
        writes++;
        throw Error("建链请求应答中断");
      },
    });
    const run = (await f.app.invoke("shareBackfill.start", {
      accountId: account.id,
      confirmed: true,
    })) as ShareBackfillRun;
    await eventually(() => !f.app.shareBackfill.isBusy);
    const current = f.app.shareBackfill.current(account.id)!.current!;
    await assert.rejects(
      f.app.invoke("shareBackfill.skip", {
        runId: run.id,
        itemId: "old-item",
      }),
      /已变化/,
    );
    await assert.rejects(
      f.app.invoke("shareBackfill.resume", { runId: run.id }),
      /先核对/,
    );
    const skipped = (await f.app.invoke("shareBackfill.skip", {
      runId: run.id,
      itemId: current.id,
    })) as ShareBackfillRun;
    assert.equal(skipped.status, "paused");
    assert.equal(skipped.skipped, 1);
    await f.app.invoke("shareBackfill.resume", { runId: run.id });
    await eventually(() => !f.app.shareBackfill.isBusy);
    assert.equal(f.app.shareBackfill.current(account.id)?.status, "completed");
    await assert.rejects(
      f.app.invoke("shareBackfill.start", {
        accountId: account.id,
        confirmed: true,
      }),
      /没有待补录/,
    );
    assert.equal(writes, 1);
  } finally {
    await f.cleanup();
  }
});
