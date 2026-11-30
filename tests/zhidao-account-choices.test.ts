import test from "node:test";
import assert from "node:assert/strict";
import { answerAccountChoices } from "../src/zhidao/answer-account-choices";
import type { ZhidaoAccount } from "../shared/zhidao";
import type { BrowserEnvironmentView } from "../shared/browser-environments";
import type { BitBrowserWindows } from "../shared/bitbrowser";

const connector = "http://127.0.0.1:54345";
const account = (id: string, alias = id): ZhidaoAccount => ({
  id,
  alias,
  uid: id,
  nickname: `昵称${id}`,
  status: "connected",
  bulkPermission: false,
  checkedAt: null,
  message: "",
});
const environment = (
  id: string,
  accountId: string,
  key = connector,
): BrowserEnvironmentView => ({
  id: `env_${id}`,
  name: "不使用环境名称里的#999编号",
  engine: "bitbrowser",
  profileId: id,
  connectorKey: key,
  revision: 1,
  proxy: null,
  hasProxyCredentials: false,
  fingerprint: "external",
  createdAt: "",
  updatedAt: "",
  busy: false,
  accounts: [
    {
      kind: "zhidao",
      id: accountId,
      environmentId: `env_${id}`,
      identityId: id,
      realm: "baidu",
      platform: "baidu-zhidao",
      alias: "",
      uid: null,
      verifiedRevision: 1,
    },
  ],
});
const profiles = (rows: [string, number | null][]): BitBrowserWindows => ({
  connectorKey: connector,
  checkedAt: "",
  statusError: "",
  windows: rows.map(([id, seq]) => ({
    id,
    seq,
    name: "窗口",
    groupId: "",
    groupName: "",
    remark: "",
    running: false,
  })),
});

test("智能问答使用关联窗口真实编号并按数值升序，未知编号稳定放在末尾", () => {
  const original = [
    account("a", "百度知道 · #1"),
    account("b"),
    account("native"),
    account("c"),
    account("missing"),
  ];
  const result = answerAccountChoices(
    original,
    [
      environment("p10", "a"),
      environment("p2", "b"),
      environment("p100", "c"),
      environment("gone", "missing"),
    ],
    profiles([
      ["p100", 100],
      ["p10", 10],
      ["p2", 2],
    ]),
    connector,
  );
  assert.deepEqual(
    result.map((a) => a.id),
    ["b", "a", "c", "native", "missing"],
  );
  assert.match(result[1].choiceLabel, /^#10 · 昵称a · 百度知道 · #1$/);
  assert.equal(result[3].choiceLabel, "昵称native · native");
  assert.match(result[4].choiceLabel, /^编号未读取 · /);
  assert.deepEqual(
    original.map((a) => a.id),
    ["a", "b", "native", "c", "missing"],
  );
});
test("不同连接器的同名窗口、无效编号和未返回数据均不冒用序号", () => {
  for (const snapshot of [
    null,
    { ...profiles([["p", 8]]), connectorKey: "http://127.0.0.1:54346" },
  ]) {
    const [result] = answerAccountChoices(
      [account("a")],
      [environment("p", "a")],
      snapshot,
      connector,
    );
    assert.equal(result.browserSeq, null);
  }
  for (const seq of [NaN, Infinity, -1, 1.5, null]) {
    assert.equal(
      answerAccountChoices(
        [account("a")],
        [environment("p", "a")],
        profiles([["p", seq]]),
        connector,
      )[0].browserSeq,
      null,
    );
  }
  assert.equal(
    answerAccountChoices(
      [account("a")],
      [environment("p", "a", "another-connector")],
      profiles([["p", 8]]),
      connector,
    )[0].browserSeq,
    null,
  );
});
test("同一浏览器中的账号保持稳定顺序，显示已读零号且不取备注数字", () => {
  const env = environment("p", "a");
  env.accounts.push({ ...env.accounts[0], id: "b" });
  const rows = answerAccountChoices(
    [account("a"), account("b")],
    [env],
    profiles([["p", 0]]),
    connector,
  );
  assert.deepEqual(
    rows.map((a) => a.browserSeq),
    [0, 0],
  );
  assert.deepEqual(
    rows.map((a) => a.id),
    ["a", "b"],
  );
});
