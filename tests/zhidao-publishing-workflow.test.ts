import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fixture, file } from "./helpers";
import { AiService } from "../core/ai";
import { AppError } from "../core/errors";
import { ZhidaoPublishingWorkflow } from "../core/zhidao/publishing-workflow";
import {
  preparePublishingSchema,
  type PublishingRecord,
  publishingRowsWithLinks,
  publishingLinkIssue,
} from "../shared/zhidao-workflow";
import type { ShareCreation } from "../core/share-creation";
import type { ShareCreationReceipt } from "../shared/share-creation";
import { readXlsx } from "../core/table-files";
import type { Account, ShareCheck } from "../shared/types";
import {
  defaultGenerationRules,
  generationHtml,
  generationQuestion,
} from "../shared/zhidao-generation";
import {
  planPublishingTopics,
  publishingGenerationInstruction,
} from "../core/zhidao/publishing-generation";
import coverageReplay from "./fixtures/zhidao-keyword-coverage-20261125.json";
import clockReplay from "./fixtures/zhidao-clock-siliconflow-plan.json";
import seasonReplay from "./fixtures/zhidao-season-range-replay.json";

type GenerationInput = {
  resource: {
    title: string;
    summary: string;
    category: string;
    files: { name: string }[];
  };
  rows: {
    index: number;
    keyword: string;
    kind?: string;
    answerPoints?: string[];
    corrections?: string[];
    previousDraft?: { question: string; introduction: string };
  }[];
  previous: { question: string; introduction: string }[];
};

async function setup() {
  const f = await fixture();
  await f.app.secrets.set("openrouter", "fixture-key");
  f.app.db.setSetting("model", "fixture-model");
  const aiCalls: GenerationInput[] = [];
  let planOutput: unknown;
  let reviewOutput: unknown = { issues: [] };
  const reviewCalls: unknown[] = [];
  const planCalls: unknown[] = [];
  const researchCalls: unknown[] = [];
  const instructions = new Map<string, string>();
  let aiOutput: ((input: GenerationInput) => unknown) | undefined;
  let beforeAi: (() => Promise<void> | void) | undefined;
  f.app.ai.resourceExport = (async (
    _name,
    schema,
    instruction,
    input,
    _images,
    options,
  ) => {
    instructions.set(_name, instruction);
    if (_name === "zhidao_publishing_research") {
      options?.beforeRequest?.();
      researchCalls.push(input);
      return schema.parse({
        facts: [],
        gaps: ["测试未提供外部资料，知识题须使用资源说明"],
      });
    }
    if (_name === "zhidao_publishing_plan") {
      options?.beforeRequest?.();
      planCalls.push(input);
      const words = (input as { keywords: unknown[] }).keywords;
      return schema.parse(
        planOutput ?? {
          groups: words.slice(0, 20).map((_, index) => ({
            index,
            intent: `办公练习主题${index + 1}获取`,
            related:
              index === 0
                ? words.slice(20).map((_, offset) => offset + 20)
                : [],
          })),
          excluded: [],
        },
      );
    }
    if (_name === "zhidao_publishing_review") {
      options?.beforeRequest?.();
      reviewCalls.push(input);
      return schema.parse(
        typeof reviewOutput === "function" ? reviewOutput(input) : reviewOutput,
      );
    }
    assert.equal(instruction, publishingGenerationInstruction);
    options?.beforeRequest?.();
    const value = input as GenerationInput;
    aiCalls.push(value);
    await beforeAi?.();
    const title = value.resource.title.slice(0, 14);
    const version = value.resource.title.match(/v\d+(?:\.\d+)+/i)?.[0] || "";
    const perspectives = [
      "此条围绕",
      "从已提供的说明出发核对",
      "可以关注",
      "阅读资源信息时留意",
      "结合当前需要查看",
      "按资料中的现有说明理解",
      "查阅时可重点确认",
      "整理使用计划时先看",
    ];
    const closings = [
      "整理已有资源信息。",
      "，不要把资源名称当作完整目录。",
      "，未阅读的内容仍需自行核对。",
      "，再判断材料是否适合当前的练习安排。",
    ];
    return schema.parse(
      aiOutput
        ? aiOutput(value)
        : {
            rows: value.rows.map(({ index, keyword }) => ({
              index,
              question: `${title}${version && !title.includes(version) ? ` ${version}` : ""}的${keyword}百度网盘在哪？`,
              introduction: `${value.resource.summary || `${value.resource.category}分类下可见${value.resource.files.map((file) => file.name).join("、")}。`}${perspectives[index % perspectives.length]}「${keyword}」${closings[Math.floor(index / perspectives.length) % closings.length]}`,
            })),
          },
    );
  }) as typeof f.app.ai.resourceExport;
  const account = (await f.app.invoke("account.add", {
    provider: "baidu",
    alias: "百度资料",
  })) as Account;
  await f.app.invoke("account.check", { id: account.id });
  const saved = await f.add(false, {
    accountId: account.id,
    sourceText: "https://pan.baidu.com/s/source-workflow",
  });
  f.app.db.run(
    "UPDATE copies SET status='ready',owner_uid=?,verified_at='2026-11-19',files=?,share_id='canonical',share_url='https://pan.baidu.com/s/canonical',share_owner_uid=?,share_verified_at='2026-11-19' WHERE id=?",
    f.provider.uid,
    JSON.stringify([file]),
    f.provider.uid,
    saved.copyId,
  );
  await f.app.secrets.set(`share:${saved.copyId}`, "abcd");
  let saves = 0,
    creates = 0,
    rechecks = 0,
    sessions = 0,
    checks = 0;
  let afterCreate: (() => void) | undefined;
  let uncertain = false;
  let checkFailure: Pick<ShareCheck, "status" | "message"> | null = null;
  const receipts = new Map<string, ShareCreationReceipt>();
  const shares = {
    withIndependentSession: async <T>(
      _id: string,
      action: () => Promise<T>,
    ) => {
      sessions++;
      return action();
    },
    options: async () => ({ issue: null }),
    result: async (id: string) => receipts.get(id) ?? null,
    recheck: async (id: string) => {
      rechecks++;
      return receipts.get(id)!;
    },
    createIndependent: async (input: {
      operationId: string;
      copyId: string;
    }) => {
      creates++;
      const receipt: ShareCreationReceipt = {
        ...input,
        state: uncertain ? "uncertain" : "success",
        url: uncertain
          ? undefined
          : `https://pan.baidu.com/s/independent-${creates}`,
        code: "abcd",
        createdAt: new Date().toISOString(),
        expiresInDays: 0,
        message: uncertain ? "待核对" : "已创建",
      };
      receipts.set(input.operationId, receipt);
      afterCreate?.();
      return receipt;
    },
  } as unknown as ShareCreation;
  f.ports.baiduShareReader = {
    inspect: async (source) => ({
      ...(await f.provider.inspect(account, source)),
      files: [file],
    }),
    isOpen: () => false,
    open: async () => {},
    close: () => {},
  } as typeof f.ports.baiduShareReader;
  const flow = new ZhidaoPublishingWorkflow({
    repo: f.app.repo,
    ai: f.app.ai,
    secrets: f.app.secrets,
    ports: f.ports,
    shareCreation: shares,
    changed: () => {},
    checkShare: async (copyId) => {
      checks++;
      if (checkFailure)
        return { copyId, checkedAt: new Date().toISOString(), ...checkFailure };
      if (f.app.repo.getCopy(copyId).status === "recorded")
        f.app.db.run(
          "UPDATE copies SET status='ready',owner_uid=?,verified_at='2026-11-19',share_owner_uid=?,share_verified_at='2026-11-19',files=? WHERE id=?",
          f.provider.uid,
          f.provider.uid,
          JSON.stringify([file]),
          copyId,
        );
      return {
        copyId,
        status: "valid",
        checkedAt: "2026-11-19",
        message: "已核验",
      };
    },
    saveResource: async (input) => {
      saves++;
      return f.app.saveResource(input);
    },
  });
  const resource = {
    key: randomUUID(),
    resourceId: saved.resourceId,
    copyId: saved.copyId,
    title: "办公练习清单",
    link: "https://pan.baidu.com/s/source-workflow",
    category: "效率办公",
    summary: "包含表格整理、数据核对和月报练习，面向已掌握基础公式的读者。",
    keywords: ["办公表格练习", "月报模板练习"],
  };
  return {
    ...f,
    flow,
    resource,
    account,
    saved,
    receipts,
    aiCalls,
    planCalls,
    researchCalls,
    reviewCalls,
    instructions,
    setReviewOutput: (value: unknown) => {
      reviewOutput = value;
    },
    setPlanOutput: (value: unknown) => {
      planOutput = value;
    },
    setAiOutput: (callback: typeof aiOutput) => {
      aiOutput = callback;
    },
    setBeforeAi: (callback: typeof beforeAi) => {
      beforeAi = callback;
    },
    setUncertain: (value: boolean) => {
      uncertain = value;
    },
    setAfterCreate: (callback: () => void) => {
      afterCreate = callback;
    },
    counts: () => ({ saves, creates, rechecks, sessions, checks }),
    setCheckFailure: (value: typeof checkFailure) => {
      checkFailure = value;
    },
  };
}

test("本地副本的分享检查连接失败按未完成保存，显示原因；重试只继续检查及建链，不重新转存", async () => {
  const f = await setup();
  try {
    await f.flow.prepare(f.resource, "");
    const copy = f.app.repo.getCopy(f.saved.copyId);
    f.setCheckFailure({
      status: "unavailable",
      message: "无法连接比特浏览器本地服务。",
    });
    await assert.rejects(
      () => f.flow.shares(f.resource.key),
      (error) => {
        assert.equal(
          (error as { code: string }).code,
          "SHARE_CHECK_UNAVAILABLE",
        );
        assert.match((error as Error).message, /比特浏览器本地服务/);
        return true;
      },
    );
    const failed = f.flow.get(f.resource.key);
    assert.equal(failed.shareCheck?.status, "unavailable");
    assert.match(failed.message, /分享检查暂未完成/);
    assert.equal(failed.links.length, 0);
    assert.equal(f.counts().creates, 0);
    assert.deepEqual(f.app.repo.getCopy(f.saved.copyId), copy);
    f.setCheckFailure(null);
    assert.equal((await f.flow.shares(f.resource.key)).stage, "ready");
    assert.equal(f.flow.get(f.resource.key).shareCheck?.status, "valid");
    assert.equal(f.counts().saves, 0);
    assert.equal(f.counts().creates, 1);
  } finally {
    await f.cleanup();
  }
});
test("确认失效的入库分享仍阻止建链，展示平台检查结果，与连接失败区分", async () => {
  const f = await setup();
  try {
    await f.flow.prepare(f.resource, "");
    f.setCheckFailure({
      status: "invalid",
      message: "原分享已失效或文件不匹配。",
    });
    await assert.rejects(
      () => f.flow.shares(f.resource.key),
      /原分享已失效或文件不匹配/,
    );
    assert.equal(f.flow.get(f.resource.key).shareCheck?.status, "invalid");
    assert.equal(f.counts().creates, 0);
  } finally {
    await f.cleanup();
  }
});
test("旧的通用失败记录从本地检查恢复具体原因，读取不会发起远端请求或改写记录", async () => {
  const f = await setup();
  try {
    const prepared = await f.flow.prepare(f.resource, "");
    const old = {
      ...prepared,
      stage: "failed",
      message: "本人分享检查未通过，请在资源库处理后继续。",
      updatedAt: "2026-11-20T00:00:00.005Z",
    };
    f.app.db.setSetting(`zhidao-publishing-resource:${prepared.id}`, old);
    f.app.db.run(
      "INSERT INTO share_checks(copy_id,status,checked_at,message) VALUES(?,'unavailable','2026-11-20T00:00:00.000Z','fetch failed')",
      prepared.copyId,
    );
    const read = f.flow.getMany([prepared.id])[0];
    assert.equal(read.shareCheck?.status, "unavailable");
    assert.match(read.message, /检查请求连接失败/);
    assert.equal(f.counts().checks, 0);
    assert.equal(f.counts().creates, 0);
    assert.deepEqual(
      f.app.db.setting(`zhidao-publishing-resource:${prepared.id}`, null),
      old,
    );
  } finally {
    await f.cleanup();
  }
});

