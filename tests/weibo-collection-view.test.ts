import test from "node:test";
import assert from "node:assert/strict";
import { groupCollectedLinks } from "../src/weibo/collection-view";
import type { WeiboCollectedLink } from "../shared/weibo-collection";

const link: WeiboCollectedLink = {
  url: "https://pan.baidu.com/s/1resource",
  provider: "baidu",
  code: "a123",
  source: "authorComment",
  commentId: "10001",
  resolved: true,
  observedAt: "2026-12-03T01:00:00Z",
};
test("不同评论中的同一分享合并展示，保留来源数及最近记录时间", () => {
  const input = [
    Object.freeze({ ...link }),
    Object.freeze({
      ...link,
      commentId: "10002",
      observedAt: "2026-12-03T02:00:00Z",
    }),
  ];
  const groups = groupCollectedLinks(input, "2026-12-03T03:00:00Z");
  assert.equal(groups.length, 1);
  assert.equal(groups[0].occurrences, 2);
  assert.equal(groups[0].observedAt, "2026-12-03T02:00:00Z");
  assert.equal(input[0].commentId, "10001");
});
test("正文和作者评论的出处均保留，同一来源重复项不增加计数", () => {
  const groups = groupCollectedLinks(
    [link, { ...link, source: "body", commentId: null }, link],
    "2026-12-03T03:00:00Z",
  );
  assert.deepEqual(groups[0].sources, ["authorComment", "body"]);
  assert.equal(groups[0].occurrences, 2);
});
test("相同链接的不同或未知提取码分别保留，避免合并错误访问凭据", () => {
  const groups = groupCollectedLinks(
    [link, { ...link, code: "b234" }, { ...link, code: "" }],
    "2026-12-03T03:00:00Z",
  );
  assert.deepEqual(
    groups.map((g) => g.code),
    ["a123", "b234", ""],
  );
});
test("未解析短链也去重，缺失链接时间使用已有帖子采集时间", () => {
  const raw = {
    ...link,
    url: "https://t.cn/Abcd",
    provider: null,
    code: "",
    resolved: false,
    observedAt: undefined,
  };
  const groups = groupCollectedLinks([raw, raw], "2026-12-03T03:00:00Z");
  assert.equal(groups.length, 1);
  assert.equal(groups[0].occurrences, 1);
  assert.equal(groups[0].observedAt, "2026-12-03T03:00:00Z");
});
