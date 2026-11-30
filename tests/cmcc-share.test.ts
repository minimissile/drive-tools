import test from "node:test";
import assert from "node:assert/strict";
import {
  CmccShares,
  encodeCmccShare,
  decodeCmccShare,
} from "../core/providers/cmcc-share";
import type { Account, RemoteFile, ShareInput } from "../shared/types";
import type { JsonObject } from "../core/providers/provider";

const account = {
  id: "cmcc-share-account",
  uid: "own-user",
  provider: "cmcc",
} as Account;
const source: ShareInput = {
  provider: "cmcc",
  shareKey: "original",
  url: "https://yun.139.com/shareweb/#/w/i/original",
  code: "",
};
const local: RemoteFile = {
  id: "file-a",
  name: "资源说明.txt",
  size: 12,
  isDirectory: false,
  parentId: "target",
};
function fixture() {
  const state = {
    owner: "own-user",
    status: 2,
    resultCode: 1,
    flatReceipt: false,
    needPassword: false,
    reportedEncryption: undefined as number | undefined,
    receiptCode: "",
    receiptUrl: "",
    generalCode: "",
    expiresAt: "",
    writes: 0,
    broken: false,
    hasMore: false,
    nodeCount: undefined as number | undefined,
    files: [
      {
        coID: "file-a",
        coName: local.name,
        coSize: 12,
        path: "own-root/file-a",
      },
    ] as JsonObject[],
    history: [] as JsonObject[],
  };
  const calls: { path: string; data: JsonObject; write: boolean }[] = [];
  const share = new CmccShares(
    async () => ({ uid: account.uid!, account: "13800000000" }),
    async (_a, path, data, write = false) => {
      calls.push({ path, data, write });
      if (write) {
        state.writes++;
        if (state.broken) throw Error("connection reset");
      }
      if (path.endsWith("getOutLinkGeneral"))
        return {
          isPasswd: Number(state.needPassword),
          getOutLinkGeneralResp: {
            outLinkGeneral: [
              {
                linkID: data.getOutLinkGeneralReq.linkID,
                ownerUserId: state.owner,
                encrypt: state.reportedEncryption,
                passwd: state.generalCode,
                expireTime: state.expiresAt,
              },
            ],
          },
        };
      if (path.endsWith("getOutLinkInfoV6"))
        return {
          nodNum: state.nodeCount ?? (state.hasMore ? 400 : state.files.length),
          coLst: state.files,
          caLst: null,
          lkName: "归档资料",
        };
      if (path.endsWith("createOuterLinkBatchOprTask"))
        return { taskID: "remote-task" };
      if (path.endsWith("queryBatchOprTaskDetail"))
        return {
          queryBatchOprTaskDetailRes: {
            batchOprTask: {
              taskStatus: state.status,
              taskResultCode: state.resultCode,
              resultCode: 0,
            },
          },
        };
      if (path.endsWith("getOutLink")) {
        const response = { getOutLinkResSet: [{
          linkID: "own-link", passwd: state.receiptCode, linkUrl: state.receiptUrl,
        }] };
        return state.flatReceipt
          ? response
          : { getOutLinkRes: response };
      }
      throw Error("unexpected endpoint");
    },
    async (_a, _path, data) => {
      assert.equal(
        data.getOutLinkLstReq.qryType,
        1,
        "only own shares, never received shares",
      );
      return {
        getOutLinkLstRes: {
          outLinks: state.history,
          count: state.history.length,
        },
      };
    },
  );
  return { share, state, calls };
}
test("CMCC share codec uses an IV-prefixed authenticated-account wire payload without mutating input", () => {
  const plain = JSON.stringify({
    getOutLinkGeneralReq: { linkID: "fixture", isPasswd: 1 },
  });
  const payload = encodeCmccShare(plain, Buffer.alloc(16, 3));
  assert.deepEqual(decodeCmccShare(payload), JSON.parse(plain));
  assert.deepEqual(
    Buffer.from(payload, "base64").subarray(0, 16),
    Buffer.alloc(16, 3),
  );
  assert.throws(() => decodeCmccShare("broken envelope"));
  assert.deepEqual(decodeCmccShare('{"resultCode":"0","data":{}}'), {
    resultCode: "0",
    data: {},
  });
});
test("CMCC share paging keeps provider paths for nested browsing and transfer", async () => {
  const f = fixture();
  f.state.hasMore = true;
  const page = await f.share.inspect(account, source, "share-root/folder", 2);
  assert.equal(page.hasMore, true);
  assert.equal(page.files[0].id, "own-root/file-a");
  assert.equal(page.files[0].path, "own-root/file-a");
  assert.equal(page.files[0].parentId, "share-root/folder");
  assert.deepEqual(f.calls[0].data.getOutLinkInfoReq, {
    account: "13800000000",
    linkID: "original",
    passwd: "",
    caSrt: 0,
    coSrt: 0,
    srtDr: 1,
    bNum: 201,
    pCaID: "share-root/folder",
    eNum: 400,
  });
  assert.equal(f.state.writes, 0);
});
test("CMCC malformed size and duplicate share paths stop before writes", async () => {
  for (const files of [
    [{ coName: "file", coSize: null, path: "root/file" }],
    [{ coName: "file", coSize: -1, path: "root/file" }],
    [
      { coName: "file", coSize: 1, path: "root/file" },
      { coName: "file", coSize: 1, path: "root/file" },
    ],
  ]) {
    const f = fixture();
    f.state.files = files;
    await assert.rejects(f.share.inspect(account, source));
    assert.equal(f.state.writes, 0);
  }
});
test("CMCC automatic archive counts selected folders and their descendants before writing", async () => {
  const f = fixture();
  const folder: RemoteFile = {
    id: "share-root/folder",
    name: "音频",
    size: null,
    parentId: "0",
    isDirectory: true,
  };
  f.state.nodeCount = 998;
  await f.share.assertArchiveTransferSize(account, source, [folder, local]);
  assert.equal(f.calls[0].data.getOutLinkInfoReq.pCaID, folder.id);
  f.state.nodeCount = 999;
  await assert.rejects(
    f.share.assertArchiveTransferSize(account, source, [folder, local]),
    { code: "ARCHIVE_TRANSFER_BATCH_REQUIRED" },
  );
  assert.equal(f.state.writes, 0);
});
test("CMCC transfer uses verified source owner and full source paths; polls never resubmit", async () => {
  const f = fixture();
  f.state.owner = "source-owner";
  assert.deepEqual(
    await f.share.transfer(
      account,
      source,
      [{ ...local, path: "source-root/file-a" }],
      "target-folder",
    ),
    { taskId: "remote-task" },
  );
  const input = f.calls.find((c) => c.write)!.data
    .createOuterLinkBatchOprTaskReq;
  assert.equal(input.ownerAccount, "source-owner");
  assert.deepEqual(input.taskInfo.contentInfoList, ["source-root/file-a"]);
  assert.equal(input.taskInfo.newCatalogID, "target-folder");
  f.state.status = 1;
  assert.equal(await f.share.poll(account, "remote-task"), false);
  f.state.status = 2;
  assert.equal(await f.share.poll(account, "remote-task"), true);
  const polled = f.calls.find((c) =>
    c.path.endsWith("queryBatchOprTaskDetail"),
  )!.data;
  assert.equal(polled.queryBatchOprTaskDetailReq.msisdn, "13800000000");
  for (const code of [0, 2, 3]) {
    f.state.resultCode = code;
    await assert.rejects(f.share.poll(account, "remote-task"), {
      code: "PARTIAL_SUCCESS",
      uncertain: true,
    });
  }
  f.state.resultCode = 1;
  f.state.status = 4;
  await assert.rejects(f.share.poll(account, "remote-task"), {
    code: "PARTIAL_SUCCESS",
    uncertain: true,
  });
  assert.equal(f.state.writes, 1);
});
test("CMCC own share validates account UID and exact files, then recovers from authenticated history", async () => {
  const f = fixture();
  f.state.flatReceipt = true;
  f.state.needPassword = true;
  f.state.receiptUrl = "https://yun.139.com/shareweb/#/w/i/own-link&pwd=Ab12";
  const own = await f.share.create(account, [local], "归档资料");
  assert.equal(own.ownerUid, account.uid);
  assert.equal(own.code, "Ab12");
  assert.equal(own.url, "https://yun.139.com/shareweb/#/w/i/own-link");
  assert.equal(own.expiresAt, null);
  assert.equal(f.state.writes, 1);
  const submitted = f.calls.find((c) =>
    c.path.endsWith("/IOutLink/getOutLink"),
  )!.data;
  assert.deepEqual(submitted.getOutLinkReq.coIDLst, { item: ["file-a"] });
  assert.deepEqual(submitted.getOutLinkReq.caIDLst, { item: [] });
  assert.deepEqual(submitted.getOutLinkReq.commonAccountInfo, {
    account: "13800000000",
    accountType: 1,
  });
  assert.equal(submitted.commonAccountInfo, undefined);
  assert.equal(submitted.getOutLinkReq.userDomainId, account.uid);
  assert.equal(submitted.getOutLinkReq.linkType, 0);
  assert.equal(submitted.getOutLinkReq.encrypt, 1);
  assert.equal(submitted.getOutLinkReq.passwdAutoFill, 1);
  assert.equal("period" in submitted.getOutLinkReq, false);
  assert.equal(
    f.calls.find((call) => call.path.endsWith("getOutLinkInfoV6"))?.data
      .getOutLinkInfoReq.passwd,
    "Ab12",
  );
  f.state.history = [
    { linkID: "own-link", passwd: "abcd", isOutLinkInvalid: 0, expireTime: "" },
  ];
  assert.equal((await f.share.find(account, [local]))?.code, "abcd");
  assert.equal(await f.share.verify(account, "own-link", [local]), false);
  assert.equal(f.state.writes, 1);
  f.state.owner = "somebody-else";
  assert.equal(
    await f.share.verify(account, "own-link", [local], "abcd"),
    false,
  );
  f.state.owner = "own-user";
  assert.equal(
    await f.share.verify(
      account,
      "own-link",
      [{ ...local, id: "different-file" }],
      "abcd",
    ),
    false,
  );
});
test("CMCC leaves a reported finite share for review and skips it in recovery", async () => {
  const f = fixture();
  f.state.receiptCode = "abcd";
  f.state.expiresAt = "20300101000000";
  await assert.rejects(f.share.create(account, [local], "归档资料"), {
    code: "SHARE_OPTIONS_UNVERIFIED",
    uncertain: true,
  });
  f.state.history = [
    { linkID: "own-link", passwd: "abcd", isOutLinkInvalid: 0, expireTime: f.state.expiresAt },
  ];
  assert.equal(await f.share.find(account, [local]), null);
  assert.equal(f.state.writes, 1);
});
test("CMCC share statistics reads the official own-history counters and preserves missing values", async () => {
  const f = fixture();
  f.state.history = [
    { linkID: "own-link", lkName: "个人分享", ctTime: "20261130140506", passwd: "Ab12", isOutLinkInvalid: 0, expireTime: "", brwTimes: "12", svTimes: 3, dlTimes: 0 },
    { linkID: "old-link", dedicatedName: "旧分享", isOutLinkInvalid: 1, expireTime: "20200101000000" },
  ];
  const result = await f.share.shareStatistics(account, 1);
  assert.equal(result.total, 2);
  assert.equal(result.hasMore, false);
  assert.equal(result.items[0].title, "个人分享");
  assert.equal(result.items[0].url, "https://yun.139.com/shareweb/#/w/i/own-link");
  assert.equal(result.items[0].state, "active");
  assert.equal(result.items[0].createdAt, "2026-11-30T06:05:06.000Z");
  assert.equal(result.items[0].metrics.views.value, 12);
  assert.equal(result.items[0].metrics.saves.value, 3);
  assert.equal(result.items[0].metrics.downloads.value, 0);
  assert.equal(result.items[1].state, "expired");
  assert.equal(result.items[1].metrics.views.value, null);
  assert.equal(result.items[1].metrics.downloads.value, null);
  assert.deepEqual(f.calls, [], "does not visit public links or write to the drive");
});
test("CMCC verifies the public share record even when the general envelope echoes isPasswd=1", async () => {
  const f = fixture();
  f.state.needPassword = true;
  f.state.reportedEncryption = 0;
  f.state.history = [
    { linkID: "own-link", encrypt: 0, passwd: "", isOutLinkInvalid: 0, expireTime: "" },
  ];
  const own = await f.share.find(account, [local]);
  assert.equal(own?.code, "");
  assert.equal(own?.url, "https://yun.139.com/shareweb/#/w/i/own-link");
  assert.equal(await f.share.verify(account, "own-link", [local]), true);

  f.state.reportedEncryption = 1;
  f.state.needPassword = false;
  assert.equal(await f.share.verify(account, "own-link", [local]), false);
  assert.equal(f.state.writes, 0);
});
test("CMCC uses the code returned by general lookup when the create receipt has only an ID", async () => {
  const f = fixture();
  f.state.needPassword = true;
  f.state.generalCode = "Ab12";
  const own = await f.share.create(account, [local], "归档资料");
  assert.equal(own.code, "Ab12");
  assert.equal((await f.share.readCreated(account, own.id))?.code, "Ab12");
  assert.equal(await f.share.verifyCreated(account, own.id, [local], { expiresInDays: 0 }), true);
  assert.equal(f.state.writes, 1);
});
test("CMCC records the returned share ID when no usable autofill code is returned", async () => {
  const f = fixture();
  f.state.needPassword = true;
  let receipt: { id: string; code: string } | undefined;
  await assert.rejects(f.share.create(account, [local], "归档资料", { expiresInDays: 0 }, async (share) => {
    receipt = { id: share.id, code: share.code };
  }), { code: "SHARE_UNVERIFIED", uncertain: true });
  assert.deepEqual(receipt, { id: "own-link", code: "" });
  assert.equal(f.state.writes, 1);
  assert.equal(f.calls.some((call) => call.path.endsWith("getOutLinkInfoV6")), false);
});
test("CMCC lost share write result is uncertain and never automatically repeated", async () => {
  const f = fixture();
  f.state.broken = true;
  await assert.rejects(f.share.create(account, [local], "归档资料"), {
    uncertain: true,
  });
  assert.equal(f.state.writes, 1);
});
