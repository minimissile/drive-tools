import test from "node:test";
import assert from "node:assert/strict";
import type { z } from "zod";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Database } from "../core/database";
import { AppError } from "../core/errors";
import { Repository } from "../core/repository";
import { SearchOperations } from "../core/search";
import type { Operations } from "../core/operations";
import { SecretStore } from "../core/secrets";
import { WebsiteAccounts } from "../core/website-accounts";
import { BrowserEnvironments } from "../core/browser-environments";
import { BrowserEnvironmentQueue } from "../core/browser-environment-queue";
import { TiebaAutocareStore } from "../core/tieba-autocare/store";
import { TiebaPublishing } from "../core/tieba-publishing/service";
import { saveTiebaRepostImages } from "../core/tieba-publishing/repost-images";
import { readResourceCover } from "../core/cover-assets";
import { checkResourcePost } from "../core/tieba-publishing/policy";
import {
  stopTiebaPublishingForBackup,
  tiebaPublishingWriteState,
} from "../core/tieba-publishing/store";
import type { TiebaPublishingRecord } from "../core/tieba-publishing/store";
import { fixture as applicationFixture } from "./helpers";
import { queryMethods } from "../shared/ipc";
import { purposeForCall } from "../shared/ai-models";
import {
  fitTiebaRepostTitle,
  tiebaRepostSaveSchema,
  tiebaRepostTitleKey,
  tiebaRepostTitleUnits,
  tiebaRepostTitleLimit,
  tiebaRepostTransferSchema,
  tiebaPublishingSaveSchema,
  tiebaPublishingSubmitSchema,
  tiebaKeyboardSkinDraftSchema,
  type TiebaRepostCopy,
  type TiebaPublishingSnapshot,
} from "../shared/tieba-publishing";
import type { AppPorts } from "../core/ports";
import type { TiebaTopicPayload } from "../core/tieba/topic-types";
import type { TiebaTopicReceipt } from "../shared/tieba-topics";
import { tiebaThreadUrl } from "../core/tieba/participation-page";

test("身份重新核实后，转帖可用已关注的身份暂停目标，保留养号暂停", async () => {
  const f = await fixture();
  try {
    const target = f.targets.targets()[0];
    const verify = f.ports.websiteSessions!.verify!;
    const blocked = {
      ...target,
      followed: true,
      paused: true,
      pauseCode: "TIEBA_IDENTITY_FAILED",
      pauseReason: "贴吧身份检查未完成",
    };
    f.targets.saveTarget(blocked);
    f.ports.websiteSessions!.verify = async () => ({
      hasSession: false,
      uid: null,
      windowOpen: false,
      error: "身份尚未核实",
      unverified: true,
    });
    await assert.rejects(f.accounts.verify(f.account.id), /身份尚未核实/);
    const input = tiebaRepostSaveSchema.parse({ ...f.input(), threadId: "900" });
    assert.deepEqual(f.service.snapshot().repostTargetIds, []);
    await assert.rejects(f.service.saveRepost(input), /贴吧身份检查未完成/);

    f.ports.websiteSessions!.verify = verify;
    await f.accounts.verify(f.account.id);
    const saved = await f.service.saveRepost(input);
    assert.deepEqual(saved.repostTargetIds, [target.id]);
    assert.equal(saved.drafts[0].status, "ready");
    assert.equal(f.targets.target(target.id)?.paused, true);
    await assert.rejects(f.service.save(f.input()), /贴吧身份检查未完成/);

    f.targets.saveTarget({ ...blocked, pauseCode: "TIEBA_MANUAL_PAUSE" });
    assert.deepEqual(f.service.snapshot().repostTargetIds, []);
    f.targets.saveTarget({ ...blocked, followed: false });
    assert.deepEqual(f.service.snapshot().repostTargetIds, []);
  } finally {
    await f.cleanup();
  }
});

test("评论挂载先核实首帖，再在原账号填稿，核实本人评论后才完成", async () => {
  const f = await fixture();
  try {
    const browser = f.ports.tiebaTopics!;
    const original = f.input();
    const body =
      original.body.split("\n网盘链接：")[0] +
      "使用前可先浏览目录，并选择与学习进度匹配的练习。";
    const expectedBody = `${body}\n\n🔗 👉🏻 见首评`;
    browser.prepareRepost = async (account, uid, topic, checkpoint) => {
      assert.equal(account.id, f.account.id);
      assert.equal(uid, "111");
      assert.equal(topic.body, expectedBody);
      await checkpoint();
    };
    browser.openRepost = async () => assert.fail("主题核实后不应再次打开主题编辑器");
    let commentOpened = false;
    let authorUid = "999";
    browser.prepareRepostComment = async (account, uid, comment) => {
      assert.equal(account.id, f.account.id);
      assert.equal(uid, "111");
      assert.equal(comment.threadId, "1000");
      assert.equal(comment.body, "https://pan.baidu.com/s/1Owned?pwd=a1b2");
      commentOpened = true;
    };
    browser.reconcileRepostComment = async (_account, _uid, comment) => ({
      status: "verified",
      threadId: comment.threadId,
      postId: "10002",
      url: tiebaThreadUrl(comment.threadId, "10002"),
      authorUid,
      body: comment.body,
      checkedAt: "2026-11-07T02:00:00Z",
      message: "",
    });
    const input = tiebaRepostSaveSchema.parse({
      ...original,
      threadId: "900",
      body,
      linkPlacement: "comment",
    });
    let snapshot: TiebaPublishingSnapshot = await f.service.saveRepost(input);
    const id = snapshot.savedDraftId!;
    assert.equal(snapshot.repostCommentSupported, true);
    const draft = () => snapshot.drafts.find((item) => item.id === id)!;
    assert.equal(draft().status, "ready");
    assert.equal(draft().body, expectedBody);
    snapshot = await f.service.saveRepost(tiebaRepostSaveSchema.parse({
      ...input,
      targetId: original.targetId,
      version: draft().version,
      body: `${expectedBody}\n\n  🔗 👉🏻 见首评  \n`,
    }));
    assert.equal(draft().body, expectedBody);
    snapshot = await f.service.submit({ id, version: draft().version, confirmed: true });
    snapshot = await f.service.reconcile({ id });
    assert.equal(draft().receipt?.status, "verified");
    assert.equal(draft().status, "uncertain");
    assert.equal(f.service.publications()[0].topicVerified, true);
    assert.deepEqual(f.service.publications()[0].driveProviders, ["baidu"]);
    await f.service.openRepost({ id });
    assert.equal(commentOpened, true);
    snapshot = await f.service.reconcile({ id });
    assert.equal(draft().status, "uncertain");
    authorUid = "111";
    snapshot = await f.service.reconcile({ id });
    assert.equal(draft().status, "verified");
    assert.equal(draft().commentReceipt?.postId, "10002");
    assert.equal(f.service.publications().length, 1);
    assert.equal(f.publishes, 0);
    assert.equal(f.reconciles, 1);
  } finally {
    await f.cleanup();
  }
});

test("一键逐吧发表各自稿件，自动等待主帖和首评回执", async () => {
  const f = await fixture();
  try {
    const browser = f.ports.tiebaTopics!;
    browser.automaticRepost = true;
    const [first] = f.targets.targets();
    const second = { ...first, id: "tiebatarget_auto_second", forumId: "101", name: "表格练习" };
    f.targets.saveTarget(second);
    const input = f.input();
    const secondCopy = {
      targetId: second.id,
      title: "表格练习的图表素材",
      body: input.body.split("\n网盘链接：")[0].replace("整理了Excel学习用的练习文档", "想练图表制作的可以从这套表格开始"),
    };
    const actions: string[] = [];
    browser.prepareRepost = async (_account, _uid, topic, checkpoint, verification) => {
      assert.match(topic.body, /见首评$/u);
      const wanted = topic.forumId === second.forumId ? secondCopy : input;
      assert.equal(topic.title, wanted.title);
      assert.ok(topic.body.startsWith(wanted.body.split("\n")[0]));
      assert.ok(verification);
      await checkpoint();
      actions.push(`submit:${topic.forumId}`);
    };
    let mainReads = 0;
    browser.reconcileRepost = async (account, uid, payload, at) => {
      actions.push(`read:${payload.forumId}`);
      if (++mainReads === 1) throw new AppError("TIEBA_TOPIC_LIST", "主题列表尚未完整显示。");
      const receipt = await browser.reconcile(account, uid, { ...payload, images: [] }, at);
      const threadId = payload.forumId === "100" ? "1000" : "2000";
      return { ...receipt, threadId, postId: threadId + "1", url: tiebaThreadUrl(threadId, threadId + "1") };
    };
    browser.prepareRepostComment = async (_account, _uid, comment, submission) => {
      assert.equal(comment.body, "https://pan.baidu.com/s/1Owned?pwd=a1b2");
      await submission!.beforeClick();
      actions.push(`comment:${comment.threadId}`);
    };
    let replyReads = 0;
    browser.reconcileRepostComment = async (_account, uid, comment) => {
      actions.push(`read-comment:${comment.threadId}`);
      if (++replyReads === 1) return null;
      f.advance();
      return {
        status: "verified", threadId: comment.threadId, postId: `${comment.threadId}2`,
        url: tiebaThreadUrl(comment.threadId, `${comment.threadId}2`), authorUid: uid,
        body: comment.body, checkedAt: new Date(Date.parse(comment.submittedAt!) + 1000).toISOString(), message: "",
      };
    };
    const batch = await f.service.saveRepost(tiebaRepostSaveSchema.parse({
      ...input, body: input.body.split("\n网盘链接：")[0], linkPlacement: "comment",
      threadId: "901", targetIds: [first.id, second.id], targetCopies: [secondCopy], draftVersions: [],
    }));
    assert.equal(batch.drafts.find(({ targetId }) => targetId === second.id)?.title, secondCopy.title);
    assert.equal(tiebaRepostSaveSchema.safeParse({
      ...input, threadId: "901", targetIds: [first.id], targetCopies: [secondCopy], draftVersions: [],
    }).success, false);
    const id = batch.savedDraftId!;
    const result = await f.service.submit({ id, version: batch.drafts.find((draft) => draft.id === id)!.version, confirmed: true });
    assert.deepEqual(actions, [
      "submit:100", "read:100", "read:100", "comment:1000", "read-comment:1000", "read-comment:1000",
      "submit:101", "read:101", "comment:2000", "read-comment:2000",
    ]);
    assert.equal(result.busy, false);
    assert.ok(result.drafts.every(({ status, commentReceipt }) => status === "verified" && commentReceipt));
  } finally {
    await f.cleanup();
  }
});

