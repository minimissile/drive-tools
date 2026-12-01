# 盘序资源库 MCP API 接入文档

同一台电脑上的项目可以通过盘序 MCP 搜索当前工作空间的资源库，读取详情、封面、附图和分类。接口只读，适用于本地脚本、桌面客户端和本地项目的服务端。

## 启用与连接

1. 打开盘序，在「连接与设置 → 资源库 MCP」开启「允许外部工具读取资源库」。状态显示「运行中」后，复制连接地址和令牌。
2. 在调用项目中选择 **Streamable HTTP**，连接 `http://127.0.0.1:18770/mcp`，每个请求携带 `Authorization: Bearer <令牌>`。SDK 客户端可以直接填写 Bearer Token。
3. 让盘序保持运行。关闭 MCP 后端口停止监听。重新生成令牌后，用新令牌重新连接。

服务名为 `panxu-resources`。连接地址绑定到本机 IPv4 回环网卡。浏览器页面可通过同机项目的服务端调用，由项目服务端保管令牌。

下方示例从 `PANXU_MCP_TOKEN` 环境变量读取令牌。在 Bash 中可用下面的命令输入令牌，再在同一个终端运行示例。

```bash
export PANXU_MCP_URL='http://127.0.0.1:18770/mcp'
read -r -s -p '盘序 MCP 令牌: ' PANXU_MCP_TOKEN
printf '\n'
export PANXU_MCP_TOKEN
```

## Node.js SDK 示例

在调用项目中安装 MCP SDK。示例使用 `.mjs` 文件，可用 Node.js 18 及以上版本运行。

```sh
npm install @modelcontextprotocol/sdk@1.32.2
```

```js
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const token = process.env.PANXU_MCP_TOKEN;
if (!token) throw new Error("请设置 PANXU_MCP_TOKEN");

const url = process.env.PANXU_MCP_URL ?? "http://127.0.0.1:18770/mcp";
const client = new Client({ name: "local-resource-client", version: "1.0.0" });
const transport = new StreamableHTTPClientTransport(new URL(url), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});

function readResult(result) {
  const text = result.content.find((entry) => entry.type === "text")?.text;
  if (result.isError) throw new Error(text ?? "资源库工具调用失败");
  if (result.structuredContent) return result.structuredContent;
  if (text) return JSON.parse(text);
  throw new Error("资源库工具未返回数据");
}

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  console.log(tools.map(({ name }) => name));

  const page = readResult(await client.callTool({
    name: "search_resources",
    arguments: { query: "清单 办公", pageSize: 10 },
  }));
  console.log({ total: page.total, nextPage: page.nextPage });

  const first = page.items[0];
  if (first) {
    const detail = readResult(await client.callTool({
      name: "get_resource",
      arguments: { id: first.id },
    }));
    console.log({ id: detail.id, title: detail.title, category: detail.category });

    if (detail.imageCount > 0 && tools.some(({ name }) => name === "get_resource_image")) {
      const result = await client.callTool({
        name: "get_resource_image",
        arguments: { id: detail.id, index: 0 },
      });
      readResult(result); // 检查工具错误并读取图片元数据
      const image = result.content.find(({ type }) => type === "image");
      if (!image) throw new Error("资源库工具未返回图片");
      const bytes = Buffer.from(image.data, "base64");
      console.log({ mimeType: image.mimeType, byteLength: bytes.length });
    }
  }
} finally {
  await client.close();
}
```

## 工具参数与返回值