test("库中资源跳过转存，保存关键词并含常规分享最多20条；重复点击不重复建链", async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      keywords: Array.from({ length: 20 }, (_, i) => `办公练习主题${i + 1}`),
    };
    await f.flow.prepare(resource, "");
    assert.equal(f.flow.resources("AI办公")[0]?.id, resource.resourceId);
    assert.equal(f.flow.resources("%").length, 0);
    assert.equal(f.counts().saves, 0);
    assert.deepEqual(
      f.app.repo.getResource(resource.resourceId).searchKeywords,
      resource.keywords,
    );
    const result = await f.flow.shares(resource.key);
    assert.equal(result.links.length, 20);
    assert.equal(f.counts().creates, 19);
    assert.equal(f.counts().sessions, 1);
    await f.flow.shares(resource.key);
    assert.equal(f.counts().creates, 19);
    assert.equal(f.counts().sessions, 1);
    assert.equal(
      f.app.repo.getCopy(resource.copyId).shareUrl,
      "https://pan.baidu.com/s/canonical",
    );
    const generated = await f.flow.generate(resource.key);
    assert.equal(generated.rows.length, 20);
    assert.equal(
      new Set(generated.rows.map(({ question }) => question)).size,
      20,
    );
    for (const [index, row] of generated.rows.entries()) {
      const share: PublishingRecord["links"][number] = result.links[index];
      assert.ok(row.answer.includes(`href="${share.url}?pwd=${share.code}"`));
      assert.ok(row.question.includes(resource.title));
      assert.ok(row.question.length >= 5 && row.question.length <= 49);
    }
  } finally {
    await f.cleanup();
  }
});
test("问答使用完整网盘链接、资源简介与可选图片，长名称保留版本号", async () => {
  const f = await setup();
  try {
    const title = "年度练习清单" + "办公资料整理与分析".repeat(5) + " v12.3.4";
    const resource = {
      ...f.resource,
      title,
      summary: "这份清单包含 <月份> 与收支 & 核对说明。",
      image: "https://example.com/cover.jpg?fit=cover&format=jpg",
    };
    await f.flow.prepare(resource, "");
    await f.flow.shares(resource.key);
    const generated = await f.flow.generate(resource.key);
    const first = generated.rows[0];
    assert.ok(first.question.startsWith("年度练习清单"));
    assert.ok(first.question.includes("v12.3.4"));
    assert.ok(first.question.length >= 5 && first.question.length <= 49);
    assert.equal(
      first.answer,
      "<p><strong>点击链接获取网盘资源：</strong><br/></p>" +
        '<p><a href="https://pan.baidu.com/s/canonical?pwd=abcd">https://pan.baidu.com/s/canonical?pwd=abcd</a><br/></p>' +
        "<p>这份清单包含 &lt;月份&gt; 与收支 &amp; 核对说明。此条围绕「办公表格练习」整理已有资源信息。</p>" +
        `<img src="https://example.com/cover.jpg?fit=cover&amp;format=jpg" alt="${title}" />`,
    );
    assert.equal(
      preparePublishingSchema.safeParse({
        resource: { ...resource, image: "file:///tmp/cover.jpg" },
        authorized: true,
      }).success,
      false,
    );
  } finally {
    await f.cleanup();
  }
});

test("旧自动与人工问答保留，缺少图片的旧准备记录可继续使用", async () => {
  const f = await setup();
  try {
    await f.flow.prepare(f.resource, "");
    await f.flow.shares(f.resource.key);
    const generated = await f.flow.generate(f.resource.key);
    const legacyRows = generated.rows.map((row, index) => ({
      ...row,
      question: index ? "旧版月报的表格怎样排版？" : "我已修改过的办公资料问答",
      answer:
        "<p>这项办公内容包含月度表与数据核对指引。</p>" +
        `<p>相关资料：${generated.links[index].url} 提取码：${generated.links[index].code}</p>`,
      reviewed: index === 0,
    }));
    const legacy = { ...generated, rows: legacyRows };
    delete legacy.linkedAnswerFormat;
    f.app.db.setSetting(`zhidao-publishing-resource:${generated.id}`, legacy);
    const resumed = await f.flow.prepare({ ...f.resource, image: "" }, "");
    assert.deepEqual(resumed.rows, legacyRows);
    assert.deepEqual((await f.flow.generate(generated.id)).rows, legacyRows);
    await assert.rejects(
      () => f.flow.generate(generated.id, true),
      /已有编辑或审核/,
    );
    f.flow.saveRows(
      generated.id,
      legacyRows.map((row) => ({ ...row, reviewed: true })),
    );
  } finally {
    await f.cleanup();
  }
});

test("旧版自动问答可套用新格式，保留分享并过滤错误的标题意图", async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      summary: "",
      keywords: ["免费考试网站", "办公资料app"],
    };
    await f.flow.prepare(resource, "");
    const record = await f.flow.shares(resource.key);
    const legacyRows = resource.keywords.map((keyword, index) => {
      const link = record.links[index];
      const input = {
        title: resource.title,
        summary: "",
        link: link.url,
        code: link.code,
        image: "",
      };
      return {
        keyword,
        question: generationQuestion(
          { ...input, title: keyword },
          defaultGenerationRules,
        ),
        answer: generationHtml(input, defaultGenerationRules),
        reviewed: false,
      };
    });
    f.app.db.setSetting(`zhidao-publishing-resource:${record.id}`, {
      ...record,
      rows: legacyRows,
    });
    assert.equal(f.flow.getMany([record.id])[0].canUpgradeLegacy, true);
    assert.deepEqual((await f.flow.generate(record.id)).rows, legacyRows);
    f.setAiOutput((input) => ({
      rows: input.rows.map(({ index }) => ({
        index,
        question: index
          ? "办公练习清单的百度网盘地址在哪里？"
          : "办公练习清单的百度网盘资料可以在哪里获取？",
        introduction: `${index ? "按文件清单核对这份办公练习资料" : "这份效率办公资源保留已有文件"}，其中可见${file.name}，文件名并不代表已经阅读文件内容。`,
      })),
    }));
    const counts = f.counts();
    const updated = (await f.app.invoke("zhidao.workflow.generate", {
      id: record.id,
      upgradeLegacy: true,
    })) as PublishingRecord;
    assert.equal(updated.legacyUpgraded, true);
    assert.equal(updated.linkedAnswerFormat, true);
    assert.deepEqual(updated.links, record.links);
    assert.deepEqual(updated.operations, record.operations);
    assert.deepEqual(f.counts(), counts);
    assert.equal(updated.rows.length, legacyRows.length);
    for (const row of updated.rows) {
      assert.match(row.question, /办公练习清单.*百度网盘/);
      assert.doesNotMatch(row.question, /网站|app/);
      assert.match(row.answer, /^<p><strong>点击链接获取网盘资源：/);
      assert.ok(row.answer.includes("?pwd=abcd"));
      assert.ok(row.answer.includes(file.name));
    }
    assert.deepEqual(
      (await f.flow.generate(record.id, true)).rows,
      updated.rows,
    );
    assert.equal(f.flow.getMany([record.id])[0].canUpgradeLegacy, undefined);
  } finally {
    await f.cleanup();
  }
});

