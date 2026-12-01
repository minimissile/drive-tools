import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { rm, writeFile } from "node:fs/promises";
import { createServer, get } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { ResourceMcp } from "../core/resource-mcp/service";
import { defaultIntakeCategory } from "../shared/resource-categories";
import { fixture } from "./helpers";

async function clientFor(url: string, token: string) {
  const client = new Client({
    name: "resource-library-test",
    version: "1.0.0",
  });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

async function copiedToken(server: ResourceMcp) {
  let token = "";
  await server.copyToken(async (value) => {
    token = value;
  });
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  return token;
}

function freshGetStatus(url: string, headers: Record<string, string>) {
  return new Promise<number | undefined>((resolve, reject) => {
    get(url, { headers, agent: false }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject);
  });
}

test("资源库 MCP 通过真实 HTTP 连接，分页筛选并按授权读取最新本机资料", async (t) => {
  const f = await fixture();
  const server = new ResourceMcp(f.app.repo, f.app.secrets, f.dir, () => {}, 0);
  t.after(async () => {
    server.close();
    await f.cleanup();
  });

  assert.deepEqual(await f.app.invoke("resourceMcp.status"), {
    enabled: false,
    includeShareLinks: false,
    url: null,
    error: null,
  });
  await assert.rejects(f.app.invoke("resourceMcp.configure", { enabled: 1 }));
  await server.start();
  assert.equal(server.status().url, null);
  await assert.rejects(
    server.copyToken(async () => {}),
    { code: "MCP_NOT_RUNNING" },
  );

  const first = await f.add(false);
  const second = await f.add(false, {
    title: "办公快捷键",
    sourceText: "https://pan.quark.cn/s/source456",
  });
  const hidden = await f.add(true, {
    title: "待归档的办公资料",
    sourceText: "https://pan.quark.cn/s/source789",
  });
  f.app.db.run(
    "UPDATE resources SET category='' WHERE id=?",
    hidden.resourceId,
  );
  f.app.db.run(
    `INSERT INTO telegram_resource_items(id,channel,message_id,source_url,provider,title,summary,tags,resource_id,job_id)
    SELECT 'hidden',channel,1,'https://pan.quark.cn/s/source789','quark','待归档的办公资料','','[]',?,?
    FROM telegram_channels LIMIT 1`,
    hidden.resourceId,
    hidden.jobId,
  );
  f.app.db.run(
    "UPDATE copies SET share_url=? WHERE id=?",
    f.provider.ownUrl,
    first.copyId,
  );
  await f.app.secrets.set(`share:${first.copyId}`, "Ab12");
  f.app.db.run(
    "UPDATE copies SET share_url='https://pan.quark.cn/s/source456' WHERE id=?",
    second.copyId,
  );

  const { url } = await server.configure({ enabled: true });
  assert(url);
  const token = await copiedToken(server);
  const encrypted = f.app.db.get<{ value: string }>(
    "SELECT value FROM secrets WHERE key='resourceMcp:token'",
  );
  assert(encrypted?.value && encrypted.value !== token);
  assert(!JSON.stringify(server.status()).includes(token));
  const client = await clientFor(url, token);
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "get_resource",
    "get_resource_image",
    "list_resource_categories",
    "search_resources",
  ]);
  assert(tools.every((tool) => tool.annotations?.readOnlyHint));

  const callTool = async (name: string, args?: Record<string, unknown>) =>
    CallToolResultSchema.parse(
      await client.callTool({ name, arguments: args }),
    );
  const search = (args: Record<string, unknown> = {}) =>
    callTool("search_resources", args);
  const detail = (id: string) => callTool("get_resource", { id });
  const page = (
    await search({
      query: "办公",
      provider: "quark",
      category: "效率办公",
      pageSize: 1,
    })
  ).structuredContent;
  assert.equal(page?.total, 2);
  assert.equal(page?.nextPage, 2);
  const end = (await search({ query: "办公", pageSize: 1, page: 2 }))
    .structuredContent;
  assert.equal(end?.nextPage, null);
  assert.equal(
    (await search({ provider: "baidu" })).structuredContent?.total,
    0,
  );
  assert((await search({ pageSize: 1000 })).isError);
  assert(
    (
      await client.callTool({
        name: "resource.delete",
        arguments: { id: first.resourceId },
      })
    ).isError,
  );
  assert((await detail(hidden.resourceId)).isError);
  const hiddenImage = await callTool("get_resource_image", {
    id: hidden.resourceId,
  });
  assert.deepEqual(hiddenImage.content, [
    { type: "text", text: "资源不存在或已移出资源库。" },
  ]);
  assert((await detail("missing-id")).isError);
  assert.equal(
    (await search({ query: "待规档的办公资料" })).structuredContent?.total,
    0,
  );
  const categories = (await callTool("list_resource_categories"))
    .structuredContent?.categories;
  assert(
    Array.isArray(categories) && categories.includes(defaultIntakeCategory),
  );

  const metadata = (await detail(first.resourceId)).structuredContent;
  assert(metadata);
  assert.equal(metadata.summary, "独立制作的办公练习材料");
  assert.equal(metadata.imageCount, 0);
  assert(!Object.hasOwn(metadata, "shareLinks"));
  for (const privateField of [
    "sourceUrl",
    "copies",
    "accountId",
    "coverId",
    "directory",
  ])
    assert(!Object.hasOwn(metadata, privateField), privateField);
  await server.configure({ includeShareLinks: true });
  assert.deepEqual(
    (await detail(first.resourceId)).structuredContent?.shareLinks,
    [{ provider: "quark", url: f.provider.ownUrl, code: "Ab12" }],
  );
  assert.deepEqual(
    (await detail(second.resourceId)).structuredContent?.shareLinks,
    [],
  );
  await server.configure({ includeShareLinks: false });
  assert.equal(
    (await detail(first.resourceId)).structuredContent?.shareLinks,
    undefined,
  );

  f.app.db.run(
    "UPDATE resources SET summary=? WHERE id=?",
    "修改后的说明",
    first.resourceId,
  );
  assert.equal(
    (await detail(first.resourceId)).structuredContent?.summary,
    "修改后的说明",
  );
  assert.equal(f.provider.shares, 0);
  assert.equal(f.provider.transfers, 0);
});

