import test from "node:test";
import assert from "node:assert/strict";
import { now } from "../core/database";
import { registerScannedDriveFiles } from "../core/drive-sync-resource";
import {
  findBlockedStudioWork,
  studioBlocklistCode,
} from "../core/resource-studio-policy";
import type { Account, ImportPreview } from "../shared/types";
import { file, fixture } from "./helpers";

const blocked = { code: studioBlocklistCode };

test("作品库识别四家发行方、中英文片名、繁体别名和常见压制格式", () => {
  const cases = {
    "人生切割術 S02E01 1080p.mkv": "Apple TV+",
    "人生切割术 Severance S02 ATVP WEB-DL": "Apple TV+",
    "【美剧】基地.S03E02.WEB-DL": "Apple TV+",
    "Slow.Horses.S05E01.mkv": "Apple TV+",
    "Apple TV 原創：陌生剧名": "Apple TV+",
    "《冰雪奇缘2》国配版": "Disney",
    "波西·杰克逊与奥林匹亚众神": "Disney",
    "The Mandalorian": "Disney",
    "神奇四侠：初露锋芒 2160p": "Marvel",
    "The.Avengers.2012.1080p.mkv": "Marvel",
    "復仇者聯盟4：終局之戰": "Marvel",
    "Up.2009.1080p.mkv": "Pixar",
    "玩具總動員5": "Pixar",
    "【皮克斯】Luca": "Pixar",
  };
  for (const [title, studio] of Object.entries(cases))
    assert.equal(findBlockedStudioWork(title)?.studio, studio, title);
});

test("通用片名保留同名年份检查，办公教程和仅提到平台名称的标题可正常录入", () => {
  for (const name of [
    "UP",
    "Up (2022).mkv",
    "暗物质研究笔记",
    "Foundation 安装及使用指南",
    "Disney+ 电视端设置",
    "新员工培训和基地 2024 招聘指南",
  ]) assert.equal(findBlockedStudioWork(name), undefined, name);
});

test("录入草稿与自有资源、选择文件、复制分享文案均在写入前拦截", async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.add(false, { title: "疯狂动物城2" }), blocked);
    await assert.rejects(f.add(false, { title: "旺达幻视", isOwnResource: true }), blocked);
    await assert.rejects(f.add(true, {
      selectedFiles: [{ ...file, name: "尋夢環遊記.2017.2160p.mkv" }],
    }), blocked);
    await assert.rejects(f.add(false, {
      sourceText: "我用夸克网盘给你分享了「人生切割术」\n链接：https://pan.quark.cn/s/source123",
    }), blocked);
    assert.equal(f.app.repo.resourceTotals().resources, 0);
    assert.equal(f.app.repo.jobs().length, 0);
  } finally {
    await f.cleanup();
  }
});

test("转存预检复核网盘返回的真实分享标题和已选文件名", async () => {
  const f = await fixture();
  try {
    const inspect = f.provider.inspect.bind(f.provider);
    f.provider.inspect = async (a, source, parentId, page) => {
      const result = await inspect(a, source, parentId, page);
      return source.shareKey === "blockedTitle"
        ? { ...result, title: "四季最新——《流人》" }
        : { ...result, files: [{ ...file, name: "Zootopia.2016.mkv" }] };
    };
    let directories = 0;
    f.provider.ensureFolder = async () => {
      directories++;
      return "target";
    };
    for (const key of ["blockedTitle", "blockedFile"]) {
      const saved = await f.add(true, {
        title: `我的普通资料 ${key}`,
        sourceText: `https://pan.quark.cn/s/${key}`,
      });
      await f.app.queue.execute(saved.jobId);
      const job = f.app.repo.getJob(saved.jobId);
      assert.equal(job.stage, "failed", key);
      assert.equal(job.checkpoint, "new");
      assert.match(job.error ?? "", /作品黑名单/);
    }
    assert.equal(directories, 0);
    assert.equal(f.provider.transfers, 0);
    assert.equal(f.provider.shares, 0);
  } finally {
    await f.cleanup();
  }
});

test("CSV预检标记黑名单行，目录自动登记跳过该作品并继续其他文件", async () => {
  const f = await fixture();
  try {
    const preview = (await f.app.invoke("resource.importPreview", {
      text: "标题,链接,分类\n头脑特工队2,https://pan.quark.cn/s/pixar,动画\n独立资料,https://pan.quark.cn/s/valid,学习",
    })) as ImportPreview;
    assert.equal(preview.rows[0].status, "invalid");
    assert.match(preview.rows[0].message, /皮克斯作品黑名单/);
    assert.equal(preview.rows[1].status, "new");

    const owner = { id: f.account.id, uid: f.provider.uid, provider: f.account.provider };
    const result = registerScannedDriveFiles(f.app.db, owner, "/", [
      { ...file, name: "复仇者联盟4.mkv", path: "/复仇者联盟4.mkv" },
      { ...file, id: "renamed", name: "正片.mkv", path: "/冰雪奇缘/正片.mkv" },
      { ...file, id: "allowed", name: "独立资料.pdf", path: "/独立资料.pdf" },
    ], now());
    assert.deepEqual(result, { added: 1, skipped: 2 });
    assert.equal(f.app.repo.resourceTotals().resources, 1);
  } finally {
    await f.cleanup();
  }
});

test("补充其他网盘时拦截已选作品，不保存补充链接或创建转存任务", async () => {
  const f = await fixture();
  try {
    const baidu = (await f.app.invoke("account.add", { provider: "baidu", alias: "百度网盘" })) as Account;
    await f.app.invoke("account.check", { id: baidu.id });
    const { resourceId } = await f.add(false);
    await assert.rejects(f.app.invoke("resource.transferDriveLink", {
      resourceId,
      text: "https://pan.baidu.com/s/1external",
      accountId: baidu.id,
      directory: "/",
      selectedFiles: [{ ...file, name: "WALL-E.2008.1080p.mkv" }],
    }), blocked);
    assert.deepEqual(await f.app.invoke("resource.driveLinks", { resourceId }), []);
    assert.equal(f.app.repo.jobs().length, 0);
  } finally {
    await f.cleanup();
  }
});
