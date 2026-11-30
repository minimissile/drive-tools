import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { catalogShare } from "../src/catalog-store";
import { shareTarget, parseWrite } from "../src/validation";
const origin = "https://panxu.site";
const official = "https://yun.139.com/shareweb/#/w/i/Abc_123-x";

test("资源清单支持移动云盘官方片段路由，保留分享ID与匹配的提取码", () => {
  for (const url of [
    official,
    official + "?password=abcd",
    official.replace("/shareweb/", "/shareweb/?pwd=abcd"),
  ]) {
    const link = catalogShare(
      { provider: "移动云盘", url, code: "abcd" },
      origin,
    );
    assert.equal(link.provider, "cmcc");
    const parsed = new URL(link.url);
    assert.equal(parsed.hostname, "yun.139.com");
    assert.equal(parsed.pathname, "/shareweb/");
    assert.equal(parsed.hash, "#/w/i/Abc_123-x");
    assert.equal(parsed.search, "?pwd=abcd");
  }
  assert.equal(
    catalogShare({ provider: "移动云盘", url: official, code: "" }, origin).url,
    official,
  );
});

test("移动云盘兼容不放宽其他路径、站外跳转、重复参数或固定入口数据库渠道", () => {
  for (const url of [
    "https://yun.139.com/w/i/Abc_123-x",
    "https://yun.139.com/shareweb/#/login",
    "https://yun.139.com.evil.example/shareweb/#/w/i/Abc_123-x",
    "https://user:secret@yun.139.com/shareweb/#/w/i/Abc_123-x",
    "https://yun.139.com:444/shareweb/#/w/i/Abc_123-x",
    official + "?redirect=https://evil.example",
    official + "?password=wrong",
    official.replace("/shareweb/", "/shareweb/?pwd=abcd") + "?password=abcd",
  ])
    assert.throws(
      () => catalogShare({ provider: "移动云盘", url, code: "abcd" }, origin),
      `应拒绝 ${url}`,
    );
  assert.throws(() =>
    shareTarget("https://pan.quark.cn/s/own123#fragment", "quark", "", origin),
  );
  assert.throws(() =>
    parseWrite(
      {
        operationId: randomUUID(),
        expectedRevision: 0,
        slug: "abcdefgh",
        title: "资源",
        provider: "cmcc",
        targetUrl: official,
        code: "",
        enabled: true,
      },
      origin,
    ),
  );
  assert.equal(
    shareTarget(
      "https://pan.baidu.com/share/init?surl=abc&pwd=abcd",
      "baidu",
      "abcd",
      origin,
    ).searchParams.get("surl"),
    "abc",
  );
});