test("有效免码分享直接复用，缺失简介时引用已知分类与文件清单", async () => {
  const f = await setup();
  try {
    const resource = { ...f.resource, summary: "", keywords: ["办公练习"] };
    await f.app.secrets.set(`share:${resource.copyId}`, "");
    await f.flow.prepare(resource, "");
    await f.flow.shares(resource.key);
    const { rows } = await f.flow.generate(resource.key);
    assert.equal(f.counts().creates, 0);
    assert.match(
      rows[0].answer,
      /href="https:\/\/pan\.baidu\.com\/s\/canonical"/,
    );
    assert.ok(rows[0].answer.includes(resource.category));
    assert.ok(rows[0].answer.includes(file.name));
    assert.ok(!rows[0].answer.includes("pwd="));
    f.flow.saveRows(
      resource.key,
      rows.map((row) => ({ ...row, reviewed: true })),
    );
  } finally {
    await f.cleanup();
  }
});
test("库中直接入库的本人分享在准备时核验，不要求跳出流程手动补齐文件归属", async () => {
  const f = await setup();
  try {
    f.app.db.run(
      "UPDATE resources SET source_kind='owned' WHERE id=?",
      f.saved.resourceId,
    );
    f.app.db.run(
      "UPDATE copies SET status='recorded',owner_uid=NULL,verified_at=NULL,share_owner_uid=NULL,share_verified_at=NULL,files='[]' WHERE id=?",
      f.saved.copyId,
    );
    const record = await f.flow.prepare(f.resource, "");
    assert.equal(record.stage, "sharing");
    assert.equal(f.counts().checks, 1);
    assert.equal(f.counts().creates, 0);
    assert.equal(record.copyId, f.saved.copyId);
  } finally {
    await f.cleanup();
  }
});
test("库中未转存草稿沿用原账号与副本，只提交一次原转存队列；已有任务不重复入库", async () => {
  const f = await setup();
  try {
    f.app.db.run(
      "UPDATE copies SET status='draft',owner_uid=NULL,verified_at=NULL,share_owner_uid=NULL,share_verified_at=NULL,files='[]',selected_files='[]' WHERE id=?",
      f.saved.copyId,
    );
    const prepared = await f.flow.prepare(f.resource, "");
    assert.equal(prepared.stage, "transferring");
    assert.equal(prepared.copyId, f.saved.copyId);
    assert.equal(prepared.accountId, f.account.id);
    assert.equal(f.counts().saves, 1);
    await f.flow.prepare(f.resource, "");
    assert.equal(f.counts().saves, 1);
    assert.equal(
      f.app.db.get<{ n: number }>("SELECT COUNT(*) n FROM resources")!.n,
      1,
    );
    assert.equal(
      f.app.db.get<{ n: number }>("SELECT COUNT(*) n FROM copies")!.n,
      1,
    );
    assert.equal(
      f.app.db.get<{ n: number }>(
        "SELECT COUNT(*) n FROM jobs WHERE copy_id=?",
        f.saved.copyId,
      )!.n,
      1,
    );
    const second = { ...f.resource, key: randomUUID() };
    assert.equal((await f.flow.prepare(second, "")).stage, "transferring");
    assert.equal(f.counts().saves, 1);
    const job = f.app.repo
      .jobs()
      .find((entry) => entry.copyId === f.saved.copyId)!;
    f.app.db.run(
      "UPDATE copies SET status='failed',error='测试转存失败' WHERE id=?",
      f.saved.copyId,
    );
    f.app.db.run("UPDATE jobs SET stage='failed' WHERE id=?", job.id);
    const failed = f.flow.get(second.key);
    assert.equal(failed.transferBlocked, true);
    assert.deepEqual(failed.transferRecovery, {
      jobId: job.id,
      stage: "failed",
    });
    assert.match(failed.message, /测试转存失败.*核对并恢复原转存任务/);
    f.app.db.run("UPDATE jobs SET stage='waiting_login' WHERE id=?", job.id);
    const needsLogin = f.flow.get(second.key);
    assert.equal(needsLogin.transferRecovery?.stage, "waiting_login");
    assert.match(needsLogin.message, /登录任务绑定的百度网盘账号/);
    f.app.db.run("UPDATE jobs SET stage='cancelled' WHERE id=?", job.id);
    assert.equal(f.flow.get(second.key).transferRecovery?.stage, "cancelled");
  } finally {
    await f.cleanup();
  }
});
test("批次暂停等待当前回执并保留已完成链接，继续只创建剩余项；整理问答保留人工修改", async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      keywords: ["办公练习", "预算整理", "月报清单", "公式检查"],
    };
    await f.flow.prepare(resource, "");
    f.setAfterCreate(() => f.flow.pause(resource.key));
    const paused = await f.flow.shares(resource.key);
    assert.equal(paused.stage, "paused");
    assert.equal(paused.links.length, 2);
    assert.equal(f.counts().creates, 1);
    f.setAfterCreate(() => {});
    const done = await f.flow.shares(resource.key);
    assert.equal(done.stage, "ready");
    assert.equal(done.links.length, 4);
    assert.equal(f.counts().creates, 3);
    const generated = (await f.flow.generateMany([resource.key]))[0];
    const modified = generated.rows.map((row, index) => ({
      ...row,
      question: index === 0 ? "办公练习清单有哪些内容？" : row.question,
      reviewed: true,
    }));
    f.flow.saveRows(resource.key, modified);
    assert.deepEqual(
      (await f.flow.generateMany([resource.key]))[0].rows,
      modified,
    );
  } finally {
    await f.cleanup();
  }
});
test("未知建链回执只读核对，恢复不再次发起创建", async () => {
  const f = await setup();
  try {
    await f.flow.prepare(f.resource, "");
    f.setUncertain(true);
    assert.equal((await f.flow.shares(f.resource.key)).stage, "uncertain");
    assert.equal((await f.flow.shares(f.resource.key)).stage, "uncertain");
    assert.equal(f.counts().creates, 1);
    assert.equal(f.counts().rechecks, 1);
  } finally {
    await f.cleanup();
  }
});
test("库外失败后恢复原任务并保留转存检查点，完成后接着建链", async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      key: randomUUID(),
      resourceId: "",
      copyId: "",
      title: "预算整理练习",
      link: "https://pan.baidu.com/s/external-workflow",
    };
    const prepared = await f.flow.prepare(resource, f.account.id);
    assert.equal(prepared.stage, "transferring");
    const job = f.app.repo
      .jobs()
      .find((entry) => entry.copyId === prepared.copyId)!;
    f.app.db.run(
      "UPDATE jobs SET stage='needs_review',checkpoint='transfer_requested',error='转存结果待核对' WHERE id=?",
      job.id,
    );
    f.app.db.run(
      "UPDATE copies SET status='needs_review',error='转存结果待核对' WHERE id=?",
      prepared.copyId,
    );
    const blocked = f.flow.get(resource.key);
    assert.equal(blocked.transferBlocked, true);
    assert.deepEqual(blocked.transferRecovery, {
      jobId: job.id,
      stage: "needs_review",
    });
    const concurrentRetries = await Promise.allSettled([
      f.app.invoke("job.retry", { id: job.id }),
      f.app.invoke("job.retry", { id: job.id }),
    ]);
    assert.equal(
      concurrentRetries.filter(({ status }) => status === "fulfilled").length,
      1,
    );
    assert.equal(f.app.repo.getJob(job.id).attempts, 1);
    assert.equal(f.app.repo.getJob(job.id).checkpoint, "transfer_requested");
    assert.equal(f.app.repo.getCopy(prepared.copyId).status, "needs_review");
    const requeued = await f.flow.prepare(resource, f.account.id);
    assert.equal(requeued.stage, "transferring");
    assert.equal(requeued.transferBlocked, false);
    assert.equal(requeued.transferRecovery, undefined);
    assert.equal(
      f.app.repo.jobs().filter((entry) => entry.copyId === prepared.copyId)
        .length,
      1,
    );
    assert.equal(f.counts().saves, 1);
    await assert.rejects(() => f.flow.shares(resource.key), /等待转存完成/);
    f.app.db.run(
      "UPDATE copies SET status='ready',owner_uid=?,verified_at='2026-11-19',files=?,share_id='own',share_url='https://pan.baidu.com/s/newcanonical',share_owner_uid=?,share_verified_at='2026-11-19' WHERE id=?",
      f.provider.uid,
      JSON.stringify([file]),
      f.provider.uid,
      prepared.copyId,
    );
    const ready = await f.flow.shares(resource.key);
    assert.equal(ready.stage, "ready");
    assert.equal(ready.links[0].url, "https://pan.baidu.com/s/newcanonical");
    assert.deepEqual((await f.flow.shares(resource.key)).links, ready.links);
    assert.equal(f.counts().creates, 1);
    const batch = await f.app.invoke("zhidao.workflow.get", {
      ids: [randomUUID(), resource.key],
    });
    assert.deepEqual(batch, [ready]);
  } finally {
    await f.cleanup();
  }
});
test("修改准备过的资源必须重新确认；重复来源及不完整分享不会转存", async () => {
  const f = await setup();
  try {
    await f.flow.prepare(f.resource, "");
    await assert.rejects(
      () => f.flow.prepare({ ...f.resource, keywords: ["修改后的主题"] }, ""),
      /资源信息已变化/,
    );
    const external = {
      ...f.resource,
      key: randomUUID(),
      resourceId: "",
      copyId: "",
    };
    await assert.rejects(
      () => f.flow.prepare(external, f.account.id),
      /已经在资源库/,
    );
    f.ports.baiduShareReader!.inspect = async () => ({
      title: "多页",
      files: [file],
      hasMore: true,
      page: 1,
      parentId: "0",
      shareKey: "multipage",
    });
    await assert.rejects(
      () =>
        f.flow.prepare(
          {
            ...external,
            key: randomUUID(),
            link: "https://pan.baidu.com/s/multipage",
          },
          f.account.id,
        ),
      /超过一页/,
    );
    assert.equal(f.counts().saves, 0);
  } finally {
    await f.cleanup();
  }
});
test("导出要求已审核、合法标题和本资源链接；XLSX固定三列且qid留空", async () => {
  const f = await setup();
  try {
    await f.flow.prepare(f.resource, "");
    await f.flow.shares(f.resource.key);
    const generated = await f.flow.generate(f.resource.key);
    await assert.rejects(() => f.flow.export([generated.id]), /先保存并审核/);
    assert.ok(generated.rows.every(({ answer }) => !answer.includes("<img")));
    assert.throws(
      () =>
        f.flow.saveRows(
          generated.id,
          generated.rows.map((row) => ({
            ...row,
            reviewed: true,
            question: "超".repeat(50),
          })),
        ),
      /缩短/,
    );
    assert.throws(
      () =>
        f.flow.saveRows(
          generated.id,
          generated.rows.map((row) => ({
            ...row,
            reviewed: true,
            answer: "清晰说明内容与使用条件，不带任何资料链接。",
          })),
        ),
      /缺少本资源/,
    );
    const reviewed = generated.rows.map((row) => ({ ...row, reviewed: true }));
    assert.throws(
      () =>
        f.flow.saveRows(generated.id, [
          { ...reviewed[0], question: "找资料" },
          reviewed[1],
        ]),
      /至少需要5字/,
    );
    assert.throws(
      () =>
        f.flow.saveRows(generated.id, [
          {
            ...reviewed[0],
            answer: reviewed[0].answer.slice(
              0,
              reviewed[0].answer.indexOf("</a><br/></p>") +
                "</a><br/></p>".length,
            ),
          },
          reviewed[1],
        ]),
      /填写具体的资源简介/,
    );
    assert.throws(
      () =>
        f.flow.saveRows(generated.id, [
          {
            ...reviewed[0],
            answer: reviewed[0].answer
              .replace(
                /<a\b[^>]*>[\s\S]*?<\/a>/,
                (anchor) => `<!--${anchor}-->`,
              )
              .concat("<p>https://pan.baidu.com/s/canonical?pwd=abcd</p>"),
          },
          reviewed[1],
        ]),
      /使用 HTML 超链接/,
    );
    assert.throws(
      () =>
        f.flow.saveRows(generated.id, [
          { ...reviewed[0], answer: reviewed[1].answer },
          reviewed[1],
        ]),
      /与这条问答分配的分享不一致/,
    );
    assert.throws(
      () =>
        f.flow.saveRows(generated.id, [
          {
            ...reviewed[0],
            answer: reviewed[0].answer.replaceAll("pwd=abcd", "pwd=zzzz"),
          },
          reviewed[1],
        ]),
      /与这条问答分配的分享不一致/,
    );
    f.flow.saveRows(generated.id, reviewed);
    let content: Uint8Array | undefined;
    f.ports.saveFile = async (_name, bytes) => {
      content = bytes;
      return "/tmp/问答.xlsx";
    };
    assert.equal(await f.flow.export([generated.id]), "/tmp/问答.xlsx");
    const table = readXlsx(Buffer.from(content!));
    assert.deepEqual(table[0], ["qid", "问题标题", "回答内容"]);
    assert.deepEqual(
      table.slice(1),
      generated.rows.map((row) => ["", row.question, row.answer]),
    );
    const rows = f.flow.get(generated.id).rows;
    f.flow.saveRows(
      generated.id,
      rows.map((row) => ({ ...row, question: rows[0].question })),
    );
    await assert.rejects(() => f.flow.export([generated.id]), /重复标题/);
    f.flow.saveRows(
      generated.id,
      generated.rows.map((row) => ({ ...row, reviewed: true })),
    );
    f.app.db.run(
      "UPDATE copies SET share_url='https://pan.baidu.com/s/replaced' WHERE id=?",
      f.saved.copyId,
    );
    await assert.rejects(
      () => f.flow.export([generated.id]),
      /本人分享或归属已变化/,
    );
  } finally {
    await f.cleanup();
  }
});
test("入口约束百度链接、明确授权及每份100个关键词上限", () => {
  const resource = {
    key: randomUUID(),
    title: "目录",
    link: "https://pan.baidu.com/s/source",
    category: "学习资料",
    keywords: ["目录说明"],
  };
  assert.equal(
    preparePublishingSchema.safeParse({ resource, authorized: true }).success,
    true,
  );
  assert.equal(
    preparePublishingSchema.safeParse({ resource, authorized: false }).success,
    false,
  );
  assert.equal(
    preparePublishingSchema.safeParse({
      resource: { ...resource, link: "https://example.com" },
      authorized: true,
    }).success,
    false,
  );
  assert.equal(
    preparePublishingSchema.safeParse({
      resource: {
        ...resource,
        keywords: Array.from({ length: 101 }, (_, i) => `主题${i}`),
      },
      authorized: true,
    }).success,
    false,
  );
});

test("每个关键词有独立 AI 标题与简介，20行分三批并提供原事实和历史结果", async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      keywords: Array.from({ length: 20 }, (_, i) => `办公练习${i + 1}`),
    };
    await f.flow.prepare(resource, "");
    const prepared = await f.flow.shares(resource.key);
    const result = await f.flow.generate(resource.key);
    assert.deepEqual(
      f.aiCalls.map((call) => call.rows.length),
      [8, 8, 4],
    );
    assert.equal(
      new Set(
        result.rows.map((row) =>
          row.answer.replace(/https?:\/\/[^<\s]+/g, "URL"),
        ),
      ).size,
      20,
    );
    assert.equal(new Set(result.rows.map((row) => row.question)).size, 20);
    assert.deepEqual(
      result.rows.map((row) => row.keyword),
      resource.keywords,
    );
    assert.ok(
      result.rows.every(
        (row) => row.answer.includes(row.keyword) && !row.reviewed,
      ),
    );
    assert.equal(f.aiCalls[0].resource.summary, resource.summary);
    assert.deepEqual(f.aiCalls[0].resource.files, []);
    assert.equal(f.aiCalls[1].previous.length, 8);
    assert.deepEqual(result.links, prepared.links);
    assert.equal(result.generation?.status, "completed");
    await f.flow.generate(resource.key);
    assert.equal(f.aiCalls.length, 3, "读取既有结果不能再次计费");
  } finally {
    await f.cleanup();
  }
});

test("第二批失败保留首批，刷新/中断只读状态，手动继续只请求剩余关键词", async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      keywords: Array.from({ length: 9 }, (_, i) => `办公练习${i + 1}`),
    };
    await f.flow.prepare(resource, "");
    await f.flow.shares(resource.key);
    f.setBeforeAi(() => {
      if (f.aiCalls.length === 2) throw new Error("模型连接超时，费用待核对");
    });
    await assert.rejects(() => f.flow.generate(resource.key), /模型连接超时/);
    const failed = f.flow.get(resource.key);
    assert.equal(failed.generation?.drafts.length, 8);
    assert.equal(failed.generation?.status, "failed");
    assert.equal(failed.rows.length, 0);
    assert.equal(f.flow.isBusy, false);
    await assert.rejects(() => f.flow.export([resource.key]), /先保存并审核/);
    assert.throws(() => f.flow.saveRows(resource.key, []), /完成剩余/);
    failed.generation!.status = "running";
    f.app.db.setSetting(`zhidao-publishing-resource:${resource.key}`, failed);
    assert.equal(f.flow.get(resource.key).generation?.status, "paused");
    assert.equal(f.aiCalls.length, 2);
    f.setBeforeAi(undefined);
    const result = await f.flow.generate(resource.key);
    assert.deepEqual(
      f.aiCalls.map((call) => call.rows.map((row) => row.index)),
      [[0, 1, 2, 3, 4, 5, 6, 7], [8], [8]],
    );
    assert.equal(result.rows.length, 9);
    assert.deepEqual(
      result.generation?.drafts.slice(0, 8),
      failed.generation?.drafts,
    );
  } finally {
    await f.cleanup();
  }
});

