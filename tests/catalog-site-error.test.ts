import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers";
import { AppError } from "../core/errors";
const origin = "https://panxu.site";

test("客户端保留受控清单错误与状态码，不泄露远端文本，并保留未知结果语义", async () => {
  let code = "INVALID_SHARE",
    status = 400;
  const f = await fixture(
    {},
    {
      resourceLinksFetch: async () =>
        Response.json(
          {
            error: {
              code,
              message: "Bearer SECRET: local /Users/private/password",
            },
          },
          { status },
        ),
    },
  );
  try {
    await f.app.resourceLinks.configure({
      enabled: true,
      baseUrl: origin,
      token: "x".repeat(32),
    });
    for (const [nextCode, nextStatus, match, uncertain] of [
      ["INVALID_SHARE", 400, /网盘分享/, false],
      ["INVALID_INPUT", 400, /提取码格式/, false],
      ["PRIVATE_CONTENT", 400, /内部路径/, false],
      ["BODY_TOO_LARGE", 413, /大小限制/, false],
      ["VERSION_CONFLICT", 409, /版本已变化/, false],
      ["OPERATION_UNCONFIRMED", 503, /保留原操作/, true],
    ] as const) {
      code = nextCode;
      status = nextStatus;
      await assert.rejects(
        f.app.resourceLinks.catalogCloud(origin, "catalog_fixture", "PUT", {}),
        (error) => {
          assert.ok(error instanceof AppError);
          assert.match(error.message, match);
          assert.doesNotMatch(error.message, /SECRET|\/Users\//);
          assert.equal(error.uncertain, uncertain);
          assert.equal(
            error.code,
            uncertain ? "RESOURCE_LINK_HTTP" : "RESOURCE_LINK_REJECTED",
          );
          assert.deepEqual(error.details, {
            status,
            serviceCode: code,
            requestMethod: "PUT",
          });
          return true;
        },
      );
    }
  } finally {
    await f.cleanup();
  }
});