test("自动评论保存独立检查点，验证码后仍待核对时不重发", async () => {
  const f = await fixture();
  try {
    const browser = f.ports.tiebaTopics!;
    browser.automaticRepost = true;
    const actions: string[] = [];
    const input = f.input();
    const body = input.body.split("\n网盘链接：")[0];
    browser.prepareRepost = async (_account, _uid, topic, checkpoint) => {
      assert.equal(topic.body, body + "\n\n🔗 👉🏻 见首评");
      await checkpoint();
      actions.push("topic");
    };
    browser.reconcileRepost = (account, uid, payload, at) =>
      browser.reconcile(account, uid, { ...payload, images: [] }, at);
    let draftId = "";
    browser.prepareRepostComment = async (_account, _uid, comment, submission) => {
      assert.equal(comment.threadId, "1000");
      assert.equal(comment.body, "https://pan.baidu.com/s/1Owned?pwd=a1b2");
      assert.ok(submission);
      await submission.beforeClick();
      actions.push("comment");
      submission.verification(true);
      assert.equal(f.service.snapshot().drafts[0].waitingForVerification, "comment");
      assert.ok(f.service.store.draft(draftId)!.commentSubmittedAt);
      submission.verification(false);
    };
    let visible = false;
    browser.reconcileRepostComment = async (_account, uid, comment) => visible
      ? {
          status: "verified",
          threadId: comment.threadId,
          postId: "10002",
          url: tiebaThreadUrl(comment.threadId, "10002"),
          authorUid: uid,
          body: comment.body,
          checkedAt: "2026-11-07T02:00:00Z",
          message: "",
        }
      : null;
    const saved = await f.service.saveRepost(tiebaRepostSaveSchema.parse({
      ...input, threadId: "902", body, linkPlacement: "comment",
    }));
    draftId = saved.savedDraftId!;
    const result = await f.service.submit({ id: draftId, version: saved.drafts[0].version, confirmed: true });
    assert.equal(result.drafts[0].status, "uncertain");
    assert.equal(result.drafts[0].receipt?.status, "verified");
    assert.equal(result.drafts[0].waitingForVerification, undefined);
    await assert.rejects(
      f.service.submit({ id: draftId, version: result.drafts[0].version, confirmed: true }),
      /只能核对/,
    );
    visible = true;
    const reconciled = await f.service.submit({
      id: draftId, version: result.drafts[0].version, confirmed: true, resumeRepost: {},
    });
    assert.equal(reconciled.drafts[0].status, "verified");
    assert.deepEqual(actions, ["topic", "comment"]);
  } finally {
    await f.cleanup();
  }
});

test("旧版转帖记录已插入图片数量，不依赖图片地址核对主题和首评", async () => {
  const f = await fixture();
  try {
    const browser = f.ports.tiebaTopics!;
    browser.automaticRepost = true;
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL0sAAAAASUVORK5CYII=",
      "base64",
    );
    f.ports.readWechatRemoteImage = async () => ({ bytes });
    browser.prepareRepost = async (_account, _uid, topic, checkpoint) => {
      assert.equal(topic.images.length, 1);
      await checkpoint([], 1);
    };
    browser.reconcileRepost = (account, uid, payload, at) => {
      assert.equal(payload.imagePolicy, "inserted");
      assert.deepEqual(payload.images, []);
      return browser.reconcile(account, uid, { ...payload, images: [] }, at);
    };
    browser.prepareRepostComment = async (_account, _uid, comment, submission) => {
      assert.equal(comment.topic.imagePolicy, "inserted");
      await submission!.beforeClick();
    };
    browser.reconcileRepostComment = async (_account, uid, comment) => ({
      status: "verified", threadId: comment.threadId, postId: "10002",
      url: tiebaThreadUrl(comment.threadId, "10002"), authorUid: uid, body: comment.body,
      checkedAt: "2026-11-07T02:00:00Z", message: "",
    });
    const input = f.input();
    const saved = await f.service.saveRepost(tiebaRepostSaveSchema.parse({
      ...input, threadId: "902", body: input.body.split("\n网盘链接：")[0],
      linkPlacement: "comment", imageUrls: ["https://tiebapic.baidu.com/forum/pic/item/source.jpg"],
    }));
    const result = await f.service.submit({ id: saved.savedDraftId!, version: saved.drafts[0].version, confirmed: true });
    const [draft] = result.drafts;
    assert.equal(draft.repostImagesInserted, 1);
    assert.deepEqual(draft.receipt?.images, []);
    assert.equal(draft.commentReceipt?.postId, "10002");
    assert.equal(draft.status, "verified");
  } finally {
    await f.cleanup();
  }
});

test("转帖草稿保存配图，读取失败保留草稿，核对时使用官网上传证据", async () => {
  const f = await fixture();
  try {
    const imageUrl = "https://tiebapic.baidu.com/forum/pic/item/source.jpg";
    const uploadedUrl = "https://tiebapic.baidu.com/forum/pic/item/uploaded.png";
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL0sAAAAASUVORK5CYII=",
      "base64",
    );
    let failed = true;
    let preparations = 0;
    f.ports.readWechatRemoteImage = async (url) => {
      assert.equal(url, imageUrl);
      if (failed) throw new Error("原图暂不可用");
      return { bytes };
    };
    const browser = f.ports.tiebaTopics!;
    browser.prepareRepost = async (_account, _uid, payload, checkpoint) => {
      preparations++;
      assert.equal(payload.images.length, 1);
      assert.deepEqual(payload.images[0].bytes, bytes);
      await checkpoint([{ sha256: payload.images[0].sha256, url: uploadedUrl }]);
    };
    browser.reconcileRepost = async (_account, uid, payload, at) => ({
      status: "verified",
      forumId: payload.forumId,
      threadId: "1000",
      postId: "10001",
      url: tiebaThreadUrl("1000", "10001"),
      authorUid: uid,
      title: payload.title,
      body: payload.body,
      images: payload.images,
      checkedAt: at,
      message: "模拟回执",
    });
    const input = tiebaRepostSaveSchema.parse({
      ...f.input(), threadId: "900", imageUrls: [imageUrl],
    });
    const saved = await f.service.saveRepost(input);
    const draftId = saved.savedDraftId!;
    const submit = (version: number) => f.service.submit({ id: draftId, version, confirmed: true });
    assert.deepEqual(saved.drafts[0].repostImageUrls, [imageUrl]);
    const unavailable = await submit(saved.drafts[0].version);
    assert.equal(unavailable.drafts[0].submittedAt, null);
    assert.match(unavailable.drafts[0].message, /原图暂不可用/);
    assert.equal(preparations, 0);
    failed = false;
    const retry = await f.service.saveRepost(tiebaRepostSaveSchema.parse({
      ...input, version: unavailable.drafts[0].version,
    }));
    await submit(retry.drafts[0].version);
    f.ports.websiteSessions!.verify = async () =>
      assert.fail("转帖核对应由目标贴吧适配器取得账号证据");
    const reconciled = await f.service.reconcile({ id: draftId });
    assert.equal(reconciled.drafts[0].status, "verified");
    assert.equal(reconciled.drafts[0].receipt?.images[0]?.url, uploadedUrl);
    assert.equal(preparations, 1);
    assert.equal(f.publishes, 0);
  } finally {
    await f.cleanup();
  }
});