test("拒绝重复资源介绍、仅换口头前缀的标题、重复平台词和错位返回，不自动重试", async () => {
  const f = await setup();
  try {
    await f.flow.prepare(f.resource, "");
    await f.flow.shares(f.resource.key);
    const output = (kind: string, input: GenerationInput) => ({
      rows: input.rows.map(({ index }) => ({
        index: kind === "index" ? 0 : index,
        question:
          kind === "title"
            ? `${index ? "请问" : ""}办公练习清单的百度网盘地址在哪？`
            : kind === "intent"
              ? `办公练习${index}的百度网盘版本怎么区分？`
              : kind === "platform"
                ? `办公练习${index}百度网盘的百度网盘地址在哪？`
                : `办公练习${index}的百度网盘资料在哪？`,
        introduction:
          kind === "keyword-only"
            ? `这份资料包含表格整理和月报练习，可根据已有目录核对「${input.rows.find((row) => row.index === index)?.keyword}」所对应的内容。`
            : `这份资料包含表格整理和月报练习，可根据已有目录核对${kind === "intro" ? "学习内容" : `第${index + 1}项练习内容`}。`,
      })),
    });
    for (const kind of [
      "intro",
      "keyword-only",
      "title",
      "platform",
      "index",
      "intent",
    ]) {
      f.setAiOutput((input) => output(kind, input));
      const count = f.aiCalls.length;
      await assert.rejects(
        () => f.flow.generate(f.resource.key),
        /重复|不对应|获取|方法类/,
      );
      assert.equal(f.aiCalls.length, count + 1);
      assert.equal(f.flow.get(f.resource.key).generation?.drafts.length, 0);
      assert.equal(f.flow.get(f.resource.key).rows.length, 0);
    }
    f.setAiOutput((input) => ({
      rows: output("normal", input).rows.reverse(),
    }));
    const result = await f.flow.generate(f.resource.key);
    assert.match(result.rows[0].question, /办公练习0/);
    assert.match(result.rows[1].question, /办公练习1/);
  } finally {
    await f.cleanup();
  }
});

test("AI 优化保留已确认条目和分享，仅重写未确认内容并隔离旧编辑缓存版本", async () => {
  const f = await setup();
  try {
    await f.flow.prepare(f.resource, "");
    await f.flow.shares(f.resource.key);
    const original = await f.flow.generate(f.resource.key);
    f.flow.saveRows(
      original.id,
      original.rows.map((row, i) => ({ ...row, reviewed: i === 0 })),
    );
    f.setAiOutput((input) => ({
      rows: input.rows.map(({ index, keyword }) => ({
        index,
        question: `办公练习清单里${keyword}对应的百度网盘资料在哪？`,
        introduction: `关于${keyword}，已知清单包含表格整理与月报练习，内容以已提供的资源介绍为依据。`,
      })),
    }));
    const result = await f.flow.generate(original.id, false, true);
    assert.deepEqual(result.rows[0], { ...original.rows[0], reviewed: true });
    assert.notEqual(result.rows[1].answer, original.rows[1].answer);
    assert.notEqual(result.generation?.id, original.generation?.id);
    assert.deepEqual(
      f.aiCalls.at(-1)?.rows.map((row) => row.index),
      [1],
    );
    assert.deepEqual(result.links, original.links);
    assert.deepEqual(result.operations, original.operations);
    await assert.rejects(
      () =>
        f.app.invoke("zhidao.workflow.saveRows", {
          id: result.id,
          generationId: original.generation?.id,
          rows: original.rows.map((row) => ({ ...row, reviewed: true })),
        }),
      /生成版本已更新/,
    );
    await assert.rejects(
      () =>
        f.app.invoke("zhidao.workflow.saveRows", {
          id: result.id,
          rows: original.rows.map((row) => ({ ...row, reviewed: true })),
        }),
      /生成版本已更新/,
    );
    assert.deepEqual(f.flow.get(result.id).rows, result.rows);
    const count = f.aiCalls.length;
    f.flow.saveRows(
      result.id,
      result.rows.map((row) => ({ ...row, reviewed: true })),
    );
    await f.flow.generate(result.id, false, true);
    assert.equal(f.aiCalls.length, count);
  } finally {
    await f.cleanup();
  }
});

test("AI 生成期间锁定重复提交，写入前核对最新问答且不覆盖并发修改", async () => {
  const f = await setup();
  let release!: () => void;
  try {
    await f.flow.prepare(f.resource, "");
    await f.flow.shares(f.resource.key);
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    f.setBeforeAi(() => {
      started();
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    const pending = f.flow.generate(f.resource.key);
    await entered;
    await assert.rejects(() => f.flow.generate(f.resource.key), /正在处理/);
    assert.equal(f.aiCalls.length, 1);
    const current = f.flow.get(f.resource.key);
    current.rows = [
      {
        keyword: f.resource.keywords[0],
        question: "人工保留的问答在哪里？",
        answer: "这份资源的信息已由用户进行具体修改与核对。",
        reviewed: false,
      },
    ];
    f.app.db.setSetting(`zhidao-publishing-resource:${current.id}`, current);
    release();
    await assert.rejects(() => pending, /生成期间资源或问答已变化/);
    assert.deepEqual(f.flow.get(current.id).rows, current.rows);
  } finally {
    release?.();
    await f.cleanup();
  }
});

test("多资源 AI 生成失败不会回滚已完成资源，继续也不会重复请求已完成资源", async () => {
  const f = await setup();
  try {
    const second = {
      ...f.resource,
      key: randomUUID(),
      title: "季度复盘清单",
      keywords: ["季度复盘"],
    };
    for (const resource of [f.resource, second]) {
      await f.flow.prepare(resource, "");
      await f.flow.shares(resource.key);
    }
    f.setBeforeAi(() => {
      if (f.aiCalls.length === 2) throw new Error("第二份生成中断");
    });
    await assert.rejects(
      () => f.flow.generateMany([f.resource.key, second.key]),
      /第二份/,
    );
    assert.equal(f.flow.get(f.resource.key).generation?.status, "completed");
    assert.equal(f.flow.get(second.key).generation?.status, "failed");
    f.setBeforeAi(undefined);
    const result = await f.flow.generateMany([f.resource.key, second.key]);
    assert.equal(result.length, 2);
    assert.equal(
      f.aiCalls.filter((call) => call.resource.title === f.resource.title)
        .length,
      1,
    );
    assert.equal(f.aiCalls.length, 3);
  } finally {
    await f.cleanup();
  }
});

test("未配置文案模型时阻止生成，不创建半成品或调用模型", async () => {
  const f = await setup();
  try {
    await f.flow.prepare(f.resource, "");
    await f.flow.shares(f.resource.key);
    f.app.db.setSetting("model", "");
    await assert.rejects(
      () => f.flow.generate(f.resource.key),
      /选择文案创作模型/,
    );
    assert.equal(f.aiCalls.length, 0);
    assert.equal(f.flow.get(f.resource.key).generation, undefined);
    assert.equal(f.flow.get(f.resource.key).rows.length, 0);
  } finally {
    await f.cleanup();
  }
});

test("新五步完整流程：先归并最多20条、审核删减后按实际条数建链，排序编辑不会串链，导出三列", async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      keywords: Array.from({ length: 25 }, (_, i) => `办公专题${i + 1}`),
    };
    f.flow.planMany([resource]);
    assert.deepEqual(f.counts(), {
      saves: 0,
      creates: 0,
      rechecks: 0,
      sessions: 0,
      checks: 0,
    });
    await assert.rejects(() => f.flow.prepare(resource, ""), /先生成并确认/);
    const generated = await f.flow.generate(resource.key);
    assert.equal(generated.rows.length, 20);
    assert.equal(generated.rows[0].relatedKeywords?.length, 5);
    assert.equal(generated.links.length, 0);
    assert.ok(
      generated.rows.every((row) => row.id && !row.answer.includes("https://")),
    );
    assert.equal(f.counts().creates, 0);
    assert.equal(f.counts().checks, 0);
    await assert.rejects(() => f.flow.shares(resource.key), /先生成并确认/);
    const chosen = generated.rows
      .slice(0, 4)
      .reverse()
      .map((row) => ({ ...row, reviewed: true }));
    const saved = f.flow.saveRows(
      resource.key,
      chosen,
      generated.generation!.id,
    );
    assert.throws(
      () => f.flow.saveRows(resource.key, saved.rows, randomUUID()),
      /版本已更新/,
    );
    await f.flow.prepare(resource, "");
    const ready = await f.flow.shares(resource.key);
    assert.equal(ready.links.length, 4);
    assert.equal(f.counts().creates, 3);
    assert.equal(publishingLinkIssue([ready]), "");
    const byId = { ...ready.rowShares };
    const edited = [
      { ...ready.rows[2], question: "办公练习专题的百度网盘地址在哪？" },
      ready.rows[0],
      ready.rows[1],
    ];
    const reordered = f.flow.saveRows(ready.id, edited, ready.generation!.id);
    assert.deepEqual(
      reordered.rows.map((row) => reordered.rowShares![row.id!]),
      edited.map((row) => byId[row.id!]),
    );
    await f.flow.shares(ready.id);
    assert.equal(f.counts().creates, 3);
    let output: Uint8Array | undefined;
    f.ports.saveFile = async (_name, bytes) => {
      output = bytes;
      return "/tmp/问答.xlsx";
    };
    await f.flow.export([ready.id]);
    const table = readXlsx(Buffer.from(output!));
    assert.deepEqual(table[0], ["qid", "问题标题", "回答内容"]);
    assert.deepEqual(
      table.slice(1),
      publishingRowsWithLinks(reordered).map((row) => [
        "",
        row.question,
        row.answer,
      ]),
    );
    assert.equal(table.length, 4);
    assert.equal(
      new Set(table.slice(1).map((row) => row[2].match(/href="([^"]+)/)?.[1]))
        .size,
      3,
    );
    assert.deepEqual(f.flow.get(ready.id).resource.keywords, resource.keywords);
  } finally {
    await f.cleanup();
  }
});

test("规划允许少于20条，拒绝无效分组；生成中断保留规划和批次，读取不自动调用AI", async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      keywords: Array.from({ length: 12 }, (_, i) => `办公练习${i + 1}`),
    };
    f.flow.planMany([resource]);
    f.setPlanOutput({
      groups: resource.keywords.slice(0, 9).map((_, index) => ({
        index,
        intent: `办公练习主题${index + 1}获取`,
        related: index === 0 ? [9, 10, 11] : [],
      })),
      excluded: [],
    });
    f.setBeforeAi(() => {
      if (f.aiCalls.length === 2) throw new Error("测试中断");
    });
    await assert.rejects(() => f.flow.generate(resource.key), /测试中断/);
    assert.equal(f.flow.get(resource.key).generation?.drafts.length, 8);
    const count = f.planCalls.length;
    f.flow.get(resource.key);
    f.setBeforeAi(undefined);
    const result = await f.flow.generate(resource.key);
    assert.equal(result.rows.length, 9);
    assert.equal(f.planCalls.length, count);
    assert.deepEqual(
      f.aiCalls.map((call) => call.rows.length),
      [8, 1, 1],
    );
    assert.equal(f.counts().creates, 0);
  } finally {
    await f.cleanup();
  }
});

test("新问答拒绝正文链接、伪造标识、重复标题和空集合；确认版本不能绕过", async () => {
  const f = await setup();
  try {
    f.flow.planMany([f.resource]);
    const result = await f.flow.generate(f.resource.key);
    const confirmed = result.rows.map((row) => ({ ...row, reviewed: true }));
    assert.throws(() => f.flow.saveRows(result.id, []), /1–20/);
    assert.throws(
      () => f.flow.saveRows(result.id, [{ ...confirmed[0], id: randomUUID() }]),
      /标识/,
    );
    assert.throws(
      () =>
        f.flow.saveRows(
          result.id,
          confirmed.map((row) => ({ ...row, question: confirmed[0].question })),
        ),
      /重复/,
    );
    assert.throws(
      () =>
        f.flow.saveRows(result.id, [
          {
            ...confirmed[0],
            answer:
              confirmed[0].answer + "<p>https://pan.baidu.com/s/extra</p>",
          },
        ]),
      /移除正文中的链接/,
    );
    const stored = f.flow.get(result.id);
    stored.generation!.status = "failed";
    f.app.db.setSetting(`zhidao-publishing-resource:${result.id}`, stored);
    assert.throws(() => f.flow.saveRows(result.id, confirmed), /完成剩余/);
  } finally {
    await f.cleanup();
  }
});

test("新流程停止建链后恢复剩余，未知回执不重发，重复URL不能分配或导出", async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      keywords: ["办公月报", "办公数据", "办公公式", "办公计划"],
    };
    f.flow.planMany([resource]);
    const generated = await f.flow.generate(resource.key);
    f.flow.saveRows(
      resource.key,
      generated.rows.map((row) => ({ ...row, reviewed: true })),
    );
    await f.flow.prepare(resource, "");
    f.setAfterCreate(() => f.flow.pause(resource.key));
    const paused = await f.flow.shares(resource.key);
    assert.equal(paused.stage, "paused");
    assert.equal(paused.links.length, 2);
    f.setAfterCreate(() => {});
    const ready = await f.flow.shares(resource.key);
    assert.equal(ready.links.length, 4);
    assert.equal(f.counts().creates, 3);
    const bad = structuredClone(ready);
    bad.rowShares![bad.rows[1].id!] = bad.rowShares![bad.rows[0].id!];
    f.app.db.setSetting(`zhidao-publishing-resource:${ready.id}`, bad);
    await assert.rejects(() => f.flow.export([ready.id]), /重复分享URL/);
  } finally {
    await f.cleanup();
  }
});

