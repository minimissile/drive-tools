import test from "node:test";
import assert from "node:assert/strict";
import { file, fixture } from "./helpers";
import { AppError } from "../core/errors";
import { ResourceDeletion } from "../core/resource-deletion";
import type { DriveProvider } from "../core/providers/provider";
import {
  parseTelegramChannelPage,
  parseTelegramWebSnapshot,
  normalizeTelegramChannel,
  type TelegramWebSnapshot,
} from "../core/telegram/channel";
import type { Account } from "../shared/types";
import type { IpcArgs, IpcValue } from "../shared/ipc";
import type { TelegramResourcesContract } from "../shared/telegram-resources";
import type { AppService } from "../core/service";
import type { TelegramResources } from "../core/telegram/service";
import { clearTelegramBacklog } from "../core/telegram/skip";
import { telegramSkippedCheckpoint } from "../shared/transfer-recovery";

function telegramCall<M extends keyof TelegramResourcesContract>(
  app: AppService,
  method: M,
  args?: IpcArgs<M>,
) {
  return app.invoke(method, args) as Promise<IpcValue<M>>;
}

const cmcc = (key: string) => `https://yun.139.com/shareweb/#/w/i/${key}`;
function post(
  channel: string,
  id: number,
  title: string,
  share: string,
  extra = "",
) {
  return `<div class="tgme_widget_message js-widget_message" data-post="${channel}/${id}">
    <div class="tgme_widget_message_text js-message_text" dir="auto">名称：<b>${title}</b><br>描述：仅用于归档的说明<br>链接：<a href="${share}">分享链接</a><br>📁 大小：2GB<br>🏷 标签： #移动 ${extra}</div>
    <time datetime="2026-11-28T02:00:00+00:00"></time></div>`;
}
const page = (before: number | null, ...posts: string[]) =>
  `<div class="tgme_channel_info_header_title">公开频道</div>
    ${before ? `<a class="js-messages_more" data-before="${before}"></a>` : ""}
    ${posts.join("\n")}`;
const tick = (service: TelegramResources) =>
  (service as unknown as { tick(): Promise<void> }).tick();

test("公开页解析保留资源字段、规范化移动分享链接并分离提取码", () => {
  assert.equal(
    normalizeTelegramChannel("https://t.me/s/Yunpan139"),
    "yunpan139",
  );
  assert.throws(
    () => normalizeTelegramChannel("https://t.me.fake/s/yunpan139"),
    /公开频道/,
  );
  const content = page(
    42,
    post(
      "yunpan139",
      42,
      "儿童有声书 &amp; 故事",
      cmcc("k139") + "?password=9abc",
      "#有声书",
    ),
  );
  const result = parseTelegramChannelPage(content, "yunpan139");
  assert.equal(result.before, 42);
  assert.deepEqual(result.items[0], {
    messageId: 42,
    title: "儿童有声书 & 故事",
    summary: "仅用于归档的说明",
    size: "2GB",
    tags: ["移动", "有声书"],
    publishedAt: "2026-11-28T02:00:00.000Z",
    share: {
      provider: "cmcc",
      url: cmcc("k139"),
      code: "9abc",
      shareKey: "k139",
    },
  });
  assert.throws(
    () => parseTelegramChannelPage(content, "otherchannel"),
    /其他频道/,
  );
  assert.throws(
    () => parseTelegramChannelPage("访问被限制", "yunpan139"),
    /无法读取/,
  );
});

test("公开夸克频道接受大小写不同的分页地址，分离夸克链接和正文", () => {
  const html = `<link rel="prev" href="/s/Quark_Movies?before=160">
    <div data-post="Quark_Movies/160">
    <div class="tgme_widget_message_text">名称：样片<br>描述：测试摘要<br>夸克：<a href="https://pan.quark.cn/s/test160">夸克链接</a><br>📁 大小：1.8G/集<br>🏷 标签： #剧情</div></div>`;
  const channel = normalizeTelegramChannel("https://t.me/s/Quark_Movies");
  assert.equal(channel, "quark_movies");
  const result = parseTelegramChannelPage(html, channel);
  assert.equal(result.before, 160);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].summary, "测试摘要");
  assert.equal(result.items[0].size, "1.8G/集");
  assert.equal(result.items[0].share.provider, "quark");
});

