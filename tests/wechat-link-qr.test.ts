import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { toBuffer } from "qrcode";
import { addWechatLinkQrCodes } from "../core/wechat/link-qr";
import { readWechatLocalImage } from "../core/wechat/local-image";
import { wechatHtml } from "../shared/wechat-markup";

test("二维码包含独立的阅读原文地址，跳过配图与代码示例", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "panxu-wechat-qr-"));
  try {
    const body = wechatHtml(
      "![插图](https://example.org/image.png)\n\n`https://example.org/code`",
    );
    const sourceUrl = "https://example.org/catalog?tab=2#resources";
    const result = await addWechatLinkQrCodes(workspace, body, sourceUrl, {
      enabled: true,
      size: "large",
    });
    const images = [...result.matchAll(/panxu-media:\/\/wechat\/([^"]+)/g)];
    assert.equal(images.length, 1);
    assert.match(result, /扫码打开阅读原文<img/);
    const { bytes } = await readWechatLocalImage(workspace, images[0][1]);
    assert.deepEqual(bytes, await toBuffer(sourceUrl, { scale: 8, margin: 4 }));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