test("资源库 MCP 按资源图片顺序返回已保存字节，兼容旧 PNG", async (t) => {
  const f = await fixture();
  const server = new ResourceMcp(f.app.repo, f.app.secrets, f.dir, () => {}, 0);
  t.after(async () => {
    server.close();
    await f.cleanup();
  });

  const webp = [
    "UklGRh4AAABXRUJQVlA4TBEAAAAvH8AFAAfQsvq0tP+BiOh/AAA=",
    "UklGRh4AAABXRUJQVlA4TBEAAAAvH8AFAAfQxMqUrv+BiOh/AAA=",
  ];
  const current = await f.add(false, {
    images: webp.map((value) => ({ data: `data:image/webp;base64,${value}` })),
  });
  const legacy = await f.add(false, {
    title: "旧版封面样例",
    sourceText: "https://pan.quark.cn/s/mcp-cover-legacy",
  });
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lfsAAAAASUVORK5CYII=",
    "base64",
  );
  const pngId = createHash("sha256").update(png).digest("hex");
  const pngPath = join(f.dir, "covers", `${pngId}.png`);
  await writeFile(pngPath, png);
  f.app.db.run(
    "UPDATE resources SET cover_id=? WHERE id=?",
    pngId,
    legacy.resourceId,
  );

  const { url } = await server.configure({ enabled: true });
  assert(url);
  const client = await clientFor(url, await copiedToken(server));
  t.after(() => client.close());
  const callTool = async (name: string, args: Record<string, unknown>) =>
    CallToolResultSchema.parse(
      await client.callTool({ name, arguments: args }),
    );
  const picture = (id: string, index?: number) =>
    callTool(
      "get_resource_image",
      index === undefined ? { id } : { id, index },
    );
  const detail = (await callTool("get_resource", { id: current.resourceId }))
    .structuredContent;
  assert.equal(detail?.imageCount, 2);
  assert.equal(detail?.shareLinks, undefined);

  for (const [index, data] of webp.entries()) {
    const result = await picture(
      current.resourceId,
      index === 0 ? undefined : index,
    );
    assert.deepEqual(result.structuredContent, {
      id: current.resourceId,
      index,
      mimeType: "image/webp",
      byteLength: Buffer.from(data, "base64").length,
    });
    assert.deepEqual(result.content, [
      { type: "image", mimeType: "image/webp", data },
    ]);
  }
  assert.equal(
    (await callTool("get_resource", { id: legacy.resourceId }))
      .structuredContent?.imageCount,
    1,
  );
  assert.deepEqual((await picture(legacy.resourceId)).content, [
    { type: "image", mimeType: "image/png", data: png.toString("base64") },
  ]);
  assert((await picture(current.resourceId, 2)).isError);
  assert((await picture(current.resourceId, -1)).isError);
  assert((await picture(pngId)).isError);

  await writeFile(pngPath, "corrupt cover");
  const modified = await picture(legacy.resourceId);
  assert(
    modified.isError && modified.content.every(({ type }) => type === "text"),
  );
  await rm(pngPath);
  const missing = await picture(legacy.resourceId);
  assert(
    missing.isError && missing.content.every(({ type }) => type === "text"),
  );
});

