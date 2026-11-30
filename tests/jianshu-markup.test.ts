import assert from "node:assert/strict";
import test from "node:test";
import {
  jianshuArticleHtml,
  jianshuArticlePlainText,
  jianshuOfficialArticle,
  jianshuRichFormat,
} from "../shared/jianshu-markup";

test("资料提取码按原样呈现，即使含 Markdown 标记", () => {
  const text =
    "## 资料获取\nhttps://example.org/share\n提取码：`a`**b**&\n## 参考来源\n出处";
  const html = jianshuArticleHtml(text);
  assert.match(
    html,
    /<p>提取码：`a`\*\*b\*\*&amp;<\/p><\/blockquote>\s*<p><strong>参考来源/,
  );
  assert.match(jianshuArticlePlainText(text, true), /提取码：`a`\*\*b\*\*&/);
});

test("简书正文渲染标题、段落、加粗、列表和分隔线，纯文本保留阅读顺序", () => {
  const source = [
    "## 使用说明",
    "用 **标准模式** 开始。",
    "",
    "1. 打开设置",
    "2. 启用功能",
    "",
    "---",
    "",
    "- 保存设置",
    "- 返回首页",
  ].join("\n");
  const html = jianshuArticleHtml(source);
  assert.equal(jianshuRichFormat, "rich-v1");
  assert.match(html, /^<p><strong>使用说明<\/strong><\/p>/);
  assert.match(html, /<p>用 <strong>标准模式<\/strong> 开始。<\/p>/);
  assert.match(html, /<ol><li>打开设置<\/li>\s*<li>启用功能<\/li>\s*<\/ol>/);
  assert.match(html, /<hr>/);
  assert.match(html, /<ul><li>保存设置<\/li>\s*<li>返回首页<\/li><\/ul>/);
  assert.doesNotMatch(html, /#{2}|\*{2}|---|<h[1-6]>/);
  assert.equal(
    jianshuArticlePlainText(source).replace(/\n+/g, "\n"),
    "使用说明\n用 标准模式 开始。\n打开设置\n启用功能\n保存设置\n返回首页",
  );
});

test("简书把相邻引用和资料获取引用分别合并，链接文字与准确入口均保留", () => {
  const url = "https://example.org/get?name=a&code=b";
  const source = [
    "> 第一段引用",
    "> 第二段引用",
    "",
    "## 资料获取",
    `[下载资料](${url})`,
    "提取码：a123",
    "",
    "## 参考来源",
    url,
  ].join("\r\n");
  const html = jianshuArticleHtml(source);
  assert.match(
    html,
    /<blockquote><p>第一段引用<\/p>\s*<p>第二段引用<\/p><\/blockquote>/,
  );
  assert.match(
    html,
    /<blockquote><p><strong>资料获取<\/strong><\/p>\s*<p><a href="https:\/\/example\.org\/get\?name=a&amp;code=b"[^>]*>下载资料<\/a><\/p>\s*<p>提取码：a123<\/p><\/blockquote>/,
  );
  assert.match(html, /<p><strong>参考来源<\/strong><\/p>/);
  const plain = jianshuArticlePlainText(source);
  assert.match(plain, /资料获取\n+下载资料\n+提取码：a123\n\n参考来源/);
  assert.equal(plain.split(url).length - 1, 1);
});

test("简书正文字面 HTML 保持无害，远程图片不加载，纯文本只解码一次", () => {
  const source = [
    '<script onclick="alert(1)">文本</script>',
    "`&lt;code&gt;`",
    "![封面](https://mmbiz.qpic.cn/image.png)",
    "[不安全](javascript:alert(1))",
    "```md",
    "## 资料获取",
    "```",
  ].join("\n");
  const html = jianshuArticleHtml(source);
  assert.doesNotMatch(html, /<script|<img|href="javascript:/);
  assert.match(html, /&lt;script onclick=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /<p>封面<\/p>/);
  assert.match(html, /<pre><code>\s*## 资料获取\s*<\/code><\/pre>/);
  const plain = jianshuArticlePlainText(source);
  assert.match(plain, /<script onclick="alert\(1\)">文本<\/script>/);
  assert.match(plain, /&lt;code&gt;/);
  assert.doesNotMatch(plain, /mmbiz\.qpic\.cn/);
});

test("纯文本交付保留命名链接的地址，回执只比较可见文字，裸链接不重复", () => {
  const source = [
    "[打开资料](https://example.org/get?name=a&code=b)",
    "https://example.org",
    "[https://example.net](https://example.net/)",
    "[https://example.net/article](https://example.net/other)",
  ].join("\n");
  assert.equal(
    jianshuArticlePlainText(source).replace(/\n+/g, "\n"),
    "打开资料\nhttps://example.org\nhttps://example.net\nhttps://example.net/article",
  );
  assert.equal(
    jianshuArticlePlainText(source, true).replace(/\n+/g, "\n"),
    "打开资料 https://example.org/get?name=a&code=b\nhttps://example.org\nhttps://example.net\nhttps://example.net/article https://example.net/other",
  );
});

test("官网写入用两条短标签链接和普通段落，预览及复制地址保留", () => {
  const resourceUrl = "https://pan.baidu.com/s/1test?pwd=abc4";
  const redirectUrl = "https://example.org/go/test?name=a&src=b";
  const text = [
    "> 作者原有引用",
    "",
    "## 资料获取",
    "打印资料",
    `直达链接：${redirectUrl}`,
    `网盘链接：${resourceUrl}`,
    "提取码：abc4",
  ].join("\n");
  const official = jianshuOfficialArticle(text, { resourceUrl, redirectUrl });
  assert.match(official.html, /<blockquote><p>作者原有引用<\/p><\/blockquote>/);
  assert.match(official.html, /<p><strong>资料获取<\/strong><\/p>/);
  assert.doesNotMatch(official.html, /<blockquote><p><strong>资料获取/);
  assert.match(
    official.html,
    /href="https:\/\/example\.org\/go\/test\?name=a&amp;src=b"[^>]*>打开资源页面<\/a>/,
  );
  assert.match(
    official.html,
    /href="https:\/\/pan\.baidu\.com\/s\/1test\?pwd=abc4"[^>]*>打开百度网盘<\/a>/,
  );
  assert.equal(official.html.match(/https?:\/\//g)?.length, 2);
  assert.match(
    official.plainText,
    /直达链接：打开资源页面\n+网盘链接：打开百度网盘\n+提取码：abc4/,
  );
  assert.doesNotMatch(official.plainText, /https?:\/\//);
  assert.match(jianshuArticleHtml(text), /<blockquote><p><strong>资料获取/);
  assert.ok(jianshuArticlePlainText(text, true).includes(resourceUrl));
  assert.ok(jianshuArticlePlainText(text, true).includes(redirectUrl));
  const authored = jianshuOfficialArticle(`[我的网盘资料](${resourceUrl})`, {
    resourceUrl,
  });
  assert.match(authored.html, />我的网盘资料<\/a>/);
});