test("Telegram 窗口按所选频道采集夸克资源，当前页归档和建分享后可采集更早一页", async () => {
  const url = "https://web.telegram.org/k/#-2726412745";
  const channel = "web-2726412745";
  const message = (id: number, key: string) => ({
    id,
    text: "名称：电影样本\n大小：2GB\n提取码：8abc",
    links: [`https://pan.quark.cn/s/${key}`],
    timestamp: 1_780_000_000,
  });
  const snapshot: TelegramWebSnapshot = {
    chatId: "2726412745",
    title: "夸克资源",
    messages: [message(100, "film100")],
  };
  assert.throws(
    () => parseTelegramWebSnapshot({ ...snapshot, chatId: "2726412746" }, channel),
    /当前频道/,
  );
  const calls: string[] = [];
  let beginRead!: () => void;
  let finishRead!: () => void;
  const reading = new Promise<void>((resolve) => { beginRead = resolve; });
  const releaseRead = new Promise<void>((resolve) => { finishRead = resolve; });
  const f = await fixture({}, {
    telegramFetch: async () => assert.fail("登录频道不能请求公开页"),
    telegramWebSession: {
      open: async (source) => { calls.push(`open:${source}`); },
      read: async (source) => {
        calls.push(`read:${source}`);
        beginRead();
        await releaseRead;
        return snapshot;
      },
    },
  });
  try {
    const added = await telegramCall(f.app, "telegram.add", { url });
    assert.equal(added.channel, channel);
    assert.equal(added.createShares, true);
    assert.equal(await telegramCall(f.app, "telegram.openWeb", { channel }), true);
    await telegramCall(f.app, "telegram.configure", {
      channel, accountId: f.account.id, directory: "", enabled: true,
    });
    await tick(f.app.telegram);
    assert.deepEqual(calls, [`open:${channel}`], "定时器不读取登录窗口");
    const collect = telegramCall(f.app, "telegram.collect", { channel });
    await reading;
    assert.equal(f.app.snapshot().telegramTasks[0]?.phase, "collecting");
    finishRead();
    assert.deepEqual(await collect, { found: 1 });
    assert.deepEqual(f.app.snapshot().telegramTasks, [
      { channel, title: snapshot.title, phase: "queued", pending: 1, jobIds: [] },
    ]);
    const [source] = (await telegramCall(f.app, "telegram.channels"))
      .filter((item) => item.channel === channel);
    assert.equal(source.title, snapshot.title);
    assert.deepEqual(source.providers, ["quark"]);
    assert.equal(source.nextCheckAt, null);
    assert.equal(source.historyAvailable, false);
    await assert.rejects(telegramCall(f.app, "telegram.collect", { channel }), /当前一页仍在处理/);
    const inspect = f.provider.inspect.bind(f.provider);
    f.provider.inspect = async (account, share, ...args) => {
      assert.equal(share.code, "8abc");
      return inspect(account, share, ...args);
    };
    await tick(f.app.telegram);
    const [job] = f.app.repo.jobs(true);
    assert.deepEqual(f.app.snapshot().telegramTasks[0].jobIds, [job.id]);
    await f.app.queue.execute(job.id);
    assert.equal(f.app.snapshot().telegramTasks[0]?.phase, "sharing");
    await assert.rejects(telegramCall(f.app, "telegram.collect", { channel }), /当前一页仍在处理/);
    await tick(f.app.telegram);
    const copy = f.app.repo.getCopy(job.copyId);
    assert.match(copy.directory, /^\/盘序资源\//);
    assert(copy.verifiedAt);
    assert(copy.shareVerifiedAt);
    assert.equal(copy.shareUrl, f.provider.ownUrl);
    const archived = f.app.repo.getResource(job.resourceId);
    assert.equal(archived.category, "影视");
    assert.equal(archived.telegramPostUrl, url);
    assert.deepEqual(f.app.snapshot().telegramTasks, []);
    assert.deepEqual(await telegramCall(f.app, "telegram.collect", { channel }), { found: 0 });
    snapshot.messages = [message(80, "film80")];
    assert.deepEqual(await telegramCall(f.app, "telegram.collect", { channel }), { found: 1 });
    assert.equal(f.provider.transfers, 1);
    assert.equal(f.provider.shares, 1);
  } finally {
    finishRead();
    await f.cleanup();
  }
});

test("电报自动转存接受大资源，旧频道限额不触发文件夹递归读取", async () => {
  const channel = "quark_archive";
  const url = (key: string) => `https://pan.quark.cn/s/${key}`;
  const f = await fixture({}, {
    telegramFetch: async () => new Response(page(null,
      post(channel, 101, "大文件电影", url("declared")).replace("2GB", "32 GB"),
      post(channel, 102, "电影文件夹", url("nested")).replace("2GB", "未知"),
    )),
  });
  try {
    await telegramCall(f.app, "telegram.add", { url: `https://t.me/${channel}` });
    f.app.db.run("UPDATE telegram_channels SET max_size_gb=1 WHERE channel=?", channel);
    const settings = await telegramCall(f.app, "telegram.configure", {
      channel, accountId: f.account.id, directory: "", enabled: true,
    });
    assert(settings.enabled);
    assert(!("maxSizeGb" in settings));
    const read: string[] = [];
    f.provider.inspect = async (_account, share, parent = "0", number = 1) => {
      assert.equal(parent, "0", "单条大小核算不应展开分享子目录");
      read.push(`${share.shareKey}:${parent}:${number}`);
      const top = share.shareKey === "nested"
        ? { ...file, id: "folder", isDirectory: true, size: null }
        : { ...file, size: 32 * 1024 ** 3 };
      return { shareKey: share.shareKey, title: "独立制作资料", files: [top], parentId: parent, page: number, hasMore: false };
    };
    const provider: DriveProvider = f.provider;
    provider.transfer = async (_account, _share, selected) => {
      assert.equal(selected.length, 1);
      f.provider.transfers++;
      f.provider.actual = selected.map((entry) => ({ ...entry, id: "owned", parentId: "target-folder" }));
      return { taskId: "task-1" };
    };
    for (let index = 0; index < 2; index++) {
      await tick(f.app.telegram);
      const job = f.app.repo.jobs(true).find((entry) => entry.stage === "queued");
      assert(job);
      await f.app.queue.execute(job.id);
      assert.equal(f.app.repo.getJob(job.id).stage, "completed");
      f.provider.actual = [];
    }
    assert.deepEqual(read.sort(), ["declared:0:1", "nested:0:1"]);
    const items = (await telegramCall(f.app, "telegram.items", { channel, page: 1 })).items;
    assert.deepEqual(items.map((item) => item.state), ["archived", "archived"]);
    assert.equal(f.provider.transfers, 2);
  } finally {
    await f.cleanup();
  }
});

test("频道预览、补齐增量间隔、单独回采与频道管理只读取公开页", async () => {
  const existing = post("yunpan139", 80, "儿童有声剧", cmcc("initial80"));
  const requests: string[] = [];
  const responses = [
    page(80, existing),
    page(90, post("yunpan139", 90, "办公配色表", cmcc("latest90"))),
    page(80, existing, post("yunpan139", 84, "参考色谱", cmcc("between84"))),
    page(null, post("yunpan139", 72, "早期图录", cmcc("older72"))),
  ];
  const f = await fixture(
    {},
    {
      telegramFetch: async (url) => {
        requests.push(new URL(url).search);
        return new Response(responses.shift());
      },
    },
  );
  try {
    const channels = await telegramCall(f.app, "telegram.channels");
    assert.equal(channels[0].channel, "yunpan139");
    assert.equal(channels[0].enabled, false);
    const added = await telegramCall(f.app, "telegram.add", {
      url: "https://t.me/public_archive",
    });
    assert.equal(added.channel, "public_archive");
    const unsupported = (await f.app.invoke("account.add", {
      provider: "baidu", alias: "不支持采集的账号",
    })) as Account;
    await f.app.invoke("account.check", { id: unsupported.id });
    await assert.rejects(
      telegramCall(f.app, "telegram.configure", {
        channel: "yunpan139",
        accountId: unsupported.id,
        enabled: true,
        directory: "/资料",
      }),
      { code: "TELEGRAM_ACCOUNT_REQUIRED" },
    );
    for (const history of [false, false, false, true])
      assert.deepEqual(
        await telegramCall(f.app, "telegram.collect", {
          channel: "yunpan139",
          history,
        }),
        { found: 1 },
      );
    assert.deepEqual(requests, ["", "", "?before=90", "?before=80"]);
    assert.equal(
      (
        await telegramCall(f.app, "telegram.items", {
          channel: "yunpan139",
          page: 1,
        })
      ).total,
      4,
    );
    assert.equal(
      (await telegramCall(f.app, "telegram.channels"))[0].historyAvailable,
      false,
    );
    assert.equal(f.provider.transfers, 0);
    assert.equal(f.app.repo.resourceTotals().resources, 0);
  } finally {
    await f.cleanup();
  }
});

test("移动云盘私有转存保留断点、跨帖去重、低用量 AI 分类并延迟入库", async () => {
  let requestedCode = "";
  const aiCalls: Record<string, any>[] = [];
  const rendered = page(
    null,
    post(
      "yunpan139",
      100,
      "窗边的石头",
      cmcc("archive100") + "?password=8abc",
      "#岩石",
    ),
    post("yunpan139", 101, "另一条相同分享", cmcc("archive100")),
    post("yunpan139", 105, "同链接的历史帖子", cmcc("archive100")),
    post("yunpan139", 102, "儿童有声剧合集", cmcc("archive102"), "#有声剧"),
    post("yunpan139", 103, "职业履历资料", cmcc("archive103"), "#求职"),
    post("yunpan139", 104, "其他云盘资料", "https://pan.quark.cn/s/other104"),
  );
  const f = await fixture(
    {},
    {
      telegramFetch: async () => new Response(rendered),
      openrouterFetch: async (_url, init) => {
        const payload = JSON.parse(String(init.body));
        aiCalls.push(payload);
        return Response.json({
          choices: [
            { finish_reason: "stop", message: { content: '{"c":[12,8]}' } },
          ],
          usage: { cost: 0.00001 },
        });
      },
    },
  );
  try {
    await f.app.secrets.set("openrouter", "test-key");
    f.app.db.setSetting("aiModels", { analysis: "test/classifier" });
    f.app.db.setSetting("modelCatalog", [
      {
        id: "test/classifier",
        structured: true,
        reasoningEfforts: ["low"],
        promptPrice: 0.000001,
        completionPrice: 0.000002,
      },
    ]);
    f.app.db.setSetting("dailyAiBudgetMicros", 100_000);
    const account = (await f.app.invoke("account.add", {
      provider: "cmcc",
      alias: "资料云盘",
    })) as Account;
    await f.app.invoke("account.check", { id: account.id });
    await telegramCall(f.app, "telegram.collect", { channel: "yunpan139" });
    assert.equal(
      f.app.db.get<{ n: number }>(
        "SELECT COUNT(*) n FROM secrets WHERE key LIKE 'telegram:source:%'",
      )?.n,
      1,
    );
    assert.equal(
      f.app.db.get<{ n: number }>(
        "SELECT COUNT(*) n FROM telegram_resource_items WHERE source_url LIKE '%8abc%'",
      )?.n,
      0,
    );
    await telegramCall(f.app, "telegram.configure", {
      channel: "yunpan139",
      accountId: account.id,
      enabled: true,
      directory: "/电报",
    });

    const inspect = f.provider.inspect.bind(f.provider);
    f.provider.inspect = async (account, share, ...args) => {
      if (share.shareKey === "archive100") requestedCode = share.code;
      return inspect(account, share, ...args);
    };
    await tick(f.app.telegram);
    assert.equal(f.app.repo.resourceTotals().resources, 0);
    const jobs = f.app.repo.jobs(true);
    const job = jobs[0];
    f.provider.failTransfer = true;
    await f.app.queue.execute(job.id);
    assert.equal(f.app.repo.getJob(job.id).checkpoint, "transfer_requested");
    assert.equal(f.app.repo.resourceTotals().resources, 0);
    assert.equal(requestedCode, "8abc");
    f.provider.failTransfer = false;
    await f.app.queue.execute(job.id);
    const copy = f.app.repo.getCopy(job.copyId);
    assert.equal(copy.status, "recorded");
    assert.equal(copy.shareUrl, null);
    assert.match(copy.directory, /^\/电报\//);
    assert.equal(f.provider.transfers, 1);
    assert.equal(f.provider.shares, 0);
    assert.equal(
      f.app.repo.getResource(job.resourceId).telegramPostUrl,
      "https://t.me/yunpan139/100",
    );
    f.provider.actual = [];
    await tick(f.app.telegram);
    const next = f.app.repo.jobs(true)[0];
    assert.equal(next.stage, "queued", "已入库的重复链接不占下一轮调度");
    assert.notEqual(next.id, job.id);
    await f.app.queue.execute(next.id);
    f.provider.actual = [];
    await tick(f.app.telegram);
    await f.app.queue.execute(f.app.repo.jobs(true)[0].id);
    f.app.db.run(
      "UPDATE jobs SET updated_at='2020-01-01T00:00:00.000Z' WHERE stage='completed'",
    );
    await tick(f.app.telegram);
    await tick(f.app.telegram);
    assert.equal(aiCalls.length, 1);
    assert.equal(aiCalls[0].max_tokens, 96);
    assert.deepEqual(aiCalls[0].reasoning, { enabled: false });
    const clues = aiCalls[0].messages[1].content;
    assert.doesNotMatch(clues, /https|8abc|仅用于归档的说明/);
    assert.match(clues, /窗边的石头/);
    assert.match(clues, /职业履历资料/);
    const items = (
      await telegramCall(f.app, "telegram.items", {
        channel: "yunpan139",
        page: 1,
      })
    ).items;
    const byTitle = Object.fromEntries(items.map((item) => [item.title, item]));
    assert.equal(byTitle["窗边的石头"].category, "生活兴趣");
    assert.equal(byTitle["职业履历资料"].category, "求职与运营");
    assert.equal(byTitle["儿童有声剧合集"].category, "音乐音频");
    assert.equal(byTitle["另一条相同分享"].state, "duplicate");
    assert.equal(byTitle["另一条相同分享"].duplicateMatch, "archived");
    assert.equal(byTitle["同链接的历史帖子"].duplicateMatch, "archived");
    const activity = await telegramCall(f.app, "telegram.activity", {
      channel: "yunpan139",
      includeLogs: true,
    });
    assert(activity.logs.some((log) =>
      log.message === "同链接已入库，跳过重复转存 · 另一条相同分享",
    ));
    assert.equal(byTitle["其他云盘资料"].state, "pending");
    assert.equal(f.provider.transfers, 3);
    assert.equal(f.provider.shares, 0);
    assert.equal(f.app.repo.resourceTotals().resources, 3);
    assert.equal(
      f.app.db.get<{ n: number }>(
        "SELECT COUNT(*) n FROM api_calls WHERE phase='telegram_resource_category' AND status='success'",
      )?.n,
      1,
    );
  } finally {
    await f.cleanup();
  }
});

test("暂停自动采集时只转存选中条目，实时日志与费用沿用真实回执口径", async () => {
  const f = await fixture(
    {},
    {
      telegramFetch: async () =>
        new Response(
          page(
            null,
            post("yunpan139", 201, "山间的岩层图册", cmcc("rocks201"), "#岩层"),
            post(
              "yunpan139",
              202,
              "儿童有声剧合集",
              cmcc("audio202"),
              "#有声剧",
            ),
          ),
        ),
      openrouterFetch: async () =>
        Response.json({
          choices: [
            { finish_reason: "stop", message: { content: '{"c":[3]}' } },
          ],
          usage: { cost: 0.000021 },
        }),
    },
  );
  try {
    await f.app.secrets.set("openrouter", "test-key");
    f.app.db.setSetting("aiModels", { analysis: "test/classifier" });
    const account = (await f.app.invoke("account.add", {
      provider: "cmcc",
      alias: "本人",
    })) as Account;
    await f.app.invoke("account.check", { id: account.id });
    const [channel] = await telegramCall(f.app, "telegram.channels");
    assert.equal(channel.directory, "/盘序资源");
    assert.equal(channel.enabled, false);
    await telegramCall(f.app, "telegram.collect", { channel: channel.channel });
    const read = { channel: channel.channel, page: 1 };
    const { items } = await telegramCall(f.app, "telegram.items", read);
    const selected = items.find((item) => item.title === "山间的岩层图册")!;
    const input = {
      channel: channel.channel,
      accountId: account.id,
      itemId: selected.id,
      directory: "",
    };
    const receipt = await telegramCall(f.app, "telegram.transferOne", input);
    assert.equal(receipt.state, "queued");
    assert.deepEqual(
      await telegramCall(f.app, "telegram.transferOne", input),
      receipt,
    );
    const activeJob = f.app.repo.getJob(receipt.jobId!);
    assert.match(
      f.app.repo.getCopy(activeJob.copyId).directory,
      /^\/盘序资源\//,
    );
    await f.app.queue.execute(activeJob.id);
    await tick(f.app.telegram);
    const byTitle = Object.fromEntries(
      (await telegramCall(f.app, "telegram.items", read)).items.map((item) => [
        item.title,
        item,
      ]),
    );
    assert.equal(byTitle["山间的岩层图册"].category, "图书文献");
    assert.equal(byTitle["山间的岩层图册"].state, "archived");
    assert.equal(byTitle["儿童有声剧合集"].state, "pending");
    assert.equal(f.provider.transfers, 1);
    assert.equal(f.provider.shares, 0);
    const activity = await telegramCall(f.app, "telegram.activity", {
      channel: channel.channel,
      includeLogs: true,
    });
    assert.deepEqual(
      { ...activity.fees },
      {
        todayMicros: 21,
        totalMicros: 21,
        pending: 0,
      },
    );
    for (const expected of [
      "开始采集",
      "新增 2 条",
      "已加入转存队列",
      "开始转存",
      "文件已核验并入库",
      "正在判断分类",
      "分类 图书文献",
    ])
      assert(
        activity.logs.some((log) => log.message.includes(expected)),
        expected,
      );

    const preview = await f.app.invoke("resource.deletePreview", {
      resourceId: activeJob.resourceId,
    }) as IpcValue<"resource.deletePreview">;
    await f.app.invoke("resource.remove", {
      token: preview.token,
      mode: "local",
      confirmed: true,
    });
    await tick(f.app.telegram);
    const removed = (await telegramCall(f.app, "telegram.items", read)).items
      .find((item) => item.id === selected.id)!;
    assert.equal(removed.state, "failed");
    assert.equal(removed.jobId, null);
    assert.equal(removed.resourceId, null);

    const reimported = await telegramCall(f.app, "telegram.transferOne", input);
    assert.equal(reimported.state, "queued");
    assert.ok(reimported.jobId);
    assert.notEqual(reimported.jobId, activeJob.id);
    assert.deepEqual(
      await telegramCall(f.app, "telegram.transferOne", input),
      reimported,
    );
    const replacement = f.app.repo.getJob(reimported.jobId);
    assert.notEqual(replacement.resourceId, activeJob.resourceId);
    assert.equal(
      f.app.repo.getResource(replacement.resourceId).telegramPostUrl,
      selected.postUrl,
    );
  } finally {
    await f.cleanup();
  }
});

test("自动任务跳过部分转存和超限，保留去重记录，继续入库并分享后面的资源", async () => {
  const f = await fixture(
    {},
    {
      telegramFetch: async () =>
        new Response(
          page(
            null,
            post(
              "yunpan139",
              301,
              "待核对有声书",
              cmcc("partial301"),
              "#有声书",
            ),
            post("yunpan139", 302, "超限有声书", cmcc("oversized302"), "#有声书"),
            post("yunpan139", 303, "超限有声书的旧帖", cmcc("oversized302"), "#有声书"),
            post("yunpan139", 304, "归档有声书", cmcc("archive304"), "#有声书"),
          ),
        ),
    },
  );
  try {
    const account = (await f.app.invoke("account.add", {
      provider: "cmcc",
      alias: "本人",
    })) as Account;
    await f.app.invoke("account.check", { id: account.id });
    const [channel] = await telegramCall(f.app, "telegram.channels");
    assert.equal(channel.createShares, false);
    await telegramCall(f.app, "telegram.configure", {
      channel: channel.channel,
      accountId: account.id,
      directory: "/盘序资源",
      enabled: true,
      createShares: true,
    });
    const poll = f.provider.poll.bind(f.provider);
    f.provider.poll = async () => {
      throw new AppError(
        "PARTIAL_SUCCESS",
        "移动云盘转存未全部完成，请核对目标文件。",
        true,
      );
    };
    await tick(f.app.telegram);
    const first = f.app.repo.jobs(true)[0];
    await f.app.queue.execute(first.id);
    assert.equal(f.app.repo.getJob(first.id).stage, "needs_review");
    assert.equal(f.app.repo.getJob(first.id).checkpoint, "remote_task");
    assert.equal(f.app.repo.jobMetadata(first.id).errorCode, "PARTIAL_SUCCESS");
    // Existing workspaces have the same provider message but no structured error code.
    f.app.db.run(
      "UPDATE jobs SET metadata=json_remove(metadata,'$.errorCode') WHERE id=?",
      first.id,
    );
    f.provider.poll = poll;
    f.provider.actual = [];
    const provider: DriveProvider = f.provider;
    provider.assertArchiveTransferSize = async (_account, source) => {
      if (source.shareKey === "oversized302")
        throw new AppError("ARCHIVE_TRANSFER_BATCH_REQUIRED", "等待分批处理。");
    };
    f.app.telegram.transferSettled(first.id);
    assert.equal(f.app.repo.getJob(first.id).checkpoint, telegramSkippedCheckpoint);
    assert.deepEqual(f.app.repo.jobMetadata(first.id).telegramSkippedFrom, {
      stage: "needs_review", checkpoint: "remote_task",
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const oversized = f.app.repo.jobs(true).find((job) => job.stage === "queued")!;
    assert.ok(oversized, "原任务结束后立即派发下一条");
    await f.app.queue.execute(oversized.id);
    assert.equal(f.app.repo.getJob(oversized.id).stage, "failed");
    f.app.telegram.transferSettled(oversized.id);
    assert.equal(f.app.repo.getCopy(oversized.copyId).folderId, null);
    assert.equal(f.provider.transfers, 1);
    const items = await telegramCall(f.app, "telegram.items", {
      channel: channel.channel,
      page: 1,
    });
    assert.equal(items.items.find((item) => item.jobId === oversized.id)?.state, "skipped");
    const activity = await telegramCall(f.app, "telegram.activity", {
      channel: channel.channel,
    });
    assert.deepEqual({ ...activity.queue }, { pending: 2, active: 0, needsBatch: 0 });
    assert.equal(f.app.repo.resourceTotals().attentionJobs, 0);
    assert(!f.app.repo.jobs().some(job => job.id === oversized.id || job.id === first.id));
    await assert.rejects(f.app.invoke("job.retry", { id: oversized.id }), { code: "TELEGRAM_TRANSFER_SKIPPED" });

    await tick(f.app.telegram);
    const repeated = (await telegramCall(f.app, "telegram.items", {
      channel: channel.channel,
      page: 1,
    })).items.find((item) => item.title === "超限有声书的旧帖");
    assert.equal(repeated?.state, "duplicate");
    assert.equal(repeated.duplicateMatch, "failed");
    assert.equal(repeated.resourceId, oversized.resourceId);
    const { logs } = await telegramCall(f.app, "telegram.activity", {
      channel: channel.channel,
      includeLogs: true,
    });
    assert(logs.some((log) =>
      log.message === "同链接原转存未完成，跳过重复转存 · 超限有声书的旧帖",
    ));

    f.provider.ownUrl = cmcc("own304");
    f.provider.findOwnShare = async () => assert.fail("首次电报建分享无需读取历史");
    const createShare = f.provider.createShare.bind(f.provider);
    f.provider.createShare = async (...args) => ({
      ...await createShare(...args),
      manifestVerified: true,
    });
    f.provider.verifyShare = async () => assert.fail("建链回执中已核验文件清单");
    const second = f.app.repo.jobs(true)[0];
    assert.equal(second.stage, "queued", "原任务未完成的重复链接也不占下一轮调度");
    assert.notEqual(second.id, first.id);
    await f.app.queue.execute(second.id);
    assert.equal(f.app.repo.getCopy(second.copyId).status, "recorded");
    assert.equal(f.provider.shares, 0);
    await tick(f.app.telegram);
    await tick(f.app.telegram);
    const saved = f.app.repo.getCopy(second.copyId);
    assert.equal(saved.shareUrl, cmcc("own304"));
    assert(saved.shareVerifiedAt);
    assert.equal(
      f.app.repo.getResource(second.resourceId).category,
      "音乐音频",
    );
    assert.equal(f.app.repo.getJob(first.id).stage, "cancelled");
    assert.equal(f.provider.transfers, 2);
    assert.equal(f.provider.shares, 1);
    let running = true;
    const deletion = new ResourceDeletion({
      repo: f.app.repo,
      driveFiles: f.app.driveFiles,
      hasRunningJobs: () => running,
      changed: () => {},
    });
    const unrelated = deletion.preview(second.resourceId);
    await assert.rejects(
      deletion.remove({ token: unrelated.token, mode: "local", confirmed: true }),
      { code: "ACTIVE_JOBS" },
    );
    running = false;
    const removable = deletion.preview(first.resourceId);
    const removed = await deletion.remove({
      token: removable.token,
      mode: "local",
      confirmed: true,
    });
    assert.equal(removed.state, "deleted");
    assert.equal(f.provider.transfers, 2);
    assert.equal(f.provider.shares, 1);
  } finally {
    await f.cleanup();
  }
});

test("电报专用目录的创建回执丢失后，从原目录恢复且只转存一次", async () => {
  const f = await fixture({}, {
    telegramFetch: async () => new Response(page(
      null, post("yunpan139", 351, "恢复目录有声书", cmcc("archive351")),
    )),
  });
  try {
    const account = (await f.app.invoke("account.add", { provider: "cmcc", alias: "本人" })) as Account;
    await f.app.invoke("account.check", { id: account.id });
    await telegramCall(f.app, "telegram.configure", {
      channel: "yunpan139", accountId: account.id, directory: "/盘序资源", enabled: true,
    });
    await tick(f.app.telegram);
    const job = f.app.repo.jobs(true)[0];
    const folderName = f.app.repo.getCopy(job.copyId).directory.split("/").at(-1)!;
    const provider: DriveProvider = f.provider;
    const list = provider.list.bind(provider);
    let requests = 0;
    let visible = false;
    provider.prepareArchiveFolder = async () => async () => {
      assert.equal(f.app.repo.jobMetadata(job.id).archiveFolderRequested, true);
      requests++;
      throw new AppError("UNCERTAIN_REMOTE_RESULT", "目标目录回执丢失。", true);
    };
    provider.list = async (owner, folderId) => {
      const folder = (id: string, name: string) => ({ id, name, parentId: folderId, isDirectory: true, size: null });
      if (folderId === "0") return [folder("parent", "盘序资源")];
      if (folderId === "parent") return visible ? [folder("created", folderName)] : [];
      return list(owner, folderId);
    };
    await f.app.queue.execute(job.id);
    assert.equal(f.app.repo.getJob(job.id).stage, "needs_review");
    await f.app.invoke("job.retry", { id: job.id });
    await f.app.queue.execute(job.id);
    assert.equal(f.app.repo.getJob(job.id).errorCode, "ARCHIVE_FOLDER_UNCONFIRMED");
    assert.equal(f.provider.transfers, 0);
    visible = true;
    await f.app.invoke("job.retry", { id: job.id });
    await f.app.queue.execute(job.id);
    assert.equal(f.app.repo.getJob(job.id).stage, "completed");
    assert.equal(f.app.repo.getCopy(job.copyId).folderId, "created");
    assert.equal(f.app.repo.jobMetadata(job.id).archiveFolderRequested, undefined);
    assert.equal(requests, 1);
    assert.equal(f.provider.transfers, 1);
  } finally {
    await f.cleanup();
  }
});

test("清理历史电报任务只跳过该频道失败的原任务并保留来源及副本", async () => {
  const f = await fixture({}, {
    telegramFetch: async () => new Response(page(null, post("yunpan139", 380, "手工测试资料", cmcc("archive380")))),
  });
  try {
    const account = (await f.app.invoke("account.add", { provider: "cmcc", alias: "本人" })) as Account;
    await f.app.invoke("account.check", { id: account.id });
    await telegramCall(f.app, "telegram.collect", { channel: "yunpan139" });
    const { items } = await telegramCall(f.app, "telegram.items", { channel: "yunpan139", page: 1 });
    const { jobId } = await telegramCall(f.app, "telegram.transferOne", {
      channel: "yunpan139", accountId: account.id, directory: "/盘序资源", itemId: items[0].id,
    });
    f.provider.failTransfer = true;
    await f.app.queue.execute(jobId!);
    const job = f.app.repo.getJob(jobId!);
    const copy = f.app.repo.getCopy(job.copyId);
    f.app.telegram.transferSettled(job.id);
    assert.equal(f.app.repo.getJob(job.id).stage, "needs_review", "手动任务仍保留人工恢复");
    assert.deepEqual(clearTelegramBacklog(f.app.db, "other_channel"), { oversized: 0, abnormal: 0, skippedShares: 0 });
    assert.deepEqual(clearTelegramBacklog(f.app.db, "yunpan139"), { oversized: 0, abnormal: 1, skippedShares: 0 });
    assert.deepEqual(clearTelegramBacklog(f.app.db, "yunpan139"), { oversized: 0, abnormal: 0, skippedShares: 0 });
    assert.equal(f.app.repo.getJob(job.id).checkpoint, telegramSkippedCheckpoint);
    assert.deepEqual(f.app.repo.getCopy(job.copyId), copy);
    const after = (await telegramCall(f.app, "telegram.items", { channel: "yunpan139", page: 1 })).items[0];
    assert.equal(after.state, "skipped");
    assert.equal(after.resourceId, job.resourceId);
  } finally {
    await f.cleanup();
  }
});

test("自动历史回采保留分页游标，零资源页继续翻页，历史回采不改变新消息计划", async () => {
  const requests: string[] = [];
  const responses = new Map([
    ["", page(600, post("yunpan139", 600, "近期有声书", cmcc("newest")))],
    [
      "?before=600",
      page(580, post("yunpan139", 580, "频道公告", "https://example.com/news")),
    ],
    [
      "?before=580",
      page(560, post("yunpan139", 560, "较早有声书", cmcc("previous"))),
    ],
    [
      "?before=560",
      page(null, post("yunpan139", 540, "最早有声书", cmcc("oldest"))),
    ],
  ]);
  const f = await fixture(
    {},
    {
      telegramFetch: async (url) => {
        const query = new URL(url).search;
        requests.push(query);
        const response = responses.get(query);
        assert(response, "历史请求使用服务端给出的下一页游标");
        return new Response(response);
      },
    },
  );
  try {
    const account = (await f.app.invoke("account.add", {
      provider: "cmcc",
      alias: "本人",
    })) as Account;
    await f.app.invoke("account.check", { id: account.id });
    await telegramCall(f.app, "telegram.configure", {
      channel: "yunpan139",
      accountId: account.id,
      enabled: true,
      directory: "/盘序资源",
      createShares: true,
      backfillHistory: true,
    });
    await tick(f.app.telegram);
    const [afterLatest] = await telegramCall(f.app, "telegram.channels");
    assert(
      afterLatest.nextCheckAt &&
        afterLatest.lastCheckedAt &&
        afterLatest.historyAvailable,
    );
    const allowHistory = () =>
      f.app.db.run(
        "UPDATE telegram_channels SET next_history_at=NULL WHERE channel='yunpan139'",
      );
    allowHistory();
    await tick(f.app.telegram);
    assert.deepEqual(requests, [""], "上一页仍在转存队列时不翻页");
    f.provider.ownUrl = cmcc("own-test");
    await f.app.queue.execute(f.app.repo.jobs(true)[0].id);
    await tick(f.app.telegram);
    assert.deepEqual(requests, [""], "同页任务待建分享时先完成建分享");
    assert.equal(f.provider.shares, 1);
    await tick(f.app.telegram);
    assert.equal(requests.at(-1), "?before=600");
    allowHistory();
    await tick(f.app.telegram);
    assert.equal(requests.at(-1), "?before=580");
    allowHistory();
    await tick(f.app.telegram);
    assert.equal(requests.at(-1), "?before=580");
    f.provider.actual = [];
    await f.app.queue.execute(f.app.repo.jobs(true)[0].id);
    await tick(f.app.telegram);
    await tick(f.app.telegram);
    assert.deepEqual(requests, [
      "",
      "?before=600",
      "?before=580",
      "?before=560",
    ]);
    const [afterHistory] = await telegramCall(f.app, "telegram.channels");
    assert.equal(afterHistory.historyAvailable, false);
    assert.equal(afterHistory.nextCheckAt, afterLatest.nextCheckAt);
    assert.equal(afterHistory.lastCheckedAt, afterLatest.lastCheckedAt);
    assert(afterHistory.lastHistoryAt);
    const captured = await telegramCall(f.app, "telegram.items", {
      channel: "yunpan139",
      page: 1,
    });
    assert.deepEqual(
      captured.items.map((item) => item.title),
      ["近期有声书", "较早有声书", "最早有声书"],
    );
    const activity = await telegramCall(f.app, "telegram.activity", {
      channel: "yunpan139",
      includeLogs: true,
    });
    assert(
      activity.logs.some(
        (log) => log.message === "旧帖页已读取，新增 0 条采集记录",
      ),
    );
    assert(
      activity.logs.some((log) => log.message.includes("已到最早的公开消息")),
    );
  } finally {
    await f.cleanup();
  }
});

test("已采集的旧迅雷记录从原帖取码，使用迅雷账号转存、分类并建分享", async () => {
  const channel = "yunpanxunlei";
  const postId = 801;
  const original = "https://pan.xunlei.com/s/audio801";
  const rendered = page(801, post(channel, postId, "迅雷有声书", `${original}?pwd=2abc`, "#有声书"));
  const requests: string[] = [];
  const f = await fixture({}, { telegramFetch: async (url) => {
    requests.push(new URL(url).search);
    return new Response(rendered);
  } });
  try {
    await telegramCall(f.app, "telegram.add", { url: `https://t.me/s/${channel}` });
    await telegramCall(f.app, "telegram.collect", { channel });
    const [item] = (await telegramCall(f.app, "telegram.items", { channel, page: 1 })).items;
    assert.equal(await f.app.secrets.get(`telegram:source:${item.id}`), "2abc");
    assert.equal(item.state, "pending");
    f.app.secrets.remove(`telegram:source:${item.id}`);
    f.app.db.run("UPDATE telegram_resource_items SET disposition='unsupported' WHERE id=?", item.id);
    const cmccAccount = await f.app.invoke("account.add", { provider: "cmcc", alias: "移动" }) as Account;
    const xunleiAccount = await f.app.invoke("account.add", { provider: "xunlei", alias: "迅雷" }) as Account;
    await f.app.invoke("account.check", { id: cmccAccount.id });
    await f.app.invoke("account.check", { id: xunleiAccount.id });
    const settings = { channel, directory: "/盘序资源", enabled: true, createShares: true, backfillHistory: true };
    await assert.rejects(telegramCall(f.app, "telegram.configure", { ...settings, accountId: cmccAccount.id }), {
      code: "TELEGRAM_ACCOUNT_PROVIDER_MISMATCH",
    });
    const source = await telegramCall(f.app, "telegram.configure", { ...settings, accountId: xunleiAccount.id });
    assert.deepEqual(source.providers, ["xunlei"]);
    const inspect = f.provider.inspect.bind(f.provider);
    f.provider.inspect = async (account, share, ...args) => {
      assert.equal(account.id, xunleiAccount.id);
      assert.equal(share.code, "2abc");
      return inspect(account, share, ...args);
    };
    f.provider.ownUrl = "https://pan.xunlei.com/s/own801";
    await tick(f.app.telegram);
    assert.deepEqual(requests, ["", "?before=802"]);
    const job = f.app.repo.jobs(true)[0];
    await f.app.queue.execute(job.id);
    await tick(f.app.telegram);
    assert.deepEqual(requests, ["", "?before=802"]);
    const resource = f.app.repo.getResource(job.resourceId);
    const copy = f.app.repo.getCopy(job.copyId);
    assert.equal(resource.category, "音乐音频");
    assert.equal(copy.shareUrl, f.provider.ownUrl);
    assert.match(copy.directory, /^\/盘序资源\//);
    assert.equal(f.provider.transfers, 1);
    assert.equal(f.provider.shares, 1);
  } finally {
    await f.cleanup();
  }
});