test("旧25条问答保留，新规划另存且幂等，不把旧链接循环分配给新问答", async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      keywords: Array.from({ length: 25 }, (_, i) => `办公旧专题${i + 1}`),
    };
    const legacy = await f.flow.prepare(resource, "");
    const original = {
      ...legacy,
      stage: "ready" as const,
      rows: Array.from({ length: 25 }, (_, i) => ({
        keyword: resource.keywords[i],
        question: `办公资料第${i + 1}份的百度网盘在哪？`,
        answer: "<p>保留原本的问答内容。</p>",
        reviewed: false,
      })),
    };
    f.app.db.setSetting(`zhidao-publishing-resource:${legacy.id}`, original);
    const [planned] = f.flow.planMany([resource]);
    assert.notEqual(planned.id, legacy.id);
    assert.equal(planned.rows.length, 0);
    assert.equal(f.flow.planMany([resource])[0].id, planned.id);
    assert.deepEqual(f.flow.get(legacy.id).rows, original.rows);
    await assert.rejects(() => f.flow.export([legacy.id]), /先保存并审核/);
  } finally {
    await f.cleanup();
  }
});

test("本地已提交URL不再次分配，导出前新增提交记录也会阻断重复提交", async () => {
  const f = await setup();
  const submitted = (url: string) => {
    const runId = randomUUID();
    f.app.db.run(
      "INSERT INTO operation_runs(id,kind,title,status,config,total,created_at,updated_at) VALUES(?,'publish','历史发布','completed','{}',1,?,?)",
      runId,
      new Date().toISOString(),
      new Date().toISOString(),
    );
    f.app.db.run(
      "INSERT INTO operation_items(id,run_id,item_key,status,data) VALUES(?,?,?,'submitted',?)",
      randomUUID(),
      runId,
      url,
      JSON.stringify({ link: url, answer: "" }),
    );
  };
  try {
    submitted("https://pan.baidu.com/s/canonical?pwd=abcd");
    f.flow.planMany([f.resource]);
    const generated = await f.flow.generate(f.resource.key);
    f.flow.saveRows(
      generated.id,
      generated.rows.map((row) => ({ ...row, reviewed: true })),
    );
    await f.flow.prepare(f.resource, "");
    const ready = await f.flow.shares(generated.id);
    assert.equal(ready.links.length, 2);
    assert.equal(f.counts().creates, 2);
    assert.ok(ready.links.every((link) => !link.url.endsWith("/canonical")));
    submitted(ready.links[0].url);
    await assert.rejects(() => f.flow.export([ready.id]), /有分享URL已提交/);
  } finally {
    await f.cleanup();
  }
});

test("问答搜索仅匹配移动云盘和百度网盘资源，其他网盘的同名资源与链接均排除", async () => {
  const f = await setup();
  try {
    await f.add(false, {
      title: "阳光照耀青春里",
      sourceText: "https://pan.quark.cn/s/sunshine",
      summary: "电影资料",
      tags: ["青春电影"],
    });
    const mobileAccount = (await f.app.invoke("account.add", {
      provider: "cmcc",
      alias: "移动云盘测试账号",
    })) as Account;
    await f.app.invoke("account.check", { id: mobileAccount.id });
    const mobileUrl = "https://yun.139.com/shareweb/#/w/i/sunshine-mobile";
    const mobile = await f.add(false, {
      accountId: mobileAccount.id,
      title: "阳光照耀青春里",
      sourceText: mobileUrl,
      tags: ["青春电影"],
    });
    const baidu = await f.add(false, {
      accountId: f.account.id,
      title: "阳光摄影练习",
      sourceText: "https://pan.baidu.com/s/sunlight",
    });
    const search = (query: string) =>
      f.app.invoke("zhidao.workflow.resources", { query }) as Promise<
        ReturnType<typeof f.flow.resources>
      >;
    assert.deepEqual(
      new Set((await search("阳光")).map(({ id }) => id)),
      new Set([mobile.resourceId, baidu.resourceId]),
    );
    assert.deepEqual(
      (await search("青春电影")).map(({ id }) => id),
      [mobile.resourceId],
    );
    assert.deepEqual(
      (await search(`分享链接 ${mobileUrl}&pwd=abcd`)).map(({ id }) => id),
      [mobile.resourceId],
    );
    assert.deepEqual(
      (await search("https://pan.baidu.com/s/sunlight?pwd=abcd")).map(
        ({ id }) => id,
      ),
      [baidu.resourceId],
    );
    assert.deepEqual(
      await search("https://pan.quark.cn/s/sunshine?pwd=abcd"),
      [],
    );
    assert.deepEqual(await search("无匹配的案例"), []);
    assert.deepEqual(
      new Set((await search("")).map(({ provider }) => provider)),
      new Set(["baidu", "cmcc"]),
    );
  } finally {
    await f.cleanup();
  }
});

test("问答资源搜索按本地回执标记，混合批次只标记可确认发布的资源，不写资源库", async () => {
  const f = await setup();
  try {
    const a = f.resource;
    const b = await f.add(false, {
      title: "预算整理练习",
      accountId: f.account.id,
      sourceText: "https://pan.baidu.com/s/publishing-status-b",
    });
    const c = await f.add(false, {
      title: "公文归档说明",
      accountId: f.account.id,
      sourceText: "https://pan.baidu.com/s/publishing-status-c",
    });
    const store = f.app.zhidao.store;
    const run = store.create("publish", "历史问答", {}, 3);
    store.put(run.id, "a-first", {
      copyId: a.copyId,
      taskId: "receipt-1",
      status: "submitted",
    });
    store.put(run.id, "a-second", {
      copyId: a.copyId,
      taskId: "receipt-1",
      status: "submitted",
    });
    store.put(run.id, "b", {
      copyId: b.copyId,
      taskId: "receipt-1",
      status: "submitted",
    });
    for (const [key, status, taskId] of [
      ["failed", "failed", ""],
      ["unknown", "uncertain", ""],
      ["no-receipt", "submitted", ""],
    ] as const)
      store.put(run.id, key, { copyId: c.copyId, taskId, status });
    const ids = [a.resourceId, b.resourceId, c.resourceId];
    const library = ids.map((id) => f.app.repo.getResource(id));
    const candidates = async (query = "") => {
      const resources = (await f.app.invoke("zhidao.workflow.resources", {
        query,
      })) as ReturnType<typeof f.flow.resources>;
      return new Map(
        resources.map((resource) => [
          resource.id,
          resource.questionPublicationStatus,
        ]),
      );
    };
    const receipt = {
      id: "receipt-1",
      status: "pending",
      successCount: 0,
      failCount: 0,
    };
    store.config(run.id, { platformTasks: [receipt] });
    let statuses = await candidates();
    assert.deepEqual(
      ids.map((id) => statuses.get(id)),
      ["submitted", "submitted", undefined],
    );

    // Two of three rows passed. At least one belongs to A, but B's outcome is unknown.
    store.config(run.id, {
      platformTasks: [
        { ...receipt, status: "finished", successCount: 2, failCount: 1 },
      ],
    });
    statuses = await candidates();
    assert.deepEqual(
      ids.map((id) => statuses.get(id)),
      ["published", "submitted", undefined],
    );
    assert.equal(
      (await candidates(library[0].title)).get(a.resourceId),
      "published",
    );

    store.config(run.id, {
      platformTasks: [{ ...receipt, status: "finished", successCount: 3 }],
    });
    assert.equal((await candidates()).get(b.resourceId), "published");
    assert.deepEqual(
      ids.map((id) => f.app.repo.getResource(id)),
      library,
    );
  } finally {
    await f.cleanup();
  }
});

test("切到硅基流动后可从未完成的关键词分组继续生成，使用已有资源资料", async () => {
  const f = await setup();
  try {
    const resource = { ...f.resource, keywords: ["办公练习清单怎么获取"] };
    const [planned] = f.flow.planMany([resource]);
    const resourceExport = f.app.ai.resourceExport;
    f.app.ai.resourceExport = (async (...args) => {
      if (args[5]?.webSearch) throw new Error("模拟旧渠道检索失败");
      return resourceExport(...args);
    }) as typeof f.app.ai.resourceExport;
    await assert.rejects(() => f.flow.generate(planned.id), /模拟旧渠道检索失败/);
    const failed = f.flow.get(planned.id);
    assert.equal(failed.generation?.status, "failed");
    assert.equal(failed.generation?.topics, undefined);
    const model = "siliconflow:deepseek-ai/DeepSeek-V4.1-Flash";
    await f.app.secrets.set("siliconflow", "fixture-siliconflow-key");
    f.app.db.setSetting("aiModels", { copy: model });
    f.app.db.setSetting("modelCatalog", [
      { id: model, structured: true, responseFormat: "prompt_json" },
    ]);
    const result = await f.flow.generate(planned.id);
    assert.equal(result.generation?.id, failed.generation?.id);
    assert.equal(result.generation?.status, "completed");
    assert.equal(result.generation?.research, undefined);
    assert.equal(result.rows.length, 1);
    assert.equal(result.generation?.validation?.status, "passed");
    assert.equal(f.aiCalls[0].resource.summary, resource.summary);
    assert.equal(f.counts().creates, 0);
  } finally {
    await f.cleanup();
  }
});