test("资源库 MCP 默认匹配多个关键词和相近标题，保留文字匹配及筛选分页", async (t) => {
  const f = await fixture();
  const server = new ResourceMcp(f.app.repo, f.app.secrets, f.dir, () => {}, 0);
  t.after(async () => {
    server.close();
    await f.cleanup();
  });

  const phrase = await f.add(false, {
    title: "清单 办公模板",
    sourceText: "https://pan.quark.cn/s/fuzzy-phrase",
  });
  const title = await f.add(false, {
    title: "ＡＩ·办公练习清单（进阶）",
    tags: ["培训"],
    summary: "适合入门",
    sourceText: "https://pan.quark.cn/s/fuzzy-title",
  });
  await f.add(false, {
    title: "办公快捷键",
    tags: ["清单"],
    sourceText: "https://pan.quark.cn/s/fuzzy-tag",
  });
  f.app.db.run(
    "UPDATE resources SET updated_at='2000-01-01' WHERE id=?",
    phrase.resourceId,
  );

  const { url } = await server.configure({ enabled: true });
  assert(url);
  const client = await clientFor(url, await copiedToken(server));
  t.after(() => client.close());
  const search = async (args: Record<string, unknown>) => {
    const result = CallToolResultSchema.parse(
      await client.callTool({ name: "search_resources", arguments: args }),
    );
    assert(!result.isError, JSON.stringify(result.content));
    const data = result.structuredContent;
    assert(data && Array.isArray(data.items));
    return {
      total: data.total,
      nextPage: data.nextPage,
      ids: data.items.map(({ id }) => id),
    };
  };

  const first = await search({ query: "清单 办公", pageSize: 1 });
  assert.deepEqual(first, { total: 3, nextPage: 2, ids: [phrase.resourceId] });
  const second = await search({ query: "清单 办公", page: 2, pageSize: 1 });
  assert.equal(second.total, 3);
  assert.equal(second.nextPage, 3);
  assert(!second.ids.includes(phrase.resourceId));
  assert.deepEqual(
    (await search({ query: "清单 办公", match: "literal" })).ids,
    [phrase.resourceId],
  );
  assert.deepEqual((await search({ query: "培训 入门" })).ids, [
    title.resourceId,
  ]);
  assert.equal((await search({ query: "办公 办公" })).total, 3);
  for (const query of [
    "ai办公练习清单",
    "办公练习请单",
    "办公练清单",
    "办公练习习清单",
    "办公练习单清",
  ]) {
    assert.deepEqual((await search({ query })).ids, [title.resourceId], query);
  }
  assert.equal(
    (await search({ query: "办公练习请单", match: "literal" })).total,
    0,
  );
  assert.equal(
    (await search({ query: "办公练习请单", provider: "baidu" })).total,
    0,
  );
  assert.equal(
    (await search({ query: "办公练习请单", category: "学习与考试" })).total,
    0,
  );
  assert.equal((await search({ query: "公练甲" })).total, 0);
});

test("资源库 MCP 拒绝匿名和非本机来源，令牌可撤销，关闭后停止监听", async (t) => {
  const f = await fixture();
  const blocker = createServer().listen(0, "127.0.0.1");
  await once(blocker, "listening");
  const address = blocker.address();
  assert(address && typeof address !== "string");
  const server = new ResourceMcp(
    f.app.repo,
    f.app.secrets,
    f.dir,
    () => {},
    address.port,
  );
  const restarted = new ResourceMcp(
    f.app.repo,
    f.app.secrets,
    f.dir,
    () => {},
    address.port,
  );
  t.after(async () => {
    blocker.close();
    server.close();
    restarted.close();
    await f.cleanup();
  });

  const blocked = await server.configure({ enabled: true });
  assert.match(blocked.error ?? "", /端口.*被占用/);
  assert.equal(blocked.url, null);
  await new Promise<void>((resolve, reject) =>
    blocker.close((error) => (error ? reject(error) : resolve())),
  );
  const { url } = await server.configure({ enabled: true });
  assert(url);
  const token = await copiedToken(server);
  const auth = { Authorization: `Bearer ${token}` };
  assert.equal((await fetch(url)).status, 401);
  assert.equal(
    (
      await fetch(url, {
        headers: { ...auth, Origin: "https://external.example" },
      })
    ).status,
    403,
  );
  assert.equal(
    await freshGetStatus(url, { ...auth, Host: "unexpected.example" }),
    403,
  );
  assert.equal((await fetch(url, { headers: auth })).status, 405);
  const rpcHeaders = {
    ...auth,
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
  };
  assert.equal(
    (
      await fetch(url, {
        method: "POST",
        headers: rpcHeaders,
        body: "x".repeat(33 * 1024),
      })
    ).status,
    413,
  );
  assert.equal(
    (await fetch(url, { method: "POST", headers: rpcHeaders, body: "{" }))
      .status,
    400,
  );

  await server.rotateToken();
  assert.equal(await freshGetStatus(url, auth), 401);
  const replacement = await copiedToken(server);
  assert.notEqual(replacement, token);
  server.close();
  await restarted.start();
  assert.equal(restarted.status().url, url);
  assert.equal(await copiedToken(restarted), replacement);
  const client = await clientFor(url, replacement);
  await client.close();
  assert.equal((await restarted.configure({ enabled: false })).url, null);
  await assert.rejects(fetch(url));
});