工具均经 `tools/call` 调用，`params.name` 填工具名，`params.arguments` 填参数对象。先检查 JSON-RPC 的 `error` 和工具结果的 `result.isError`，再从 `result.structuredContent` 读取业务字段。搜索、详情和分类也提供等价的 JSON 文本。取图时从 `result.content` 读取图片。[MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

### `search_resources` 搜索资源

所有参数均可省略，参数对象只接受下表字段。传 `{}` 即浏览资源库首页。

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `query` | 字符串 | `""` | 最多 200 字符。搜索标题、标签和说明。空字符串浏览资源库。 |
| `match` | `"fuzzy"` 或 `"literal"` | `"fuzzy"` | 模糊匹配或连续片段匹配。 |
| `category` | 字符串 | `"all"` | 分类名称，1–60 字符。可先调用 `list_resource_categories`。 |
| `provider` | 字符串 | `"all"` | 网盘标识，可命中主网盘或补充网盘。 |
| `page` | 整数 | `1` | 从 1 开始，最大 100000。 |
| `pageSize` | 整数 | `20` | 每页 1–50 条。 |

`fuzzy` 会优先返回连续片段命中。多个空格分隔的词都须命中，可以分布在不同字段，顺序不限。文字未命中时，按忽略标题大小写、全半角、空格和标点后的字符补查。规范化后至少四个字符时，标题匹配允许一处错字、漏字、多字或相邻字符换位。比如 `清单 办公` 或 `办公练习请单` 都可以找到 `办公练习清单`，后者在文字搜索无命中时生效。

`provider` 可用值为 `all`（全部）、`quark`（夸克）、`baidu`（百度）、`uc`（UC）、`xunlei`（迅雷）、`guangya`（光鸭）、`pikpak`（PikPak）、`cmcc`（移动云盘）。

`structuredContent` 示例

```json
{
  "items": [
    {
      "id": "resource_09e35bb1-4a2a-4a6e-87dd-032216b08357",
      "title": "AI 办公练习清单",
      "category": "软件与办公",
      "tags": ["AI", "清单"],
      "provider": "quark",
      "providers": ["quark", "baidu"],
      "updatedAt": "2026-11-30T07:00:00.000Z"
    }
  ],
  "total": 1,
  "page": 1,
  "pageSize": 20,
  "nextPage": null
}
```

`provider` 是主网盘，`providers` 是主网盘和登记的补充网盘去重后的列表。将 `items[].id` 原样传给 `get_resource`。

翻页时保留原筛选参数，把 `nextPage` 传入下一次请求的 `page`。`nextPage` 为 `null` 时结束。页码超出范围时返回实际末页。无命中时返回 `items: []`、`total: 0`、`page: 1`、`nextPage: null`。每次读取使用当前本地数据，遍历过程中资源有更新时，调用方可按 `id` 去重。

### `get_resource` 读取资源详情

参数 `id` 为必填字符串，1–100 字符，使用搜索结果中的资源 ID。返回搜索项的全部字段，并增加以下字段。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `summary` | 字符串 | 资源说明。 |
| `searchKeywords` | 字符串数组 | 已保存的资源关键词，未填写时为 `[]`。 |
| `createdAt` | 字符串 | 入库记录的创建时间。 |
| `imageCount` | 整数 | 已登记的图片数量，范围 0–3。大于 0 时可以请求封面。 |
| `shareLinks` | 可选数组 | 开启「允许读取本人分享」后返回。未开启时字段缺省，已开启但无符合条件的分享时返回 `[]`。 |

`shareLinks` 每项含字符串 `provider`、`url`、`code`。`url` 为已保存并解析的分享地址，`code` 为提取码，空字符串表示无提取码。客户端应分别读取这两个字段。接口读取本地记录，分享的实时有效性需要由使用方另行核对。

### `get_resource_image` 读取资源图片

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `id` | 字符串 | 必填 | 资源 ID，1–100 字符。 |
| `index` | 整数 | `0` | 图片序号，`0` 为封面，`1` 和 `2` 为附图。有效序号小于详情返回的 `imageCount`。 |

一次读取一张图。`result.structuredContent` 包含 `id`、`index`、`mimeType` 和解码后的字节数 `byteLength`。在 `result.content` 中找到 `type: "image"` 的元素，将其 `data` 按 Base64 解码，再依据 `mimeType` 使用图片。图片采用盘序保存时的 WebP 格式或历史 PNG 格式，字节原样返回。[MCP 图片内容](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#image-content)

读取图片使用资源库 MCP 令牌。资源没有该序号的图片，或本地图片文件缺失、损坏时，工具返回 `isError: true`。旧版调用端可通过 `tools/list` 确认服务是否提供 `get_resource_image`。

### `list_resource_categories` 读取资源分类

参数为 `{}`。成功返回 `{"categories":["影视","软件与办公"]}`，其中 `categories` 是包含标准分类和本机自定义分类的字符串数组。这里的数组是示例，供筛选使用的实际名称以本机返回为准。

## 原始 HTTP 调用

SDK 会处理握手。自建客户端须先发 `initialize`，以 `result.protocolVersion` 为后续请求的 `MCP-Protocol-Version`，然后发 `notifications/initialized`。通知无 `id`，成功返回 HTTP `202` 和空响应体。服务采用无状态 HTTP，工具响应为 JSON，客户端无须维护 `Mcp-Session-Id`。[MCP 生命周期规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) [MCP HTTP 传输规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#streamable-http)

```bash
mcp_post() {
  curl --silent --show-error --fail-with-body --max-time 10 --request POST \
    --header "Authorization: Bearer $PANXU_MCP_TOKEN" \
    --header 'Content-Type: application/json' \
    --header 'Accept: application/json, text/event-stream' \
    --write-out '\n' \
    "$@" "$PANXU_MCP_URL"
}

# 1. 初始化并查看 result.protocolVersion
mcp_post --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"local-cli","version":"1.0.0"}}}'

# 2. 按 initialize 的实际返回填写协议版本，再通知初始化完成
PANXU_MCP_VERSION='2025-11-25'
mcp_post --header "MCP-Protocol-Version: $PANXU_MCP_VERSION" \
  --data '{"jsonrpc":"2.0","method":"notifications/initialized"}'

# 3. 列出工具和输入规范
mcp_post --header "MCP-Protocol-Version: $PANXU_MCP_VERSION" \
  --data '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

# 4. 搜索资源
mcp_post --header "MCP-Protocol-Version: $PANXU_MCP_VERSION" \
  --data '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_resources","arguments":{"query":"清单 办公","pageSize":10}}}'

# 5. 读取分类，并把搜索返回的 id 填入详情查询
mcp_post --header "MCP-Protocol-Version: $PANXU_MCP_VERSION" \
  --data '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"list_resource_categories","arguments":{}}}'
mcp_post --header "MCP-Protocol-Version: $PANXU_MCP_VERSION" \
  --data '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"get_resource","arguments":{"id":"填入搜索返回的资源 ID"}}}'

# 6. 详情的 imageCount 大于 0 时读取封面
mcp_post --header "MCP-Protocol-Version: $PANXU_MCP_VERSION" \
  --data '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"get_resource_image","arguments":{"id":"填入搜索返回的资源 ID","index":0}}}'
```

## 错误处理

| 表现 | 处理方式 |
| --- | --- |
| 连接被拒绝 | 检查盘序是否运行、MCP 是否开启及地址端口是否正确。 |
| HTTP `401` | 检查 Bearer 请求头和令牌是否已更换。 |
| HTTP `403` | 检查 `Host` 和 `Origin`。直接从本机服务端连接盘序显示的地址。 |
| HTTP `404` | 使用完整路径 `/mcp`。如果是资源 ID 查不到，则查看工具错误。 |
| HTTP `405` | 工具调用用 `POST`。如果 MCP 客户端用 `GET` 探测独立 SSE 流，`405` 表示服务未提供该流。 |
| HTTP `406` 或 `415` | `Accept` 需同时包含 `application/json` 和 `text/event-stream`。`Content-Type` 使用 `application/json`。 |
| HTTP `413` | 将单个请求体缩小至 32 KiB 以内。 |
| JSON-RPC `error` | 检查 JSON-RPC 消息字段、方法和握手协商出的协议版本。 |
| `result.isError: true` | 工具执行失败。读取 `result.content` 的错误说明，并检查工具名、输入字段和资源 ID。 |
| `total: 0` | 搜索成功但未命中。可缩短查询或放宽分类与网盘筛选。 |