async function fixture(
  repostTransfer?: ConstructorParameters<typeof TiebaPublishing>[0]["repostTransfer"],
) {
  const dir = await mkdtemp(join(tmpdir(), "panxu-resource-post-")),
    db = new Database(join(dir, "data.db"));
  const repo = new Repository(db),
    search = new SearchOperations(repo, {} as Operations, () => {});
  let time = Date.parse("2026-11-07T02:00:00Z"),
    uid = "111",
    publishes = 0,
    clicks = 0,
    reconciles = 0;
  let failure: Error | undefined,
    during: (() => void) | undefined,
    duringFinal: (() => void) | undefined,
    badReceipt = false,
    futureReceipt = false,
    review = false;
  const now = () => new Date(time).toISOString();
  const receipt = (payload: TiebaTopicPayload): TiebaTopicReceipt => ({
    status: review ? "pending_review" : "verified",
    forumId: payload.forumId,
    threadId: "1000",
    postId: "10001",
    url: "https://tieba.baidu.com/p/1000?pid=10001#10001",
    authorUid: badReceipt ? "999" : uid,
    title: payload.title,
    body: payload.body,
    images: [],
    checkedAt: futureReceipt ? new Date(time + 60000).toISOString() : now(),
    message: "官网模拟回执",
  });
  const ports = {
    browserEnvironments: {
      prepare: async () => {},
      assertIdle: async () => {},
      checkNetwork: async () => "203.0.113.10",
    },
    websiteSessions: {
      isOpen: () => false,
      login: async () => {},
      clear: async () => {},
      invalidate: async () => {},
      status: async () => ({
        hasSession: true,
        uid,
        windowOpen: false,
        error: null,
      }),
      verify: async () => ({
        hasSession: true,
        uid,
        windowOpen: false,
        error: null,
      }),
    },
    tiebaTopics: {
      publish: async (
        _account: unknown,
        _uid: string,
        payload: TiebaTopicPayload,
        checkpoint: () => Promise<void>,
        guard: () => Promise<void>,
      ) => {
        publishes++;
        during?.();
        await checkpoint();
        duringFinal?.();
        if (failure) throw failure;
        await guard();
        clicks++;
        return receipt(payload);
      },
      reconcile: async (
        _account: unknown,
        _uid: string,
        payload: TiebaTopicPayload,
      ) => {
        reconciles++;
        return receipt(payload);
      },
    },
  } as unknown as AppPorts;
  const secrets = new SecretStore(db, {
    available: () => true,
    encrypt: async (value) => value,
    decrypt: async (value) => value,
  });
  const environments = new BrowserEnvironments(
    db,
    secrets,
    ports,
    dir,
    () => {},
  );
  environments.setExternalNetworkChecker(async () => "203.0.113.10");
  const queue = new BrowserEnvironmentQueue(db, environments, () => {}),
    accounts = new WebsiteAccounts(db, ports, () => {}, environments, queue);
  const env = await environments.save({
    name: "资源发帖fixture",
    engine: "bitbrowser",
    profileId: "resource-post-fixture",
  });
  const account = accounts.add("tieba", "贴吧测试", env.id);
  await accounts.verify(account.id);
  const targets = new TiebaAutocareStore(db);
  targets.saveTarget({
    id: "tiebatarget_resource",
    accountId: account.id,
    uid,
    forumId: "100",
    name: "学习资料",
    url: "https://tieba.baidu.com/f?kw=学习资料",
    source: "observed",
    level: null,
    experience: null,
    signed: null,
    canSign: null,
    message: null,
    checkedAt: now(),
    paused: false,
    pauseReason: null,
    syncedAt: now(),
    stamp: environments.stamp({ kind: "website", id: account.id }),
  });
  db.run(
    "INSERT INTO accounts(id,provider,alias,uid,status,enabled,created_at,updated_at) VALUES('drive_test','baidu','本人网盘','333','connected',1,?,?)",
    now(),
    now(),
  );
  db.run(
    "INSERT INTO resources(id,title,source_url,source_key,source_kind,provider,category,tags,summary,revision,created_at,updated_at) VALUES('resource_test','Excel学习资料','https://pan.baidu.com/s/1Owned','1Owned','owned','baidu','办公','[\"Excel\"]','本人整理的Excel练习文档与学习说明。',1,?,?)",
    now(),
    now(),
  );
  db.run(
    "INSERT INTO copies(id,resource_id,account_id,directory,files,status,owner_uid,verified_at,share_id,share_url,share_owner_uid,share_version,share_verified_at,created_at,updated_at) VALUES('copy_test','resource_test','drive_test','/测试','[]','ready','333',?,'share_test','https://pan.baidu.com/s/1Owned','333',1,?,?,?)",
    now(),
    now(),
    now(),
    now(),
  );
  await secrets.set("share:copy_test", "a1b2", { preserveEmpty: true });
  const deps = {
    db,
    repo,
    search,
    accounts,
    environments,
    queue,
    ports,
    secrets,
    repostTransfer,
    dataPath: dir,
    changed: () => {},
    clock: () => time,
  };
  let service = new TiebaPublishing(deps);
  const input = (patch = {}) =>
    tiebaPublishingSaveSchema.parse({
      targetId: "tiebatarget_resource",
      keyword: "Excel学习资料",
      keywordSourceId: "manual",
      copyIds: ["copy_test"],
      title: "Excel练习资料与学习说明",
      body: "整理了Excel学习用的练习文档，请按资料中的示例与说明练习。资料包含基础函数与表格整理练习，请结合实际任务核对适用范围。\n网盘链接：https://pan.baidu.com/s/1Owned\n提取码：a1b2",
      ...patch,
    });
  const prepare = async (patch = {}) => {
    const snapshot = await service.save(input(patch));
    return snapshot.drafts.find((draft) => draft.id === snapshot.savedDraftId)!;
  };
  return {
    db,
    repo,
    accounts,
    account,
    targets,
    secrets,
    environments,
    ports,
    input,
    prepare,
    dataPath: dir,
    get service() {
      return service;
    },
    get publishes() {
      return publishes;
    },
    get clicks() {
      return clicks;
    },
    get reconciles() {
      return reconciles;
    },
    set failure(value: Error | undefined) {
      failure = value;
    },
    set during(value: (() => void) | undefined) {
      during = value;
    },
    set duringFinal(value: (() => void) | undefined) {
      duringFinal = value;
    },
    set uid(value: string) {
      uid = value;
    },
    set badReceipt(value: boolean) {
      badReceipt = value;
    },
    set futureReceipt(value: boolean) {
      futureReceipt = value;
    },
    set review(value: boolean) {
      review = value;
    },
    advance(ms = 61000) {
      time += ms;
    },
    restart() {
      service.dispose();
      service = new TiebaPublishing(deps);
    },
    pause() {
      const target = targets.targets()[0];
      targets.saveTarget({ ...target, paused: true, pauseReason: "测试暂停" });
    },
    async cleanup() {
      service.dispose();
      db.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
const submit = (id: string, version: number) => ({
  id,
  version,
  confirmed: true as const,
});

test("原帖图片入库追加到已有封面之后，下载失败可重试并限制为三张", async () => {
  const f = await fixture();
  const base = "https://tiebapic.baidu.com/forum/pic/item/";
  const original = "a".repeat(64);
  const downloaded: string[] = [];
  let unavailable = true;
  const ports = {
    async readWechatRemoteImage(url: string) {
      downloaded.push(url);
      if (url.endsWith("second.jpg") && unavailable) throw Error("图片读取失败");
      return { bytes: Buffer.from([url.endsWith("first.jpg") ? 1 : 2]) };
    },
    async normalizeCover(bytes: Buffer) {
      const webp = Buffer.alloc(22);
      webp.write("RIFF", 0);
      webp.writeUInt32LE(14, 4);
      webp.write("WEBPVP8 ", 8);
      webp[20] = bytes[0];
      return webp;
    },
  };
  const deps = { db: f.db, repo: f.repo, dataPath: f.dataPath, ports, assertMutable() {} };
  try {
    f.db.run("UPDATE resources SET cover_id=? WHERE id='resource_test'", original);
    await assert.rejects(saveTiebaRepostImages("resource_test", ["https://example.com/a.jpg"], deps), /贴吧图片/);
    assert.deepEqual(downloaded, []);
    const urls = [`${base}first.jpg`, `${base}second.jpg`];
    const first = await saveTiebaRepostImages("resource_test", urls, deps);
    assert.equal(first.added, 1);
    assert.equal(first.total, 2);
    assert.equal(first.failures.length, 1);
    const saved = f.repo.getResource("resource_test");
    assert.equal(saved.coverId, original);
    assert.equal((await readResourceCover(f.dataPath, saved.imageIds![1])).extension, "webp");
    unavailable = false;
    const retry = await saveTiebaRepostImages("resource_test", urls, deps);
    assert.deepEqual(retry, { added: 1, total: 3, skippedForLimit: 0, failures: [] });
    assert.deepEqual(f.repo.getResource("resource_test").imageIds?.slice(0, 2), saved.imageIds);
    const count = downloaded.length;
    assert.equal((await saveTiebaRepostImages("resource_test", [`${base}extra.jpg`], deps)).skippedForLimit, 1);
    assert.equal(downloaded.length, count);
  } finally {
    await f.cleanup();
  }
});

test("键盘皮肤交接只为所选贴吧账号和目标生成一份本人分享草稿", async () => {
  const f = await fixture();
  try {
    const input = tiebaKeyboardSkinDraftSchema.parse({
      accountId: f.account.id,
      targetId: "tiebatarget_resource",
      requestId: randomUUID(),
      resourceIds: ["resource_test"],
      title: "手机键盘皮肤分享｜1 款",
    });
    assert.equal(
      tiebaKeyboardSkinDraftSchema.safeParse({
        ...input,
        resourceIds: Array.from(
          { length: 11 },
          (_, index) => `resource_${index}`,
        ),
      }).success,
      false,
    );
    assert.equal(
      tiebaKeyboardSkinDraftSchema.safeParse({
        ...input,
        resourceIds: ["resource_test", "resource_test"],
      }).success,
      false,
    );
    await assert.rejects(f.service.saveKeyboardSkins(input), {
      code: "KEYBOARD_SKINS_CHANGED",
    });
    f.db.run(
      "UPDATE resources SET category='键盘皮肤', title='月白键盘皮肤 https://example.com/' WHERE id='resource_test'",
    );
    f.db.run(
      "UPDATE copies SET files=? WHERE id='copy_test'",
      JSON.stringify([
        {
          id: "1",
          name: "skin.zip",
          isDirectory: false,
          size: 41,
          parentId: "0",
        },
      ]),
    );
    await assert.rejects(
      f.service.saveKeyboardSkins({ ...input, accountId: "web_other" }),
      { code: "TIEBA_PUBLISHING_TARGET_CHANGED" },
    );

    const created = await f.service.saveKeyboardSkins(input);
    assert.deepEqual(await f.service.saveKeyboardSkins(input), created);
    await assert.rejects(
      f.service.saveKeyboardSkins({ ...input, title: "另一篇帖子" }),
      { code: "KEYBOARD_SKINS_REQUEST" },
    );
    const [draft, ...others] = f.service.snapshot().drafts;
    assert.equal(others.length, 0);
    assert.equal(draft.id, created.id);
    assert.equal(draft.version, 1);
    assert.equal(draft.status, "ready");
    assert.equal(draft.targetId, input.targetId);
    assert.equal(draft.accountId, input.accountId);
    assert.deepEqual(
      draft.resources.map(({ resourceId }) => resourceId),
      input.resourceIds,
    );
    assert.match(draft.body, /月白键盘皮肤/);
    assert.match(
      draft.body,
      /https:\/\/pan\.baidu\.com\/s\/1Owned\?pwd=a1b2/,
    );
    assert.doesNotMatch(draft.body, /example\.com/);
    assert.equal(draft.receipt, null);
    assert.equal(f.publishes, 0);
    f.restart();
    assert.deepEqual(await f.service.saveKeyboardSkins(input), created);
    assert.equal(f.service.snapshot().drafts.length, 1);
  } finally {
    await f.cleanup();
  }
});

test("资源发帖从本地词池和资源库读取，不发起建链、转存或模型请求", async () => {
  const f = await fixture();
  try {
    f.db.run(
      "INSERT INTO pools(id,name,resource_id,keywords,created_at) VALUES('pool_test','学习词',NULL,?,?)",
      JSON.stringify([
        {
          id: "kw1",
          word: "Excel练习",
          source: "manual",
          metrics: {},
          fetchedAt: null,
        },
      ]),
      "2026-11-07T02:00:00Z",
    );
    const words = f.service.words({ query: "Excel" });
    assert.equal(words[0].id, "pool:pool_test:kw1");
    const resources = await f.service.resources({ query: "Excel" });
    assert.equal(resources.length, 1);
    assert.equal(resources[0].url, "https://pan.baidu.com/s/1Owned");
    assert.equal(resources[0].code, "a1b2");
    assert.equal(f.publishes, 0);
    f.secrets.remove("share:copy_test");
    await assert.rejects(
      () => f.service.resources({ query: "Excel" }),
      /提取码记录缺失/,
    );
    await f.secrets.set("share:copy_test", "a1b2");
    f.db.run("UPDATE copies SET share_owner_uid='other'");
    assert.equal((await f.service.resources({ query: "Excel" })).length, 0);
  } finally {
    await f.cleanup();
  }
});
test("历史流量词超过30条时，本地词池独立查询和草稿来源校验仍可使用", async () => {
  const f = await fixture();
  try {
    f.db.run(
      "INSERT INTO traffic_queries(id,endpoint,phase,request,seeds,status) VALUES('query_many','longtail','fixture','{}','[]','success')",
    );
    for (let index = 0; index < 35; index++)
      f.db.run(
        "INSERT INTO traffic_items(id,query_id,kind,word,normalized_word,source,metrics,data,observed_at) VALUES(?, 'query_many','word',?,?,'历史接口来源','{}','{}','2026-11-07T02:00:00Z')",
        `history_${index}`,
        `Excel学习资料${index}`,
        `excel学习资料${index}`,
      );
    f.db.run(
      "INSERT INTO pools(id,name,resource_id,keywords,created_at) VALUES('pool_source','本地学习词池',NULL,?,'2026-11-07T02:00:00Z')",
      JSON.stringify([
        { id: "kw1", word: "Excel学习资料", source: "manual", metrics: {} },
      ]),
    );
    assert.equal(
      f.service.words({ query: "Excel学习资料" }).length,
      30,
      "兼容旧all查询上限",
    );
    const pool = f.service.words({ query: "Excel学习资料", source: "pool" });
    assert.equal(pool.length, 1);
    assert.equal(pool[0].id, "pool:pool_source:kw1");
    assert.ok(
      f.service
        .words({ query: "Excel学习资料", source: "history" })
        .every((item) => item.id.startsWith("knowledge:")),
    );
    const draft = await f.prepare({ keywordSourceId: pool[0].id });
    assert.equal(draft.status, "ready");
    assert.equal(draft.keywordSourceId, pool[0].id);
    assert.equal(f.publishes, 0);
  } finally {
    await f.cleanup();
  }
});
test("资源稿仅允许所选本人链接及准确提取码，养号主题策略不受影响", async () => {
  const f = await fixture();
  try {
    const draft = await f.prepare();
    assert.equal(draft.status, "ready");
    assert.equal(f.publishes, 0);
    for (const body of [
      draft.body.replace("1Owned", "1Other"),
      draft.body.replace("a1b2", "wrong"),
      draft.body + "\nhttps://evil.invalid/s/a",
      draft.body.replace("https:", "http:"),
      draft.body + "\nhttps://pan.baidu.com/s/1Owned?pwd=bad1",
    ])
      assert.throws(() => checkResourcePost({ ...draft, body }));
    assert.equal(
      (
        await f.prepare({
          body: "未放入网盘链接的资料说明，请按实际内容核对。",
        })
      ).status,
      "draft",
    );
  } finally {
    await f.cleanup();
  }
});
test("编辑保留版本且拒绝旧窗口覆盖；词来源失效不会冒充本地流量词", async () => {
  const f = await fixture();
  try {
    const draft = await f.prepare();
    const saved = await f.service.save(
      f.input({
        id: draft.id,
        version: draft.version,
        title: "Excel资料使用说明更新",
      }),
    );
    assert.equal(saved.drafts[0].version, 2);
    await assert.rejects(
      () => f.service.save(f.input({ id: draft.id, version: 1 })),
      /其他窗口/,
    );
    await assert.rejects(
      () => f.prepare({ keywordSourceId: "pool:missing" }),
      /来源已变化/,
    );
  } finally {
    await f.cleanup();
  }
});
test("20至79字资源正文保持草稿，不能出现已就绪却被官网适配器拒绝的状态", async () => {
  const f = await fixture();
  try {
    const body = "练习资料说明\nhttps://pan.baidu.com/s/1Owned\n提取码：a1b2";
    assert.ok(body.length >= 20 && body.length < 80);
    const draft = await f.prepare({ body });
    assert.equal(draft.status, "draft");
    assert.match(draft.message, /正文当前 \d+ 字，还需补充 \d+ 字/);
    await assert.rejects(
      () => f.service.submit(submit(draft.id, draft.version)),
      /尚未就绪/,
    );
    assert.equal(f.publishes, 0);
  } finally {
    await f.cleanup();
  }
});

test("手动转帖的短稿可通过保存检查并交给官网填稿", async () => {
  const f = await fixture();
  try {
    const body = "电子书合集资料，目录和文件格式以网盘中所列为准。\n\nhttps://pan.baidu.com/s/1Owned?pwd=a1b2";
    assert.ok(body.length < 80);
    let handedOff = false;
    f.ports.tiebaTopics!.prepareRepost = async (_account, _uid, topic, checkpoint) => {
      assert.equal(topic.body, body);
      handedOff = true;
      await checkpoint();
    };
    const saved = await f.service.saveRepost(tiebaRepostSaveSchema.parse({
      ...f.input({ body }),
      threadId: "900",
    }));
    const draft = saved.drafts[0];
    assert.equal(draft.status, "ready");
    const result = await f.service.submit(submit(draft.id, draft.version));
    assert.ok(handedOff);
    assert.match(result.drafts[0].message, /稿件已填入官网/);
    assert.equal(f.publishes, 0);
  } finally {
    await f.cleanup();
  }
});

test("多资源提取码按链接后方对应校验，不能用另一条链接的提取码凑齐", async () => {
  const f = await fixture();
  try {
    const draft = await f.prepare();
    const second = {
      ...draft.resources[0],
      copyId: "copy_second",
      url: "https://pan.baidu.com/s/1Second",
      code: "c3d4",
    };
    const resources = [...draft.resources, second];
    assert.doesNotThrow(() =>
      checkResourcePost({
        ...draft,
        resources,
        body: `${draft.body}\n第二份资料\n${second.url}\n提取码：c3d4`,
      }),
    );
    assert.throws(
      () =>
        checkResourcePost({
          ...draft,
          resources,
          body: `第一份资料分享\nhttps://pan.baidu.com/s/1Owned\n提取码：c3d4\n第二份资料\n${second.url}\n提取码：a1b2`,
        }),
      /提取码/,
    );
    assert.throws(
      () =>
        checkResourcePost({
          ...draft,
          resources,
          body: `第一份资料分享\nhttps://pan.baidu.com/s/1Owned\n第二份资料\n${second.url}\n提取码：a1b2\n提取码：c3d4`,
        }),
      /提取码/,
    );
  } finally {
    await f.cleanup();
  }
});
test("发布以明确按钮请求为准，不需要额外权利勾选，保存不会自动提交", async () => {
  const f = await fixture();
  try {
    const draft = await f.prepare();
    assert.equal(draft.status, "ready");
    assert.equal(f.publishes, 0);
    assert.equal(f.clicks, 0);
    const request = submit(draft.id, draft.version);
    assert.deepEqual(tiebaPublishingSubmitSchema.parse(request), request);
    assert.equal(Object.hasOwn(request, "rightsConfirmed"), false);
    for (const confirmed of [undefined, false]) {
      const invalid = { ...request, confirmed };
      assert.equal(
        tiebaPublishingSubmitSchema.safeParse(invalid).success,
        false,
      );
      await assert.rejects(
        () =>
          f.service.submit(
            invalid as unknown as Parameters<TiebaPublishing["submit"]>[0],
          ),
        { code: "TIEBA_PUBLISHING_CONFIRM" },
      );
    }
    assert.equal(f.publishes, 0);
    assert.equal(f.service.snapshot().drafts[0].version, draft.version);
    const result = await f.service.submit(request);
    assert.equal(result.drafts[0].status, "verified");
    assert.equal(f.publishes, 1);
    assert.equal(f.clicks, 1);
  } finally {
    await f.cleanup();
  }
});
test("明确提交一次保存检查点，准确作者和正文回执才进入统计", async () => {
  const f = await fixture();
  try {
    const draft = await f.prepare(),
      result = await f.service.submit(submit(draft.id, draft.version));
    assert.equal(result.drafts[0].status, "verified");
    assert.equal(f.clicks, 1);
    assert.ok(result.drafts[0].submittedAt);
    assert.equal(f.service.publications()[0].threadId, "1000");
    await assert.rejects(
      () => f.service.submit(submit(draft.id, result.drafts[0].version)),
      /只能|确认|保存/,
    );
    assert.equal(f.clicks, 1);
  } finally {
    await f.cleanup();
  }
});
test("提交未知跨重启保留，只读核对不重发", async () => {
  const f = await fixture();
  try {
    const draft = await f.prepare();
    f.failure = new Error("网络断开");
    const result = await f.service.submit(submit(draft.id, draft.version));
    assert.equal(result.drafts[0].status, "uncertain");
    assert.equal(f.publishes, 1);
    assert.equal(f.clicks, 0);
    assert.equal(tiebaPublishingWriteState(f.db, "111").uncertain, true);
    f.restart();
    const pending = f.service.snapshot().drafts[0];
    assert.equal(pending.status, "uncertain");
    await assert.rejects(
      () => f.service.submit(submit(pending.id, pending.version)),
      { code: "TIEBA_PUBLISHING_CONFIRM" },
    );
    assert.equal(f.publishes, 1);
    const recovered = await f.service.reconcile({ id: draft.id });
    assert.equal(recovered.drafts[0].status, "verified");
    assert.equal(f.reconciles, 1);
    assert.equal(f.publishes, 1);
  } finally {
    await f.cleanup();
  }
});
test("资源分享版本改变阻止旧正文发布，返回可编辑原稿", async () => {
  const f = await fixture();
  try {
    const draft = await f.prepare();
    f.db.run("UPDATE copies SET share_version=2");
    const result = await f.service.submit(submit(draft.id, draft.version));
    assert.equal(result.drafts[0].status, "draft");
    assert.match(result.drafts[0].message, /资源或分享版本已变化/);
    assert.equal(f.publishes, 0);
  } finally {
    await f.cleanup();
  }
});
test("提交检查点前暂停不点击，检查点后暂停保留未知", async () => {
  for (const after of [false, true]) {
    const f = await fixture();
    try {
      const draft = await f.prepare();
      if (after) f.duringFinal = () => f.pause();
      else f.during = () => f.pause();
      const result = await f.service.submit(submit(draft.id, draft.version));
      assert.equal(f.clicks, 0);
      assert.equal(result.drafts[0].status, after ? "uncertain" : "draft");
      assert.equal(!!result.drafts[0].submittedAt, after);
    } finally {
      await f.cleanup();
    }
  }
});
test("旧回帖未知、账号切换与环境变化都不能借资源发帖绕过", async () => {
  const f = await fixture();
  try {
    const draft = await f.prepare();
    f.db.run(
      "INSERT INTO tieba_reply_drafts(id,candidate_id,uid,thread_id,status,version,submitted_at,data) VALUES('old_reply','missing','111','3000','uncertain',1,?, '{}')",
      "2026-11-07T01:00:00Z",
    );
    const result = await f.service.submit(submit(draft.id, draft.version));
    assert.equal(result.drafts[0].status, "draft");
    assert.match(result.drafts[0].message, /待核对/);
    assert.equal(f.publishes, 0);
    f.db.run("DELETE FROM tieba_reply_drafts");
    const other = await f.prepare();
    f.uid = "222";
    const changed = await f.service.submit(submit(other.id, other.version));
    assert.equal(changed.drafts[0].status, "draft");
    assert.equal(f.publishes, 0);
  } finally {
    await f.cleanup();
  }
});
test("主题与资源发帖共享至少60秒间隔并阻止相同正文再次提交", async () => {
  const f = await fixture();
  try {
    const first = await f.prepare();
    await f.service.submit(submit(first.id, first.version));
    const second = await f.prepare({
      title: "另一篇Excel资料说明",
      body: f.input().body.replace("整理了", "本次整理了"),
    });
    const blocked = await f.service.submit(submit(second.id, second.version));
    assert.equal(blocked.drafts[0].status, "draft");
    assert.match(blocked.drafts[0].message, /60秒/);
    f.advance();
    const duplicate = await f.prepare();
    const duplicateResult = await f.service.submit(
      submit(duplicate.id, duplicate.version),
    );
    assert.match(duplicateResult.drafts[0].message, /相同正文/);
    assert.equal(f.clicks, 1);
  } finally {
    await f.cleanup();
  }
});
test("资源发帖共享关注动作的未知阻断与60秒间隔", async () => {
  const f = await fixture();
  try {
    const original = f.targets.targets()[0];
    const draft = await f.prepare();
    const followIntent = {
      status: "uncertain" as const,
      submittedAt: "2026-11-07T01:59:45.000Z",
      checkedAt: null,
      message: "关注待核对",
    };
    f.targets.saveTarget({ ...original, followIntent });
    const pending = await f.service.submit(submit(draft.id, draft.version));
    assert.match(pending.drafts[0].message, /待核对/);
    assert.equal(f.publishes, 0);
    f.targets.saveTarget({
      ...original,
      followIntent: { ...followIntent, status: "verified" },
    });
    const checked = await f.prepare({
      id: draft.id,
      version: pending.drafts[0].version,
    });
    const interval = await f.service.submit(
      submit(checked.id, checked.version),
    );
    assert.match(interval.drafts[0].message, /60秒/);
    assert.equal(f.publishes, 0);
  } finally {
    await f.cleanup();
  }
});
test("错误作者、未来时间和审核回执不会冒充已核实", async () => {
  for (const mode of ["author", "future", "review"] as const) {
    const f = await fixture();
    try {
      const draft = await f.prepare();
      f.badReceipt = mode === "author";
      f.futureReceipt = mode === "future";
      f.review = mode === "review";
      const result = await f.service.submit(submit(draft.id, draft.version));
      assert.equal(
        result.drafts[0].status,
        mode === "review" ? "pending_review" : "uncertain",
      );
    } finally {
      await f.cleanup();
    }
  }
});
test("备份及重启撤回待发资格，未知检查点始终保留", async () => {
  const f = await fixture();
  try {
    const ready = await f.prepare();
    f.restart();
    assert.equal(f.service.snapshot().drafts[0].status, "draft");
    const checked = await f.prepare({
      id: ready.id,
      version: f.service.snapshot().drafts[0].version,
    });
    f.failure = new Error("断开");
    await f.service.submit(submit(checked.id, checked.version));
    const pending = await f.prepare({
      title: "第二份资料说明",
      body: f.input().body + "\n请根据需要选择合适练习。",
    });
    stopTiebaPublishingForBackup(f.db);
    assert.equal(f.service.store.draft(pending.id)?.status, "draft");
    assert.equal(f.service.store.draft(checked.id)?.status, "uncertain");
    assert.ok(f.service.store.draft(checked.id)?.submittedAt);
  } finally {
    await f.cleanup();
  }
});
test("提交检查点后退出服务不会落成失败重试，重启只读恢复", async () => {
  const f = await fixture();
  try {
    const draft = await f.prepare();
    f.duringFinal = () => f.service.dispose();
    await assert.rejects(
      () => f.service.submit(submit(draft.id, draft.version)),
      /资源发帖已停止/,
    );
    assert.ok(f.service.store.draft(draft.id)?.submittedAt);
    assert.equal(f.clicks, 0);
    f.restart();
    assert.equal(f.service.snapshot().drafts[0].status, "uncertain");
    await f.service.reconcile({ id: draft.id });
    assert.equal(f.reconciles, 1);
    assert.equal(f.publishes, 1);
  } finally {
    await f.cleanup();
  }
});
test("资源发帖IPC按只读与明确提交分类，快照无远端调用且备份撤销ready资格", async () => {
  const f = await applicationFixture();
  try {
    let websiteReads = 0;
    f.ports.websiteSessions = {
      isOpen: () => false,
      login: async () => {},
      clear: async () => {},
      invalidate: async () => {},
      status: async () => {
        websiteReads++;
        throw new Error("快照不应读取远端");
      },
    };
    const readOnly = queryMethods as readonly string[];
    for (const method of [
      "tieba.publishing.snapshot",
      "tieba.publishing.words",
      "tieba.publishing.resources",
    ])
      assert.ok(readOnly.includes(method));
    for (const method of [
      "tieba.publishing.save",
      "tieba.publishing.submit",
      "tieba.publishing.reconcile",
    ])
      assert.equal(readOnly.includes(method), false);
    const snapshot = (await f.app.invoke(
      "tieba.publishing.snapshot",
      undefined,
    )) as import("../shared/tieba-publishing").TiebaPublishingSnapshot;
    assert.deepEqual(snapshot.drafts, []);
    assert.deepEqual(
      await f.app.invoke("tieba.publishing.words", { query: "" }),
      [],
    );
    assert.deepEqual(
      await f.app.invoke("tieba.publishing.resources", { query: "" }),
      [],
    );
    for (const method of ["tieba.publishing.save", "tieba.publishing.submit"])
      await assert.rejects(f.app.invoke(method, { confirmed: false }));
    assert.equal(websiteReads, 0);
    const record: TiebaPublishingRecord = {
      id: "tiebapublishing_backup",
      targetId: "tiebatarget_backup",
      accountId: "web_backup",
      uid: "111",
      forumId: "100",
      forumName: "学习资料",
      keyword: "Excel",
      keywordSourceId: "manual",
      resources: [],
      title: "备份草稿",
      body: "备份测试仅验证本地已保存记录不会继承发布确认。",
      ruleNote: "",
      version: 1,
      status: "ready",
      checks: [],
      message: "",
      submittedAt: null,
      receipt: null,
      createdAt: "2026-11-07T02:00:00Z",
      updatedAt: "2026-11-07T02:00:00Z",
      stamp: {
        environmentId: "env_backup",
        identityId: "identity_backup",
        revision: 1,
        identityRevision: 1,
      },
      payloadHash: "fixture",
      lastMutationAt: null,
    };
    f.app.tiebaPublishing.store.save(record);
    f.ports.chooseDirectory = async () => f.dir;
    const folder = await f.app.backup();
    assert.ok(folder);
    const backup = new Database(join(folder, "panxu.db"));
    try {
      const { TiebaPublishingStore } =
        await import("../core/tieba-publishing/store");
      assert.equal(
        new TiebaPublishingStore(backup).draft(record.id)?.status,
        "draft",
      );
      assert.equal(
        f.app.tiebaPublishing.store.draft(record.id)?.status,
        "ready",
        "备份只撤销副本的确认，源数据库不变",
      );
    } finally {
      backup.close();
    }
  } finally {
    await f.cleanup();
  }
});

test("从资源库续写发帖稿，按资源归组并更新同一草稿，不提交官网", async () => {
  const f = await fixture();
  try {
    const { targetId, copyIds, title, body } = f.input();
    const input = { sourceResourceId: "resource_test", targetId, copyIds, title, body };
    assert.equal(tiebaRepostSaveSchema.safeParse({ ...input, threadId: "500" }).success, false);
    await assert.rejects(
      f.service.saveRepost(tiebaRepostSaveSchema.parse({ ...input, sourceResourceId: "other" })),
      /分享与原资源不一致/,
    );
    const saved = await f.service.saveRepost(tiebaRepostSaveSchema.parse(input));
    const [draft] = saved.drafts;
    assert.equal(draft.sourceResourceId, input.sourceResourceId);
    assert.equal(draft.sourceThreadId, undefined);
    assert.equal(draft.status, "ready");
    assert.equal(draft.resources[0].code, "a1b2");
    await assert.rejects(f.service.saveRepost(tiebaRepostSaveSchema.parse(input)), /草稿已更新/);
    f.restart();
    const restored = f.service.snapshot().drafts.find(({ id }) => id === draft.id)!;
    assert.equal(restored.sourceResourceId, input.sourceResourceId);
    const updated = await f.service.saveRepost(tiebaRepostSaveSchema.parse({
      ...input,
      title: "Excel练习与说明",
      version: restored.version,
    }));
    assert.equal(updated.savedDraftId, draft.id);
    assert.equal(updated.drafts.length, 1);
    assert.equal(updated.drafts[0].title, "Excel练习与说明");
    assert.equal(updated.drafts[0].submittedAt, null);
    assert.equal(f.publishes, 0);
    assert.equal(f.clicks, 0);
  } finally {
    await f.cleanup();
  }
});

test("流量帖复用本人分享，有头交接只能核对原稿，官网核实后进入统计", async () => {
  const f = await fixture();
  try {
    const [resource] = await f.service.repostResources(["https://pan.baidu.com/s/1Owned?pwd=a1b2"]);
    assert.equal(resource.share?.copyId, "copy_test");
    assert.equal(resource.share?.code, "a1b2");
    let handoffs = 0;
    let reopened = 0;
    f.ports.tiebaTopics!.prepareRepost = async (_account, _uid, _payload, checkpoint) => {
      await checkpoint();
      handoffs++;
    };
    f.ports.tiebaTopics!.openRepost = async () => { reopened++; };
    const { targetId, copyIds, title, body } = f.input();
    const args = { threadId: "500", targetId, copyIds, title, body };
    const saved = await f.service.saveRepost(args);
    const draft = saved.drafts.find(({ sourceThreadId }) => sourceThreadId === args.threadId)!;
    await assert.rejects(() => f.service.saveRepost(args), /草稿已更新/);
    const request = { id: draft.id, version: draft.version, confirmed: true as const };
    const result = (await f.service.submit(request)).drafts[0];
    assert.equal(result.status, "uncertain");
    assert.ok(result.submittedAt);
    assert.equal(handoffs, 1);
    assert.equal(f.publishes, 0);
    f.restart();
    await f.service.openRepost({ id: draft.id });
    assert.equal(reopened, 1);
    const persisted = f.service.snapshot().drafts[0];
    await assert.rejects(() => f.service.saveRepost({ ...args, version: persisted.version }), /已提交/);
    await assert.rejects(() => f.service.submit({ ...request, version: persisted.version }), /尚未就绪/);
    assert.equal((await f.service.reconcile({ id: draft.id })).drafts[0].status, "verified");
    assert.equal(f.service.publications().length, 1);
    assert.equal(handoffs, 1);
    assert.equal(f.publishes, 0);
  } finally {
    await f.cleanup();
  }
});

test("转帖 AI 优化复用文案模型，合并资源关键词并隔离分享凭据", async () => {
  const f = await applicationFixture();
  try {
    const { resourceId } = await f.add(false, {
      searchKeywords: ["表格模板"],
      summary: "表格练习资料，链接 https://pan.quark.cn/s/example?pwd=k1b2",
    });
    assert.ok(
      !(queryMethods as readonly string[]).includes(
        "tieba.publishing.optimizeRepost",
      ),
    );
    const casualBody =
      "想练 Excel 图表的可以看看，有几份表格，挑一份跟着做就行。";
    let response = {
      resourceName: "Excel整理资料",
      title: "Excel练习资料",
      body: `${casualBody}\n\n适合关注图表练习等关键词的人。\n\n资源主题就是 Excel 表格，说明信息较少，具体内容以实际文件为准。`,
    };
    let calls = 0;
    const requestedForums: string[] = [];
    f.app.ai.resourceExport = async <T>(
      name: string,
      schema: z.ZodType<T>,
      instruction: string,
      input: unknown,
    ) => {
      calls++;
      assert.equal(purposeForCall(name), "copy");
      assert.match(instruction, /正文也要尽可能用上.*候选流量词和资源库关键词/);
      const prompt = input as {
        body: string;
        resourceTitle: string;
        forumName?: string;
        keywords: string[];
        newTitleKeywords: string[];
      };
      assert.deepEqual(prompt.keywords, prompt.resourceTitle.includes("蒹葭")
        ? ["《蒹葭》小说", "TXT下载", "EPUB电子书", "PDF"]
        : ["图表练习", "表格模板"]);
      assert.deepEqual(prompt.newTitleKeywords, prompt.keywords);
      if (prompt.forumName) requestedForums.push(prompt.forumName);
      assert.doesNotMatch(prompt.body, /这份资源是|适合关注|资源主题就是/);
      assert.doesNotMatch(
        JSON.stringify(prompt),
        /pan\.|source123|k1b2|abcd|z9y8/,
      );
      return schema.parse(response);
    };
    const input = {
      title: "Excel整理",
      body: "练习资料。https://pan.baidu.com/s/1Owned?pwd=abcd",
      resourceTitle: "Excel整理资料",
      summary: "练习资料。pan.baidu.com/s/1Other 提取码：z9y8",
      keywords: ["图表练习"],
      resourceIds: [resourceId],
    };
    assert.deepEqual(
      await f.app.invoke("tieba.publishing.optimizeRepost", input),
      {
        title: "《Excel整理资料》 Excel练习资料 图表练习 表格模板",
        body: `《Excel整理资料》\n\n${casualBody}`,
      },
    );
    assert.equal(f.app.tiebaPublishing.snapshot().drafts.length, 0);

    const stiffBody = "这份资源是《蒹葭》小说的电子书，包含 txt、epub、pdf 三种常见格式，方便按阅读设备选择。\n\n适合关注电子书等关键词的人。";
    response = { resourceName: "蒹葭", title: "蒹葭电子版", body: stiffBody };
    const ebookInput = {
      ...input,
      title: "《蒹葭》电子书",
      body: stiffBody,
      resourceTitle: "《蒹葭》电子书",
      summary: "合集里还附了另一篇短篇，两个文件分别放着。",
      forumName: "电子书资源",
      keywords: ["蒹葭小说", "TXT下载", "EPUB电子书", "PDF"],
      resourceIds: [],
    };
    const polished = await f.app.invoke("tieba.publishing.optimizeRepost", ebookInput);
    assert.deepEqual(polished, {
      title: "《蒹葭》 电子版 小说 TXT下载 EPUB电子书 PDF",
      body: "《蒹葭》的电子版，有 txt、epub、pdf。\n\n合集里还附了另一篇短篇，两个文件分别放着。",
    });
    response = {
      resourceName: "蒹葭",
      title: "《蒹葭》 TXT下载 短篇合集",
      body: "《蒹葭》有 TXT 版。还有一篇短篇也放在合集里，两个文件是分开的。",
    };
    const secondForum = await f.app.invoke("tieba.publishing.optimizeRepost", {
      ...ebookInput,
      forumName: "小说交流",
    }) as TiebaRepostCopy;
    assert.match(secondForum.title, /^《蒹葭》 TXT下载 短篇合集/u);
    assert.notEqual(secondForum.body, polished.body);
    assert.deepEqual(requestedForums, ["电子书资源", "小说交流"]);

    response = {
      ...response,
      body: response.body + "\nhttps://pan.baidu.com/s/1Unexpected",
    };
    await assert.rejects(
      f.app.invoke("tieba.publishing.optimizeRepost", input),
      /文案含链接/,
    );
    response = {
      ...response,
      resourceName: "Excel整理资料",
      body: "资源主题就是 Excel 表格。具体内容以实际文件为准。",
    };
    await assert.rejects(
      f.app.invoke("tieba.publishing.optimizeRepost", input),
      /没有写出可用的正文/,
    );
    response = { resourceName: "无关作品", title: "表".repeat(30), body: casualBody };
    await assert.rejects(
      f.app.invoke("tieba.publishing.optimizeRepost", input),
      /未能确认.*资源名/,
    );
    await assert.rejects(
      f.app.invoke("tieba.publishing.optimizeRepost", {
        ...input,
        keywords: [""],
      }),
    );
    assert.equal(calls, 6);
    assert.equal(f.app.tiebaPublishing.snapshot().drafts.length, 0);
  } finally {
    await f.cleanup();
  }
});

test("旧版转帖标题按半角和全角混排计数，超过 30 个字符也能保存", () => {
  const title = "《金鱼兜兜圈》 小说 by树莱未删减百度网盘 全文 TXT";
  const filled = title + "啊".repeat(5);
  assert.equal(tiebaRepostTitleUnits("《金鱼兜兜圈》 全文阅读 金鱼兜兜转by树莱text TXT"), 48);
  assert.equal(tiebaRepostTitleUnits(title), 49);
  assert.equal(filled.length, 34);
  assert.equal(tiebaRepostTitleUnits(filled), 59);
  assert.equal(tiebaRepostTitleUnits(filled + "x"), tiebaRepostTitleLimit);
  assert.equal(fitTiebaRepostTitle(filled + "字符"), filled);
  const batch = {
    threadId: "901", title: filled, body: "正文", copyIds: ["copy"],
    targetIds: ["tiebatarget_first"], draftVersions: [],
  };
  const save = (title: string) => tiebaRepostSaveSchema.safeParse({
    ...batch, targetCopies: [{ targetId: "tiebatarget_first", title, body: "正文" }],
  }).success;
  assert.equal(save(filled + "x"), true);
  assert.equal(save(filled + "xx"), false);
});

test("转帖标题优先装入更多检索词，覆盖模型输入之外的候选并利用旧版标题容量", async () => {
  const f = await applicationFixture();
  try {
    const resourceTitle = "《求救信号》电影高清4K完整版";
    const terms = ["电影版", "4K高清", "完整版", "百度云网盘", "在线观看", "双语版"];
    const longKeywords = Array.from({ length: 25 }, (_, i) =>
      `求救信号${"拍摄花絮".repeat(8)}第${i + 1}集`,
    );
    f.app.ai.resourceExport = async <T>(
      _name: string, schema: z.ZodType<T>, _instruction: string, prompt: unknown,
    ) => {
      assert.ok(!(prompt as { keywords: string[] }).keywords.includes("4K高清"));
      return schema.parse({
        resourceName: "求救信号",
        title: "《求救信号》 冷战冒险 经典剧情 4K",
        body: "《求救信号》的高清版放在网盘里了，想看电影的可以存下来慢慢看。",
      });
    };
    const result = await f.app.invoke("tieba.publishing.optimizeRepost", {
      title: resourceTitle,
      body: "这是《求救信号》的电影资料。",
      resourceTitle,
      summary: "电影完整版 4K 高清双语版，支持在线观看。",
      forumName: "电影资源",
      keywords: [
        "《求救信号》电影高清完整版百度云收藏版",
        ...longKeywords,
        ...terms.map((term) => `${term}《求救信号》`),
        "《求救信号》4k高清",
      ],
      resourceIds: [],
    }) as TiebaRepostCopy;
    assert.equal(tiebaRepostTitleUnits(result.title), tiebaRepostTitleLimit, result.title);
    assert.ok(result.title.startsWith("《求救信号》 "));
    assert.equal(result.title.split("《求救信号》").length, 2);
    for (const term of terms) assert.ok(result.title.includes(term), result.title);
  } finally {
    await f.cleanup();
  }
});

test("多吧模型返回相同标题时换用其他相关词，并将资源关键词补入正文", async () => {
  const f = await applicationFixture();
  try {
    const resourceTitle = "《金鱼兜兜圈》";
    const { resourceId } = await f.add(false, {
      searchKeywords: ["连载小说", "百度网盘", "TXT电子书"],
      summary: "《金鱼兜兜圈》是树菜创作的连载小说，TXT电子书放在百度网盘。",
    });
    const received: string[][] = [];
    f.app.ai.resourceExport = async <T>(
      _name: string, schema: z.ZodType<T>, instructions: string, payload: unknown,
    ) => {
      const prompt = payload as {
        keywords: string[];
        resourceKeywords: string[];
        otherTitles?: string[];
      };
      received.push(prompt.otherTitles ?? []);
      assert.ok(prompt.keywords.includes("《金鱼兜兜圈》 小说"));
      assert.deepEqual(prompt.resourceKeywords, ["连载小说", "百度网盘", "TXT电子书"]);
      assert.match(instructions, /标题未能容纳的作者、内容、格式、版本或合集词放进具体句子/);
      return schema.parse({
        resourceName: "金鱼兜兜圈",
        title: "《金鱼兜兜圈》 树菜 连载小说 TXT电子书",
        body: "《金鱼兜兜圈》的电子版放在一起了。文件按原来的顺序整理，手机和电脑都能直接打开文本，按文件名找就行。想继续看这本书的朋友，可以先把文件保存到自己的网盘，留着慢慢看。",
      });
    };
    const input = {
      title: resourceTitle,
      body: "文件是TXT格式，按连载顺序整理。",
      resourceTitle,
      summary: "树菜的小说，整理了电子版文件。",
      keywords: [
        "《金鱼兜兜圈》 小说",
        "《金鱼兜兜圈》 TXT",
        "《金鱼兜兜圈》 连载",
        "《金鱼兜兜圈》 电子版",
        "《金鱼兜兜圈》 by",
        "《金鱼兜兜圈》 最新",
        "《金鱼兜兜圈》 在哪",
        "《金鱼兜兜圈》 未删减",
      ],
      resourceIds: [resourceId],
    };
    const titles: string[] = [];
    for (const forumName of ["电子书资源", "office技巧", "小说交流"]) {
      const result = await f.app.invoke("tieba.publishing.optimizeRepost", {
        ...input, forumName, otherTitles: [...titles],
      }) as TiebaRepostCopy;
      assert.ok(result.title.startsWith(resourceTitle) && tiebaRepostTitleUnits(result.title) <= tiebaRepostTitleLimit);
      assert.doesNotMatch(result.title, /\bby\b|最新|在哪|未删减/iu);
      assert.match(result.title, /TXT/i);
      assert.match(result.body, /连载小说，TXT电子书放在百度网盘/);
      titles.push(result.title);
    }
    assert.equal(new Set(titles.map(tiebaRepostTitleKey)).size, 3);
    assert.deepEqual(received, [[], [titles[0]], titles.slice(0, 2)]);
  } finally {
    await f.cleanup();
  }
});

test("同一账号的多吧转帖逐吧核对，重启后继续原批次并保留每吧回执", async () => {
  const f = await fixture();
  try {
    const [first] = f.targets.targets();
    const second = {
      ...first,
      id: "tiebatarget_second",
      forumId: "101",
      name: "表格练习",
    };
    f.targets.saveTarget(second);
    const { copyIds, title, body } = f.input();
    const input = {
      threadId: "600",
      targetIds: [first.id, second.id],
      draftVersions: [],
      copyIds,
      title,
      body,
    };
    const opened: string[] = [];
    f.ports.tiebaTopics!.prepareRepost = async (
      _account,
      _uid,
      payload,
      checkpoint,
    ) => {
      await checkpoint();
      opened.push(payload.forumId);
    };
    const readReceipt = f.ports.tiebaTopics!.reconcile;
    f.ports.tiebaTopics!.reconcileRepost = async (
      account,
      uid,
      payload,
      at,
    ) => {
      const receipt = await readReceipt(
        account,
        uid,
        { ...payload, images: [] },
        at,
        null,
      );
      if (payload.forumId === first.forumId) return receipt;
      return {
        ...receipt,
        threadId: "2000",
        postId: "20001",
        url: tiebaThreadUrl("2000", "20001"),
      };
    };
    const batch = await f.service.saveRepost(
      tiebaRepostSaveSchema.parse(input),
    );
    const [firstDraft, secondDraft] = batch.drafts.sort(
      (a, b) => a.repostOrder! - b.repostOrder!,
    );
    const submit = (id: string) =>
      f.service.submit({
        id,
        version: f.service.store.draft(id)!.version,
        confirmed: true,
      });
    assert.deepEqual(
      [firstDraft.targetId, secondDraft.targetId],
      input.targetIds,
    );
    assert.notEqual(firstDraft.id, secondDraft.id);
    await submit(firstDraft.id);
    await submit(secondDraft.id);
    assert.match(f.service.store.draft(secondDraft.id)!.message, /结果待核对/);
    assert.equal(f.service.store.draft(secondDraft.id)!.submittedAt, null);
    await f.service.reconcile({ id: firstDraft.id });
    await submit(secondDraft.id);
    assert.match(f.service.store.draft(secondDraft.id)!.message, /不足60秒/);
    f.restart();
    f.advance();
    await submit(secondDraft.id);
    await f.service.reconcile({ id: secondDraft.id });
    assert.deepEqual(opened, [first.forumId, second.forumId]);
    assert.deepEqual(
      f.service
        .publications()
        .map(({ threadId }) => threadId)
        .sort(),
      ["1000", "2000"],
    );
    assert.equal(f.publishes, 0);

    f.advance();
    const unrelated = await f.service.saveRepost({
      ...input,
      threadId: "601",
      targetIds: [second.id],
    });
    await submit(unrelated.savedDraftId!);
    assert.match(
      f.service.store.draft(unrelated.savedDraftId!)!.message,
      /相同正文已有账号提交/,
    );
    assert.equal(opened.length, 2);
  } finally {
    await f.cleanup();
  }
});

test("转帖批次拒绝混用账号和重复贴吧，修改目标时原子替换未提交草稿", async () => {
  const f = await fixture();
  try {
    const [first] = f.targets.targets();
    const second = {
      ...first,
      id: "tiebatarget_second",
      forumId: "101",
      name: "表格练习",
    };
    f.targets.saveTarget(second);
    const environment = await f.environments.save({
      name: "另一账号环境",
      engine: "bitbrowser",
      profileId: "second-fixture",
    });
    f.uid = "222";
    const other = f.accounts.add("tieba", "其他账号", environment.id);
    await f.accounts.verify(other.id);
    const otherTarget = {
      ...second,
      id: "tiebatarget_other",
      accountId: other.id,
      uid: "222",
      stamp: f.environments.stamp({ kind: "website", id: other.id }),
    };
    f.targets.saveTarget(otherTarget);
    const { copyIds, title, body } = f.input();
    const input = {
      threadId: "602",
      targetIds: [first.id, second.id],
      draftVersions: [],
      copyIds,
      title,
      body,
    };
    await assert.rejects(
      f.service.saveRepost({ ...input, targetIds: [first.id, otherTarget.id] }),
      /同一账号/,
    );
    await assert.rejects(
      f.service.saveRepost({ ...input, targetIds: [first.id, first.id] }),
      /重复选择/,
    );
    assert.equal(f.service.snapshot().drafts.length, 0);
    const saved = await f.service.saveRepost(input);
    const draftVersions = saved.drafts.map(({ id, version }) => ({
      id,
      version,
    }));
    await assert.rejects(f.service.saveRepost(input), /草稿已更新/);
    const narrowed = await f.service.saveRepost({
      ...input,
      targetIds: [second.id],
      draftVersions,
    });
    assert.deepEqual(
      narrowed.drafts.map(({ targetId }) => targetId),
      [second.id],
    );
    assert.equal(f.service.store.draft(saved.savedDraftId!), null);
    await assert.rejects(
      f.service.saveRepost({ ...input, draftVersions }),
      /草稿已更新/,
    );
  } finally {
    await f.cleanup();
  }
});

test("转帖为未转存链接沿用绑定账号和原队列，同一链接并发或重复提交只入队一次", async () => {
  const url = "https://pan.baidu.com/s/1External";
  const now = new Date().toISOString();
  const files = [{ id: "file1", name: "表格.xlsx", isDirectory: false, size: 88, parentId: "0" }];
  const intake = {
    title: "整理版表格练习",
    category: "学习与考试",
    tags: ["表格"],
    summary: "分主题练习",
    searchKeywords: ["表格练习", "筛选练习"],
  };
  let inspected = 0;
  let enqueued = 0;
  let authorized = false;
  const f = await fixture({
    async inspect(accountId, source) {
      inspected++;
      assert.equal(accountId, "drive_test");
      assert.equal(source.code, "x123");
      if (!authorized) throw new AppError("USER_ACTION_REQUIRED", "请在原账号窗口完成验证。");
      return { title: "表格练习", selectedFiles: files };
    },
    async enqueue(input) {
      enqueued++;
      assert.equal(input.accountId, "drive_test");
      assert.equal(input.sourceText, url);
      assert.deepEqual(input.selectedFiles, files);
      assert.equal(input.enqueue, true);
      assert.equal(input.title, intake.title);
      assert.equal(input.category, intake.category);
      assert.deepEqual(input.tags, intake.tags);
      assert.equal(input.summary, intake.summary);
      assert.deepEqual(input.searchKeywords, intake.searchKeywords);
      f.db.run("INSERT INTO resources(id,title,source_url,source_key,provider,category,tags,summary,created_at,updated_at) VALUES('new_resource',?,?,'1External','baidu','其他','[]','',?,?)", input.title, url, now, now);
      f.db.run("INSERT INTO copies(id,resource_id,account_id,directory,created_at,updated_at) VALUES('new_copy','new_resource','drive_test','/表格练习',?,?)", now, now);
      f.db.run("INSERT INTO jobs(id,copy_id,kind,stage,created_at,updated_at) VALUES('new_job','new_copy','transfer','queued',?,?)", now, now);
    },
  });
  try {
    const input = tiebaRepostTransferSchema.parse({
      url,
      code: "x123",
      title: "表格",
      accountId: "drive_test",
      intake,
    });
    assert.deepEqual(await f.service.transferRepost(input), {
      code: "USER_ACTION_REQUIRED",
      message: "请在原账号窗口完成验证。",
    });
    assert.deepEqual(await f.service.repostResources([url]), []);
    assert.equal(enqueued, 0);
    authorized = true;
    const first = f.service.transferRepost(input);
    await assert.rejects(() => f.service.transferRepost(input), /准备转存/);
    await first;
    await f.service.transferRepost(input);
    assert.equal(inspected, 2);
    assert.equal(enqueued, 1);
    assert.deepEqual((await f.service.repostResources([url]))[0].job, {
      id: "new_job", stage: "queued", error: null, errorCode: null,
    });
  } finally {
    await f.cleanup();
  }
});