for (const { label, mode, plan, rows, draftBatches } of [
  { label: "重复关键词归并", mode: "new", plan: clockReplay.plan, rows: 13, draftBatches: [2, 6, 5] },
  { label: "缺少关联词字段，复用已计费回执", mode: "cached", plan: clockReplay.planWithOmittedRelated, rows: 18, draftBatches: [2, 6, 6, 4] },
  { label: "方法题行内步骤，保留已完成的两条问答", mode: "resume", plan: clockReplay.planWithOmittedRelated, rows: 18, draftBatches: [6, 6, 4] },
  { label: "知识题部分缺正文，仅补写缺失的问答", mode: "partial", plan: clockReplay.planWithOmittedRelated, rows: 18, draftBatches: [6, 6, 4, 5] },
  { label: "知识题超时后保留进度，明确继续才发送剩余批次", mode: "timeout", plan: clockReplay.planWithOmittedRelated, rows: 18, draftBatches: [6, 6, 6, 4] },
]) test(`真实硅基流动回执回放：${label}、分批撰写、检查与保存`, async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      ...clockReplay.resource,
      resourceId: "",
      copyId: "",
    };
    const [planned] = f.flow.planMany([resource]);
    const url = "https://example.com/practice";
    const research = {
      checkedAt: new Date().toISOString(),
      sources: [{ url, title: "桌面小工具", content: "包含时钟和日历。".repeat(700) }],
      facts: [{ sourceUrls: [url], statement: "包含时钟和日历。" }],
      gaps: [],
    };
    const failure = "模拟关键词归并字段校验失败";
    const failedRecord: PublishingRecord = {
      ...planned,
      generation: {
        id: "saved-timeout",
        status: "failed",
        message: failure,
        targets: [],
        drafts: [],
        research,
      },
    };
    const resumingWriting = mode === "resume" || mode === "partial" || mode === "timeout";
    if (resumingWriting) {
      const { topics, excludedKeywords } = await planPublishingTopics(
        { resourceExport: async (_name, schema) => schema.parse(plan) },
        failedRecord,
        () => {},
      );
      const identified = topics.map((topic) => ({ ...topic, id: randomUUID() }));
      failedRecord.keywordPlan = { topics: identified, excludedKeywords };
      failedRecord.generation = {
        ...failedRecord.generation!,
        topics: identified,
        planVersion: 3,
        targets: identified.map((_, index) => index),
        excludedKeywords,
        drafts: clockReplay.completedDrafts,
      };
    }
    f.app.db.setSetting(`zhidao-publishing-resource:${planned.id}`, failedRecord);
    const model = "siliconflow:deepseek-ai/DeepSeek-V4.1-Flash";
    await f.app.secrets.set("siliconflow", "fixture-key");
    f.app.db.setSetting("aiModels", { copy: model });
    f.app.db.setSetting("modelCatalog", [
      { id: model, structured: true, responseFormat: "prompt_json" },
    ]);
    f.app.db.setSetting("dailySiliconflowBudgetMicros", 10_000_000);
    if (mode === "cached") {
      const callId = randomUUID();
      f.app.db.run(
        "INSERT INTO api_calls (id, endpoint, phase, units, status, estimated_micros, created_at) VALUES (?, 'siliconflow', 'zhidao_publishing_plan', 1, 'success', 100, ?)",
        callId,
        planned.updatedAt,
      );
      f.app.db.run(
        "INSERT INTO api_cache (key, value, expires_at) VALUES (?, ?, ?)",
        `ai-response:${callId}`,
        JSON.stringify({ raw: JSON.stringify(plan), finishReason: "stop" }),
        new Date(Date.now() + 60_000).toISOString(),
      );
      f.app.db.run(
        "INSERT INTO runtime_logs (domain, level, event, message, task_id, details, created_at) VALUES ('zhidao', 'error', 'operation.failed', ?, ?, ?, ?)",
        failure,
        planned.id,
        JSON.stringify({ apiCallId: callId, failureKind: "schema", code: "INVALID_AI_RESPONSE" }),
        planned.updatedAt,
      );
    }
    const phases: string[] = [];
    const ai = new AiService(
      f.app.repo,
      f.app.secrets,
      () => {},
      async (url, init, timeout) => {
        assert.equal(url, "https://api.siliconflow.cn/v1/chat/completions");
        assert.equal(timeout, 180_000);
        const payload = JSON.parse(String(init?.body));
        assert.equal(payload.enable_thinking, false);
        assert.deepEqual(payload.response_format, { type: "json_object" });
        const instruction = payload.messages[0].content as string;
        assert.ok(!instruction.includes('"$schema"'));
        const hintAt = instruction.lastIndexOf("）：");
        assert.ok(hintAt >= 0);
        const example = JSON.parse(instruction.slice(hintAt + 2));
        const input = JSON.parse(payload.messages[1].content);
        let output;
        if (Array.isArray(example.groups)) {
          phases.push("plan");
          assert.equal(payload.stream, true);
          assert.equal(input.keywords.length, 54);
          assert.deepEqual(input.resource.research, {
            facts: [{ ...research.facts[0], sourceUrls: ["[链接已省略]"] }],
          });
          output = plan;
        } else if (Array.isArray(example.rows)) {
          phases.push(`draft-${input.rows.length}`);
          const knowledge = input.rows[0].kind === "knowledge";
          if (knowledge) {
            assert.equal(payload.stream, true);
            assert.ok(input.rows.length <= 6);
          }
          if (mode === "timeout" && phases.length === 2)
            throw new AppError("AI_REQUEST_TIMEOUT", "模拟模型响应超时", true);
          output = {
            rows: input.rows.map(({ index, keyword }: { index: number; keyword: string }) =>
              (resumingWriting && clockReplay.troubleshootingBatch.find((row) => row.index === index)) ||
              {
                index,
                question: `Win11桌面时钟的${keyword}能在哪看？`,
                introduction: `这份 Win11 桌面小工具包括时钟和日历。第${index + 1}条说明用于验证问答批次是否完整。`,
              },
            ),
          };
          if (mode === "partial" && phases.length === 1) {
            assert.deepEqual(
              input.rows.map((row: { index: number }) => row.index),
              clockReplay.incompleteWritingBatch.map((row) => row.index),
            );
            output = { rows: clockReplay.incompleteWritingBatch };
          } else if (mode === "partial" && phases.length === 4) {
            assert.deepEqual(
              input.rows.map((row: { index: number }) => row.index),
              clockReplay.incompleteWritingBatch.slice(1).map((row) => row.index),
            );
          }
        } else {
          phases.push("review");
          assert.ok(Array.isArray(example.issues));
          assert.equal(payload.stream, true);
          assert.equal(input.rows.length, rows);
          assert.equal(input.resource.research.sources[0].content, research.sources[0].content);
          output = { issues: [] };
        }
        return {
          usage: { prompt_tokens: 100, completion_tokens: 50 },
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify(output) } }],
        };
      },
    );
    f.app.ai.resourceExport = ai.resourceExport.bind(ai);
    if (mode === "partial") {
      await assert.rejects(() => f.flow.generate(planned.id), /还有 5 条问答需要补写/);
      const partial = f.flow.get(planned.id);
      assert.equal(partial.generation?.drafts.length, 13);
      assert.equal(partial.generation?.drafts[2]?.index, 1);
      assert.deepEqual(phases, ["draft-6", "draft-6", "draft-4"]);
    }
    if (mode === "timeout") {
      await assert.rejects(() => f.flow.generate(planned.id), { code: "AI_REQUEST_TIMEOUT" });
      assert.deepEqual(phases, ["draft-6", "draft-6"]);
      assert.equal(f.flow.get(planned.id).generation?.drafts.length, 8);
      assert.equal(
        f.app.db.get<{ count: number }>(
          "SELECT COUNT(*) AS count FROM api_calls WHERE status='uncertain'",
        )?.count,
        1,
      );
    }
    const result = await f.flow.generate(planned.id);
    assert.equal(result.generation?.id, "saved-timeout");
    assert.equal(result.generation?.status, "completed");
    assert.deepEqual(result.generation.research, research);
    assert.equal(f.researchCalls.length, 0);
    assert.deepEqual(phases, [
      ...(mode === "new" ? ["plan"] : []),
      ...draftBatches.map((size) => `draft-${size}`),
      "review",
    ]);
    assert.equal(result.generation.validation?.status, "passed");
    assert.equal(result.rows.length, rows);
    if (mode === "resume") {
      assert.deepEqual(
        result.generation.drafts.slice(0, 2),
        clockReplay.completedDrafts,
      );
      assert.deepEqual(
        result.generation.drafts.slice(2, 10),
        clockReplay.troubleshootingBatch,
      );
    }
    const covered = result.rows
      .flatMap((row) => [row.keyword, ...(row.relatedKeywords ?? [])])
      .filter((keyword) => resource.keywords.includes(keyword));
    assert.equal(covered.length, 54);
    assert.deepEqual(new Set(covered), new Set(resource.keywords));
    for (const group of plan.groups)
      assert.ok(result.rows.some((row) => row.keyword === resource.keywords[group.index]));
    const saved = f.flow.saveRows(
      result.id,
      result.rows.map((row) => ({ ...row, reviewed: true })),
      result.generation.id,
    );
    assert.equal(saved.rows.filter((row) => row.reviewed).length, rows);
    assert.equal(f.counts().creates, 0);
  } finally {
    await f.cleanup();
  }
});

test("1至11季真实回执：保留首批八条并修正单集问法，完成二十条", async () => {
  const f = await setup();
  try {
    const [file] = seasonReplay.files;
    f.app.db.run(
      "UPDATE copies SET files=? WHERE id=?",
      JSON.stringify([{ ...file, id: "series-folder", size: null, parentId: "" }]),
      f.resource.copyId,
    );
    const resource = { ...f.resource, ...seasonReplay.resource };
    const [record] = f.flow.planMany([resource]);
    const topics = seasonReplay.topics.map((topic) => ({
      ...topic,
      kind: "resource" as const,
      id: randomUUID(),
    }));
    f.app.db.setSetting(`zhidao-publishing-resource:${record.id}`, {
      ...record,
      generation: {
        id: "resume-series",
        status: "failed",
        targets: topics.map((_, index) => index),
        topics,
        drafts: seasonReplay.drafts,
        planVersion: 3,
        excludedKeywords: seasonReplay.excluded,
      },
    });
    const simulatedRemaining = [
      ["《无耻之徒》的百度网盘分享从哪进？", "打开百度网盘分享页可查看这份美版整理资料。目录标的是 S01 到 S11，按季选择就行。"],
      ["《无耻之徒》的网盘分享能免费查看吗？", "这份资料说明只写了百度网盘分享，没有标注免费或付费。打开后先看分享页的访问提示。"],
      ["拿到《无耻之徒》的网盘分享后怎么选一季看？", "先按想看的季数找对应文件，打开文件后看网盘是否提供预览。如果无法预览，可先保存到自己的网盘再查看。"],
      ["《无耻之徒》美版全十一季合集包含哪些季？", "目录标注 S01–S11（美版），对应从第一季到第十一季。需要核对某一集时，可以按实际文件名查找。"],
    ];
    const writeBatch = ({ rows, resource: evidence }: GenerationInput) => {
      assert.deepEqual(evidence.files, seasonReplay.files);
      if (rows[0].index === 8) return seasonReplay.batch;
      if (rows[0].index === 16)
        return {
          rows: simulatedRemaining.map(([question, introduction], index) => ({
            index: index + 16,
            question,
            introduction,
          })),
        };
      assert.deepEqual(rows.map(({ index }) => index), [15]);
      assert.match(rows[0].corrections?.[0] ?? "", /8集.*缺少资源依据/);
      return {
        rows: [{
          index: 15,
          question: "《无耻之徒》第二季第8集能在网盘里找到吗？",
          introduction:
            "这份美版目录标的是第1至11季，找第二季时可以按季数查看。目录未说明是否包含第8集，打开分享后可按文件名确认。",
        }],
      };
    };
    const model = "siliconflow:deepseek-ai/DeepSeek-V4.1-Flash";
    await f.app.secrets.set("siliconflow", "fixture-key");
    f.app.db.setSetting("aiModels", { copy: model });
    f.app.db.setSetting("modelCatalog", [
      { id: model, structured: true, responseFormat: "prompt_json" },
    ]);
    f.app.db.setSetting("dailySiliconflowBudgetMicros", 10_000_000);
    const phases: string[] = [];
    const ai = new AiService(f.app.repo, f.app.secrets, () => {}, async (url, init) => {
      assert.equal(url, "https://api.siliconflow.cn/v1/chat/completions");
      const payload = JSON.parse(String(init?.body));
      const input = JSON.parse(payload.messages[1].content);
      assert.deepEqual(input.resource.files, seasonReplay.files);
      const review = payload.stream === true;
      phases.push(review ? "review" : `write-${input.rows.length}`);
      if (review) assert.equal(input.rows.length, 20);
      const output = review ? { issues: [] } : writeBatch(input);
      return {
        usage: { prompt_tokens: 100, completion_tokens: 50 },
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(output) } }],
      };
    });
    f.app.ai.resourceExport = ai.resourceExport.bind(ai);
    await assert.rejects(
      () => f.flow.generate(record.id),
      /还有 1 条问答需要补写.*8集/,
    );
    const partial = f.flow.get(record.id);
    assert.equal(partial.generation?.drafts.length, 19);
    assert.equal(partial.generation?.writingIssues?.[0].index, 15);
    assert.deepEqual(partial.generation?.drafts.slice(0, 8), seasonReplay.drafts);
    const result = await f.flow.generate(record.id);
    assert.deepEqual(phases, ["write-8", "write-4", "write-1", "review"]);
    assert.equal(result.generation?.writingIssues, undefined);
    assert.equal(result.generation?.validation?.status, "passed");
    assert.equal(result.rows.length, 20);
    assert.equal(f.counts().creates, 0);
  } finally {
    await f.cleanup();
  }
});

test("第三步逐词记录去向：有效分组可以继续，未归入的词保留原因", async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      keywords: ["办公工具下载", "办公工具软件", "共享打印机主机ip地址怎么看"],
    };
    f.flow.planMany([resource]);
    f.setPlanOutput({
      groups: [{ index: 0, related: [0, 1, 1, -1, 100], intent: "办公工具安装包获取" }],
      excluded: [
        { index: 1, reason: "重复排除一个已存在的关联词" },
        { index: 100, reason: "超出本次关键词序号范围" },
      ],
    });
    const result = await f.flow.generate(resource.key);
    assert.equal(result.rows.length, 1);
    assert.equal(result.generation?.excludedKeywords?.length, 1);
    assert.equal(result.generation?.excludedKeywords?.[0].keyword, resource.keywords[2]);
    assert.match(result.generation?.excludedKeywords?.[0].reason ?? "", /保留供核对/);
    assert.equal(result.generation?.planVersion, 3);
    assert.equal(result.generation?.validation?.status, "passed");
    assert.equal(f.reviewCalls.length, 1);
    const plan = result.keywordPlan;
    const optimized = await f.flow.generate(resource.key, false, true);
    assert.deepEqual(optimized.keywordPlan, plan);
    assert.equal(optimized.generation?.validation?.status, "passed");
    assert.equal(f.reviewCalls.length, 2);
    assert.equal(f.counts().creates, 0);
    const empty = {
      ...f.resource,
      key: randomUUID(),
      keywords: ["共享打印机主机ip地址怎么看"],
    };
    f.flow.planMany([empty]);
    f.setPlanOutput({
      groups: [],
      excluded: [{ index: 0, reason: "属于查看IP教程，不能生成资源获取题" }],
    });
    await assert.rejects(() => f.flow.generate(empty.key), {
      code: "NO_PUBLISHING_TOPICS",
    });
    assert.equal(f.flow.get(empty.key).generation?.excludedKeywords?.length, 1);
    assert.equal(f.flow.get(empty.key).rows.length, 0);
    assert.equal(f.aiCalls.length, 2);
  } finally {
    await f.cleanup();
  }
});

test("第三步检查拒绝无效序号，近似题保留成可编辑草稿并提示", async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      keywords: ["办公工具下载", "办公工具Win10"],
    };
    f.flow.planMany([resource]);
    f.setReviewOutput({
      issues: [
        {
          index: 99,
          kind: "intent",
          duplicateOf: null,
          reason: "不存在的问答序号不能通过检查",
        },
      ],
    });
    await assert.rejects(() => f.flow.generate(resource.key), /无效结果/);
    const failed = f.flow.get(resource.key);
    assert.equal(failed.generation?.status, "failed");
    assert.equal(failed.generation?.drafts.length, 2);
    assert.equal(failed.rows.length, 0);
    assert.equal(f.counts().creates, 0);
    const calls = f.reviewCalls.length;
    f.flow.get(resource.key);
    assert.equal(f.reviewCalls.length, calls);
    f.setReviewOutput({
      issues: [
        {
          index: 1,
          kind: "duplicate",
          duplicateOf: 0,
          reason: "与第1条相似，可补上Win10的适用条件。",
        },
      ],
    });
    const generated = await f.flow.generate(resource.key);
    assert.equal(generated.rows.length, 2);
    assert.ok(generated.rows.every((row) => !row.reviewed));
    assert.equal(generated.generation?.validation?.status, "passed");
    assert.deepEqual(generated.generation?.validation?.suggestions, [
      {
        rowId: generated.rows[1].id,
        reason: "与第1条相似，可补上Win10的适用条件。",
      },
    ]);
  } finally {
    await f.cleanup();
  }
});

test("空介绍的本地资源在分组、生成、检查中使用相同文件依据，检查不因缺少summary误判真实目录", async () => {
  const f = await setup();
  try {
    const files = [{ ...file, name: "来自远方", isDirectory: true }];
    f.app.db.run(
      "UPDATE copies SET files=? WHERE id=?",
      JSON.stringify(files),
      f.saved.copyId,
    );
    const resource = {
      ...f.resource,
      title: "电影《我的姐妹》Sister My Sister 1",
      category: "影视资源",
      summary: "",
      keywords: [
        "《我的姐妹》完整版",
        "我的姐妹全集免费版观看高清版",
        "我的姐妹完整版观看",
        "我的姐妹全集免费版观看",
      ],
    };
    f.flow.planMany([resource]);
    f.setPlanOutput({
      groups: [{ index: 0, related: [1, 2, 3], intent: "获取同名电影资源" }],
      excluded: [],
    });
    f.setAiOutput(() => ({
      rows: [
        {
          index: 0,
          question: "电影《我的姐妹》的百度网盘分享地址在哪？",
          introduction:
            "《我的姐妹》（Sister My Sister）是本次收录的影视资源，可按中文名称或英文名称查找对应条目。",
        },
      ],
    }));
    f.setReviewOutput((input: GenerationInput) => ({
      issues: input.resource.files.some((entry) => entry.name === "来自远方")
        ? []
        : [
            {
              index: 0,
              kind: "unsupported",
              duplicateOf: null,
              reason: "检查阶段缺少写作时已提供的目录依据",
            },
          ],
    }));
    const generated = await f.flow.generate(resource.key);
    const expected = {
      title: resource.title,
      category: resource.category,
      summary: "",
      files: [{ name: "来自远方", isDirectory: true }],
    };
    for (const input of [f.planCalls[0], f.aiCalls[0], f.reviewCalls[0]])
      assert.deepEqual((input as GenerationInput).resource, expected);
    assert.equal(generated.rows.length, 1);
    assert.doesNotMatch(
      generated.rows[0].question + generated.rows[0].answer,
      /完整版|免费版|高清版|来自远方/,
    );
    assert.equal(generated.generation?.validation?.status, "passed");
    assert.equal(f.counts().creates, 0);
  } finally {
    await f.cleanup();
  }
});

test("打印机功能与兼容性问答强调资源用处和链接内容，提示词不照搬原帖署名或核验过程", async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      title: "一键共享打印机",
      summary:
        "论坛原帖作者提到，工具用于设置 Windows 局域网打印机共享，并附有针对部分连接错误的修复工具。",
      keywords: ["一键共享打印机功能", "一键共享打印机能在 Win10 上使用吗"],
    };
    f.flow.planMany([resource]);
    f.setPlanOutput({
      groups: [
        {
          index: 0,
          related: [],
          kind: "knowledge",
          intent: "了解工具能做什么",
          answerPoints: ["设置局域网共享并提供部分连接修复"],
        },
        {
          index: 1,
          related: [],
          kind: "knowledge",
          intent: "了解 Win10 连接共享打印机的适用条件",
          answerPoints: ["核对局域网及主机共享设置，工具兼容性取决于具体版本"],
        },
      ],
      excluded: [],
    });
    f.setAiOutput(() => ({
      rows: [
        {
          index: 0,
          question: "一键共享打印机工具有哪些功能？",
          introduction:
            "这款工具用来简化 Windows 局域网里的打印机共享设置。其他电脑连接共享打印机时如果报错，可以点开链接查看附带的修复工具，按遇到的问题选择对应项目。",
        },
        {
          index: 1,
          question: "一键共享打印机工具能在 Win10 上使用吗？",
          introduction:
            "在 Win10 电脑上连接共享打印机时，先确认它和主机处于同一局域网，并检查主机是否开启共享。链接里的工具提供共享设置和连接修复项，能否使用要看具体工具版本。",
        },
      ],
    }));

    const generated = await f.flow.generate(resource.key);
    assert.equal(generated.rows.length, 2);
    assert.equal(generated.generation?.validation?.status, "passed");
    assert.match(
      f.instructions.get("zhidao_publishing_plan")!,
      /原帖作者、论坛昵称、发帖日期和核验经过仅供溯源/,
    );
    const writing = f.instructions.get("zhidao_publishing_questions")!;
    assert.match(writing, /打开链接可以查看什么/);
    assert.match(writing, /不复述原帖作者、昵称、论坛、发帖日期/);
    assert.match(writing, /影响读者使用的限制用一句交代/);
    assert.match(
      f.instructions.get("zhidao_publishing_review")!,
      /按intent给出编辑建议/,
    );
    for (const row of generated.rows) {
      assert.match(row.answer, /链接.*(?:工具|修复)/);
      assert.doesNotMatch(row.answer, /原帖|作者自称|第三方下载页|Win10专用版/);
    }
    assert.equal(f.counts().creates, 0);
  } finally {
    await f.cleanup();
  }
});

test("桌面时钟实录的价格、表盘和兼容性问题可定向修正文案", async () => {
  const f = await setup();
  try {
    const resource = { ...f.resource, ...clockReplay.resource, copyId: "", resourceId: "" };
    const [planned] = f.flow.planMany([resource]);
    f.setPlanOutput(clockReplay.planWithOmittedRelated);
    const corrections = clockReplay.wordingReview;
    const rejected = new Map(corrections.map(({ draft }) => [draft.index, draft]));
    f.setAiOutput(({ rows }) => ({
      rows: rows.map(
        ({ index, keyword }) =>
          rejected.get(index) ?? {
            index,
            question: `Win11桌面时钟的${keyword}在哪里查看？`,
            introduction: `桌面小工具可以添加时钟和日历。想找第${index + 1}项说明，可以回到桌面打开右键菜单查看。`,
          },
      ),
    }));
    f.setReviewOutput({ issues: corrections.map(({ issue }) => issue) });
    await assert.rejects(() => f.flow.generate(planned.id), {
      code: "QUESTION_INTENT_REVIEW",
    });
    const before = f.flow.get(planned.id);
    assert.equal(before.generation?.drafts.length, 18);
    const calls = f.aiCalls.length;
    const revised = [
      "只想在桌面上看时间和日期，可以试这款 Win11 小工具。装好后在桌面点右键，打开「小工具」，选上想显示的部件。想自己挑时钟样式，也可以看看 Rainmeter 的时钟皮肤。",
      "喜欢一排数字的样式，可以选 fGadget Digital Clock。它可以切换 12 小时或 24 小时制，也能显示秒数。",
      "用 Win10 的话，可以看看 fGadget Calendar 和 Vealo。前者支持 Win10 17763.0 及以上版本，后者可以按日、周或月看日程。这里分享的小工具目前只标注了 Win11。",
    ];
    const replacements = new Map(corrections.map(({ draft }, index) => [
      draft.index,
      { ...draft, introduction: revised[index] },
    ]));
    f.setAiOutput(({ rows }) => ({
      rows: rows.map(({ index }) => {
        const replacement = replacements.get(index);
        assert.ok(replacement);
        return replacement;
      }),
    }));
    f.setReviewOutput((input: unknown) => {
      assert.deepEqual(
        (input as { recheckIndexes: number[] }).recheckIndexes,
        [2, 5, 13],
      );
      return {
        issues: [{
          index: 14,
          kind: "unsupported",
          duplicateOf: null,
          reason: "测试复查忽略超出本次修正范围的行",
        }],
      };
    });
    const after = await f.flow.generate(planned.id, false, true);
    assert.equal(after.generation?.validation?.status, "passed");
    assert.equal(after.rows.length, 18);
    assert.equal(f.planCalls.length, 1);
    assert.equal(f.aiCalls.length, calls + 1);
    const repair = f.aiCalls[calls].rows;
    assert.deepEqual(repair.map(({ index }) => index), [2, 5, 13]);
    for (const [i, { draft, issue }] of corrections.entries()) {
      assert.deepEqual(repair[i].previousDraft, {
        question: draft.question,
        introduction: draft.introduction,
      });
      assert.deepEqual(repair[i].corrections, [issue.reason]);
      assert.ok(after.rows[draft.index].answer.includes(revised[i]));
    }
    assert.deepEqual(
      after.generation?.drafts.filter(({ index }) => !rejected.has(index)),
      before.generation?.drafts.filter(({ index }) => !rejected.has(index)),
    );
    const writing = f.instructions.get("zhidao_publishing_questions")!;
    assert.match(writing, /第一句说结论或第一步/);
    assert.match(writing, /比较和推荐通常选二到三个有依据的选项/);
    assert.match(writing, /显示秒数’不能推断为‘带动画秒针/);
    const review = f.instructions.get("zhidao_publishing_review")!;
    assert.match(review, /确认主张说的是哪个对象/);
    assert.match(review, /风格问题只作intent编辑建议/);
    assert.match(review, /本流程会在确认后附上百度网盘链接/);
    assert.equal(f.counts().creates, 0);
  } finally {
    await f.cleanup();
  }
});

test("显式修正只重写问题行并传入检查意见，失败后能续跑，保留有效草稿及分组且不自动建链", async () => {
  const f = await setup();
  try {
    f.flow.planMany([f.resource]);
    const reason = "标题中的完整版没有资料依据，请保留名称与获取需求";
    f.setReviewOutput({
      issues: [{ index: 1, kind: "unsupported", duplicateOf: null, reason }],
    });
    await assert.rejects(() => f.flow.generate(f.resource.key), {
      code: "QUESTION_INTENT_REVIEW",
    });
    const before = f.flow.get(f.resource.key);
    const goodDraft = before.generation!.drafts.find(
      (draft) => draft.index === 0,
    );
    const plans = f.planCalls.length;
    const calls = f.aiCalls.length;
    f.flow.get(f.resource.key);
    assert.equal(f.aiCalls.length, calls, "只读与刷新不调用AI");

    f.setBeforeAi(() => {
      throw new Error("本次修正连接中断");
    });
    await assert.rejects(
      () => f.flow.generate(f.resource.key, false, true),
      /连接中断/,
    );
    const partial = f.flow.get(f.resource.key);
    assert.notEqual(partial.generation?.id, before.generation?.id);
    assert.deepEqual(partial.generation?.drafts, [goodDraft]);
    assert.deepEqual(partial.generation?.rejectedDrafts, [
      before.generation!.drafts.find((draft) => draft.index === 1),
    ]);
    assert.deepEqual(partial.generation?.topics, before.generation?.topics);
    assert.deepEqual(partial.keywordPlan, before.keywordPlan);
    assert.equal(partial.generation?.validation?.status, "failed");

    f.setBeforeAi(undefined);
    f.setReviewOutput({ issues: [] });
    const corrected = await f.flow.generate(f.resource.key);
    assert.equal(f.planCalls.length, plans, "已有分组不重做付费规划");
    assert.deepEqual(
      f.aiCalls.slice(calls).map((input) => input.rows.map((row) => row.index)),
      [[1], [1]],
    );
    assert.ok(
      f.aiCalls
        .slice(calls)
        .every((input) => JSON.stringify(input.rows).includes(reason)),
    );
    assert.deepEqual(
      corrected.generation?.drafts.find((draft) => draft.index === 0),
      goodDraft,
    );
    assert.equal(corrected.generation?.status, "completed");
    assert.equal(corrected.generation?.validation?.status, "passed");
    assert.equal(corrected.generation?.rejectedDrafts, undefined);
    assert.equal(corrected.rows.length, 2);
    assert.ok(corrected.rows.every((row) => !row.reviewed));
    assert.deepEqual(corrected.links, before.links);
    assert.deepEqual(corrected.operations, before.operations);
    assert.equal(f.counts().creates, 0);
  } finally {
    await f.cleanup();
  }
});

test("修正已完成但检查连接中断时保留新旧草稿，继续仅重查，不再次付费重写", async () => {
  const f = await setup();
  try {
    f.flow.planMany([f.resource]);
    f.setReviewOutput({
      issues: [
        {
          index: 0,
          kind: "unsupported",
          duplicateOf: null,
          reason: "这条简介需要去除未提供的版本描述",
        },
      ],
    });
    await assert.rejects(() => f.flow.generate(f.resource.key), {
      code: "QUESTION_INTENT_REVIEW",
    });
    const before = f.flow.get(f.resource.key);
    f.setReviewOutput(() => {
      throw Error("检查请求连接中断");
    });
    await assert.rejects(
      () => f.flow.generate(f.resource.key, false, true),
      /检查请求连接中断/,
    );
    const pending = f.flow.get(f.resource.key);
    assert.equal(pending.generation?.drafts.length, 2);
    assert.equal(pending.generation?.validation, undefined);
    assert.equal(pending.generation?.rejectedDrafts?.length, 1);
    assert.equal(pending.rows.length, 0);
    const calls = f.aiCalls.length;
    f.setReviewOutput({ issues: [] });
    const result = await f.flow.generate(f.resource.key);
    assert.equal(f.aiCalls.length, calls);
    assert.equal(result.generation?.status, "completed");
    assert.deepEqual(result.generation?.drafts, pending.generation?.drafts);
    assert.equal(result.generation?.rejectedDrafts, undefined);
    assert.deepEqual(result.links, before.links);
    assert.equal(f.counts().creates, 0);
  } finally {
    await f.cleanup();
  }
});

test("14词旧稿扩展：不同需求可形成7题，先保留旧稿，失败续跑复用资料；确认后禁止重新分组", async () => {
  const f = await setup();
  try {
    const resource = {
      ...f.resource,
      ...coverageReplay,
      // Deliberately synthetic editorial input, not facts about the real programme.
      summary:
        "测试资料：提供该剧剧情梗概、角色结局、演员其他作品、12集的剧集安排和有日期的播出说明；包含十部爱情泰剧的选片介绍和推荐理由。",
    };
    f.flow.planMany([resource]);
    f.setAiOutput(() => ({
      rows: [
        {
          index: 0,
          question: "《爱情契约》的百度网盘资源在哪？",
          introduction:
            "这是测试资料中列出的影视资源，用于验证旧问答保留与扩展流程，不承诺免费观看。",
        },
      ],
    }));
    f.setPlanOutput({
      groups: [{ index: 0, related: [3, 12], intent: "获取该剧网盘资源" }],
      excluded: resource.keywords.flatMap((_, index) =>
        [0, 3, 12].includes(index)
          ? []
          : [{ index, reason: "旧版仅处理资源获取需求" }],
      ),
    });
    const old = await f.flow.generate(resource.key);
    assert.equal(old.rows.length, 1);
    const groups = [
      {
        index: 0,
        related: [3, 12],
        intent: "资源获取",
        kind: "resource",
        answerPoints: [],
      },
      {
        index: 2,
        related: [5],
        intent: "十部爱情泰剧的选片推荐及理由",
        kind: "knowledge",
        answerPoints: [
          "依据测试资料十部作品的介绍比较题材与观剧偏好，不宣称热度排名",
        ],
      },
      {
        index: 4,
        related: [6],
        intent: "主演的其他影视作品",
        kind: "knowledge",
        answerPoints: ["列出测试资料确认的演员和作品，不与同名作品混淆"],
      },
      {
        index: 7,
        related: [],
        intent: "角色结局",
        kind: "knowledge",
        answerPoints: ["先提示剧透，再据测试资料交代角色关系的结局与原因"],
      },
      {
        index: 9,
        related: [],
        intent: "官方更新安排",
        kind: "knowledge",
        answerPoints: ["按资料日期说明官方播出安排，不保证网盘更新"],
      },
      {
        index: 10,
        related: [],
        intent: "第12集的剧情衔接及观看顺序",
        kind: "knowledge",
        answerPoints: ["按测试资料说明第12集位置及前后剧情衔接，不承诺免费"],
      },
      {
        index: 11,
        related: [],
        intent: "剧情解析",
        kind: "knowledge",
        answerPoints: ["依据测试剧情资料分析主要冲突和人物动机"],
      },
    ];
    f.setPlanOutput({
      groups,
      excluded: [1, 8, 13].map((index) => ({
        index,
        reason: "作品身份或未删减版本缺少可靠依据",
      })),
    });
    f.setAiOutput(({ rows }) => ({
      rows: rows.map(({ index, kind }) => ({
        index,
        question:
          kind === "resource"
            ? "泰剧《爱情契约》的百度网盘分享链接在哪？"
            : `泰剧《爱情契约》的${groups[index].intent}是什么？`,
        introduction: `以下为测试回答${index + 1}。${groups[index].answerPoints.join("。")}。本段按对应需求分别组织实质内容，使用测试资料中提供的事实，验证内容题不再被强制改为链接获取问题。`,
      })),
    }));
    const researchCount = f.researchCalls.length;
    f.setReviewOutput({
      issues: [
        {
          index: 6,
          kind: "unsupported",
          duplicateOf: null,
          reason: "测试拦截：剧情分析需补充依据",
        },
      ],
    });
    await assert.rejects(
      () => f.flow.generate(resource.key, false, false, true),
      /信息需要核实/,
    );
    let current = f.flow.get(resource.key);
    assert.deepEqual(current.rows, old.rows, "新稿失败不能覆盖原稿");
    assert.equal(current.generation?.drafts.length, 7);
    assert.equal(
      current.generation?.topics?.filter((topic) => topic.kind === "knowledge")
        .length,
      6,
    );
    const accounted = current
      .generation!.topics!.flatMap((topic) => [
        topic.keyword,
        ...topic.relatedKeywords,
      ])
      .concat(
        current.generation!.excludedKeywords!.map((entry) => entry.keyword),
      );
    assert.equal(accounted.length, 14);
    assert.equal(new Set(accounted).size, 14);
    const calls = f.aiCalls.length;
    f.setReviewOutput({ issues: [] });
    current = await f.flow.generate(resource.key);
    assert.equal(current.rows.length, 7);
    assert.equal(
      f.researchCalls.length,
      researchCount,
      "复用已保存的检索资料，不重复付费检索",
    );
    assert.equal(f.aiCalls.length, calls, "续验不重写已完成正文");
    assert.equal(current.generation?.planVersion, 3);
    assert.ok(
      current.rows.slice(1).every((row) => !row.question.includes("百度网盘")),
    );
    assert.equal(f.counts().creates, 0, "生成和检查不建链");
    const linked = {
      ...current,
      rowShares: Object.fromEntries(
        current.rows.map((row, index) => [
          row.id!,
          { url: `https://pan.baidu.com/s/test${index}`, code: "" },
        ]),
      ),
    };
    const answers = publishingRowsWithLinks(linked);
    assert.ok(answers[0].answer.startsWith("<p><strong>点击链接"));
    assert.ok(
      answers[1].answer.startsWith(current.rows[1].answer),
      "内容题先给实质解答再附资源入口",
    );
    const confirmed = f.flow.saveRows(
      current.id,
      current.rows.map((row) => ({ ...row, reviewed: true })),
      current.generation!.id,
    );
    await assert.rejects(
      () => f.flow.generate(current.id, false, false, true),
      /已确认/,
    );
    assert.deepEqual(f.flow.get(current.id).rows, confirmed.rows);
  } finally {
    await f.cleanup();
  }
});

test("梦中宝贝旧稿可直接编辑，扩展原词时保留观看需求并生成有区别的补充问答", async () => {
  const f = await setup();
  try {
    const name = "法国电影《梦中宝贝》";
    const resource = {
      ...f.resource,
      title: `${name}百度网盘资源`,
      summary:
        "提供法语正片及中文字幕文件，使用百度网盘分享。来源未提供在线点播页面。",
      keywords: [
        "观看",
        "播放",
        "完整版在线观看",
        "电影在线观看",
        "完整版免费观看",
        "[2020]百度网盘",
        "[2020]在线",
        "简介",
      ].map((word) => name + word),
    };
    const [record] = f.flow.planMany([resource]);
    const oldTopics = [
      {
        id: randomUUID(),
        keyword: resource.keywords[0],
        relatedKeywords: [1, 2, 3, 4, 6].map(
          (index) => resource.keywords[index],
        ),
      },
      { id: randomUUID(), keyword: resource.keywords[5], relatedKeywords: [] },
    ];
    const drafts = [
      {
        index: 0,
        question: `${name}的百度网盘资源在哪？`,
        introduction:
          "可以通过百度网盘进入资源页面。面向想找法语原片与中文字幕的读者，播放方式可根据文件格式选择。",
      },
      {
        index: 1,
        question: `${name}有没有网盘下载地址？`,
        introduction:
          "可从百度网盘资源页查看法语正片及中文字幕，先查看文件类型和说明，再选择要保留的文件。",
      },
    ];
    f.app.db.setSetting(`zhidao-publishing-resource:${record.id}`, {
      ...record,
      generation: {
        id: randomUUID(),
        status: "failed",
        planVersion: 3,
        targets: [0, 1],
        topics: oldTopics,
        drafts,
        validation: {
          status: "failed",
          issues: [
            {
              index: 0,
              kind: "intent",
              reason: "此前因观看需求被写作网盘获取题而拦截。",
            },
          ],
        },
        excludedKeywords: [
          { keyword: resource.keywords[7], reason: "未提供剧情资料" },
        ],
      },
    });
    const restored = await f.flow.generate(resource.key);
    assert.deepEqual(
      restored.rows.map((row) => row.question),
      drafts.map((row) => row.question),
    );
    assert.deepEqual(
      restored.generation?.validation?.suggestions?.map((item) => item.rowId),
      [oldTopics[0].id],
    );
    assert.deepEqual(
      [f.planCalls.length, f.aiCalls.length, f.reviewCalls.length],
      [0, 0, 0],
    );

    f.setPlanOutput({
      groups: [
        {
          index: 0,
          related: [1, 2, 3, 4, 6],
          intent: "哪里能看，说明网盘分享和在线点播的区别",
        },
        { index: 5, related: [], intent: "取得并保存网盘里的正片与字幕" },
      ],
      excluded: [{ index: 7, reason: "缺少影片剧情简介的可靠资料" }],
      additional: [
        {
          sourceIndex: 0,
          keyword: `${name}字幕文件`,
          intent: "片源语言和中文字幕",
          answerPoints: ["录入说明含法语正片及中文字幕文件"],
        },
        {
          sourceIndex: 0,
          keyword: resource.keywords[0],
          intent: "重复搜索词",
          answerPoints: ["原词已经覆盖"],
        },
        {
          sourceIndex: 7,
          keyword: `${name}剧情解析`,
          intent: "未核实剧情",
          answerPoints: ["原词已排除"],
        },
      ],
    });
    f.setAiOutput(() => ({
      rows: [
        {
          index: 0,
          question: `${name}在哪里能看？`,
          introduction:
            "此处提供的是百度网盘分享。打开分享页可以查看文件清单，能否预览取决于网盘对文件格式的支持。",
        },
        drafts[1],
        {
          index: 2,
          question: `《梦中宝贝》的网盘资料带中文字幕吗？`,
          introduction:
            "提供法语正片和中文字幕文件。如果播放器没有自动识别外挂字幕，可以从字幕菜单选择对应的中文字幕文件。",
        },
      ],
    }));
    const expanded = await f.flow.generate(resource.key, false, false, true);
    assert.equal(expanded.rows.length, 3);
    assert.equal(expanded.rows[0].question, `${name}在哪里能看？`);
    assert.equal(
      expanded.keywordPlan?.topics.filter((topic) => topic.suggested).length,
      1,
    );
    assert.deepEqual(expanded.resource.keywords, resource.keywords);
    assert.ok(expanded.rows.every((row) => !row.reviewed));
    assert.equal(f.counts().creates, 0);
  } finally {
    await f.cleanup();
  }
});
