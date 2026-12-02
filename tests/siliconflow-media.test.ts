import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fixture } from "./helpers";
import { StudioService, studioMediaRequest } from "../core/studio";
import {
  siliconflowMediaPayload,
  siliconflowAssetUrl,
} from "../core/siliconflow-media";
import type { CreativePackage } from "../shared/studio";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF2sAAAAASUVORK5CYII=",
  "base64",
);
const mp4 = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from("ftypisom"),
  Buffer.alloc(12),
]);
const sfImage = "siliconflow:OpenMOSS-Team/MOSS-Image";
const sfVideo = "siliconflow:MiniMaxAI/MiniMax-H3";

async function setup() {
  const f = await fixture();
  const saved = await f.add(true);
  await f.app.queue.execute(saved.jobId);
  await f.app.secrets.set("openrouter", "openrouter-media-key");
  await f.app.secrets.set("siliconflow", "siliconflow-media-key");
  const calls: { url: string; init?: RequestInit; payload: any }[] = [];
  const downloads: { url: string; init?: RequestInit }[] = [];
  const state = {
    sfStatus: "Succeed",
    downloadFails: false,
    sfMalformed: false,
  };
  const request = async (
    url: string,
    init?: RequestInit,
  ): Promise<Record<string, any>> => {
    const payload = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, init, payload });
    if (url.startsWith("https://api.siliconflow.cn/")) {
      assert.equal(
        new Headers(init?.headers).get("Authorization"),
        "Bearer siliconflow-media-key",
      );
      if (url.includes("sub_type=text-to-image"))
        return {
          data: [
            { id: "OpenMOSS-Team/MOSS-Image" },
            { id: "Qwen/Qwen-Image" },
            { id: "Kwai-Kolors/Kolors" },
            { id: "unknown/image" },
          ],
        };
      if (url.includes("sub_type=text-to-video"))
        return {
          data: [
            { id: "MiniMaxAI/MiniMax-H3" },
            { id: "Wan-AI/Wan2.2-T2V-A14B" },
          ],
        };
      if (url.endsWith("/images/generations"))
        return {
          images: state.sfMalformed
            ? []
            : [{ url: "https://media.example.com/image.png" }],
          usage: { cost: 999 },
        };
      if (url.endsWith("/video/submit")) return { requestId: "sf-video-id" };
      if (url.endsWith("/video/status"))
        return {
          status: state.sfStatus,
          reason: "远端拒绝",
          results: { videos: [{ url: "https://media.example.com/video.mp4" }] },
        };
    }
    if (url.endsWith("/images/models"))
      return {
        data: [
          {
            id: "qa/image",
            supported_parameters: { aspect_ratio: { values: ["3:4"] } },
          },
        ],
      };
    if (url.endsWith("/videos/models"))
      return {
        data: [
          {
            id: "qa/video",
            supported_aspect_ratios: ["3:4"],
            supported_durations: [8],
            supported_resolutions: ["720p"],
          },
        ],
      };
    if (url.endsWith("/endpoints"))
      return {
        endpoints: [
          {
            pricing: [
              { billable: "output_image", unit: "image", cost_usd: 0.02 },
            ],
          },
        ],
      };
    assert.equal(
      new Headers(init?.headers).get("Authorization"),
      "Bearer openrouter-media-key",
    );
    if (url.endsWith("/images"))
      return {
        data: [{ b64_json: png.toString("base64") }],
        usage: { cost: 0.02 },
      };
    if (url.endsWith("/videos"))
      return { id: "or-video-id", status: "pending" };
    if (url.endsWith("/videos/or-video-id"))
      return { status: "completed", usage: { cost: 0.3 } };
    throw new Error(`Unexpected media request ${url}`);
  };
  const fetchBinary: typeof fetch = async (input, init) => {
    const url = String(input);
    downloads.push({ url, init });
    if (state.downloadFails) throw new Error("download interrupted");
    if (url.startsWith("https://media.example.com/"))
      assert.equal(new Headers(init?.headers).get("Authorization"), null);
    else
      assert.equal(
        new Headers(init?.headers).get("Authorization"),
        "Bearer openrouter-media-key",
      );
    assert.equal(init?.redirect, "error");
    return new Response(new Uint8Array(url.includes("image") ? png : mp4));
  };
  const service = () =>
    new StudioService(
      f.app.repo,
      f.app.secrets,
      f.app.ai,
      f.dir,
      async (bytes) => bytes,
      () => {},
      request,
      fetchBinary,
    );
  const studio = service();
  const create = (format: CreativePackage["format"] = "image") =>
    studio.create({
      copyId: saved.copyId,
      platform: "xiaohongshu",
      mode: "template",
      format,
      aspectRatio: "3:4",
    });
  const clearThrottle = (id: string) =>
    f.app.db.run(
      "UPDATE studio_jobs SET data=json_set(data,'$.checkedAt',NULL) WHERE id=?",
      id,
    );
  return {
    ...f,
    studio,
    create,
    service,
    calls,
    downloads,
    state,
    clearThrottle,
  };
}

test("media catalogs refresh by provider, retain both catalogs and expose only implemented SiliconFlow capabilities", async () => {
  const f = await setup();
  try {
    await f.studio.models();
    const combined = await f.studio.models("siliconflow");
    assert.deepEqual(
      combined.map((m) => m.id).sort(),
      [
        "qa/image",
        "qa/video",
        sfImage,
        "siliconflow:Qwen/Qwen-Image",
        "siliconflow:Kwai-Kolors/Kolors",
        sfVideo,
      ].sort(),
    );
    const sf = combined.find((m) => m.id === sfImage)!;
    assert.equal(sf.currency, "CNY");
    assert.equal(sf.serviceProvider, "siliconflow");
    assert.deepEqual(sf.priceLines, []);
    assert.match(sf.pricing, /人民币.*预留/);
    assert.equal(sf.reference, false);
    const refreshed = await f.studio.models();
    assert.equal(
      refreshed.filter((m) => m.serviceProvider === "siliconflow").length,
      4,
    );
    assert.equal(f.calls.filter((c) => c.init?.method === "POST").length, 0);
  } finally {
    await f.cleanup();
  }
});

test("SiliconFlow image uses its own key, raw model ID, explicit CNY reserve and immediately saves downloaded bytes", async () => {
  const f = await setup();
  try {
    await f.studio.models("siliconflow");
    f.app.db.setSetting("dailyAiBudgetMicros", 0);
    f.app.db.setSetting("dailySiliconflowBudgetMicros", 500_000);
    const draft = await f.create();
    const job = await f.studio.submit({
      draftId: draft.id,
      kind: "image",
      model: sfImage,
      reserveMicros: 200_000,
    });
    assert.equal(job.status, "completed");
    assert.equal(job.serviceProvider, "siliconflow");
    assert.equal(job.currency, "CNY");
    assert.equal(job.model, sfImage);
    assert.equal(job.costMicros, null);
    assert.deepEqual(
      await readFile(await f.studio.assetPath(`${job.asset}.png`)),
      png,
    );
    const payload = f.calls.find((c) =>
      c.url.endsWith("/images/generations"),
    )!.payload;
    assert.equal(payload.model, "OpenMOSS-Team/MOSS-Image");
    assert.equal(payload.image_size, "896x1152");
    assert.equal(payload.batch_size, undefined);
    assert.equal(payload.n, undefined);
    assert.equal(payload.aspect_ratio, undefined);
    const call = f.app.db.get<any>(
      "SELECT endpoint,status,estimated_micros,reserved_micros,confirmed_micros,message FROM api_calls WHERE id=?",
      job.callId,
    )!;
    assert.equal(call.endpoint, "siliconflow");
    assert.equal(call.status, "success");
    assert.equal(call.reserved_micros, 200_000);
    assert.equal(call.confirmed_micros, null);
    assert.match(call.message, /人民币预留/);
    assert.equal(f.downloads.length, 1);
  } finally {
    await f.cleanup();
  }
});

test("SiliconFlow media cannot use an OpenRouter credential or budget, and unknown-price automatic article images stop before submission", async () => {
  const f = await setup();
  try {
    await f.studio.models("siliconflow");
    const draft = await f.create();
    await f.app.secrets.set("siliconflow", "");
    await assert.rejects(
      f.studio.submit({
        draftId: draft.id,
        kind: "image",
        model: sfImage,
        reserveMicros: 200_000,
      }),
      { code: "API_KEY_REQUIRED" },
    );
    await f.app.secrets.set("siliconflow", "siliconflow-media-key");
    f.app.db.setSetting("dailySiliconflowBudgetMicros", 100_000);
    f.app.db.setSetting("dailyAiBudgetMicros", 99_000_000);
    await assert.rejects(
      f.studio.submit({
        draftId: draft.id,
        kind: "image",
        model: sfImage,
        reserveMicros: 200_000,
      }),
      { code: "AI_BUDGET_EXCEEDED" },
    );
    await assert.rejects(
      f.studio.generateThemeImage("专题插画", undefined, sfImage),
      { code: "MEDIA_RESERVE_REQUIRED" },
    );
    assert.equal(f.calls.filter((c) => c.init?.method === "POST").length, 0);
    assert.equal(f.studio.jobs(draft.id).length, 0);
  } finally {
    await f.cleanup();
  }
});

test("SiliconFlow async video retains provider across default changes and restart; changed key blocks polling and download retry never resubmits", async () => {
  const f = await setup();
  try {
    await f.studio.models("siliconflow");
    const draft = await f.create("video");
    const submitted = await f.studio.submit({
      draftId: draft.id,
      kind: "video",
      model: sfVideo,
      reserveMicros: 500_000,
      duration: 7,
      resolution: "768p",
    });
    assert.equal(submitted.status, "pending");
    assert.equal(submitted.remoteId, "sf-video-id");
    const payload = f.calls.find((c) =>
      c.url.endsWith("/video/submit"),
    )!.payload;
    assert.deepEqual(payload, {
      model: "MiniMaxAI/MiniMax-H3",
      prompt: submitted.prompt,
      duration: 7,
      resolution: "768p",
      ratio: "3:4",
    });
    f.app.db.setSetting("aiModels", { video: "qa/video" });
    const restarted = f.service();
    await f.app.secrets.set("siliconflow", "changed-siliconflow-key");
    await assert.rejects(restarted.poll(submitted.id), {
      code: "MEDIA_KEY_CHANGED",
    });
    await f.app.secrets.set("siliconflow", "siliconflow-media-key");
    f.state.sfStatus = "InProgress";
    assert.equal((await restarted.poll(submitted.id)).status, "in_progress");
    f.clearThrottle(submitted.id);
    f.state.sfStatus = "Succeed";
    f.state.downloadFails = true;
    assert.equal(
      (await restarted.poll(submitted.id)).status,
      "download_failed",
    );
    f.clearThrottle(submitted.id);
    f.state.downloadFails = false;
    const completed = await restarted.poll(submitted.id);
    assert.equal(completed.status, "completed");
    assert.equal(completed.costMicros, null);
    assert.deepEqual(
      await readFile(await restarted.assetPath(`${completed.asset}.mp4`)),
      mp4,
    );
    assert.equal(
      f.calls.filter((c) => c.url.endsWith("/video/submit")).length,
      1,
    );
    assert.deepEqual(
      f.calls.filter((c) => c.url.endsWith("/video/status")).at(-1)?.payload,
      { requestId: "sf-video-id" },
    );
  } finally {
    await f.cleanup();
  }
});

test("legacy OpenRouter media jobs without provider metadata keep their original authenticated route and USD billing", async () => {
  const f = await setup();
  try {
    await f.studio.models();
    const draft = await f.create("video");
    const job = await f.studio.submit({
      draftId: draft.id,
      kind: "video",
      model: "qa/video",
      reserveMicros: 500_000,
    });
    f.app.db.run(
      "UPDATE studio_jobs SET data=json_remove(data,'$.serviceProvider','$.currency') WHERE id=?",
      job.id,
    );
    f.app.db.setSetting("aiModels", { video: sfVideo });
    const completed = await f.service().poll(job.id);
    assert.equal(completed.status, "completed");
    assert.equal(completed.costMicros, 300_000);
    assert.equal(
      f.downloads[0].url,
      "https://openrouter.ai/api/v1/videos/or-video-id/content?index=0",
    );
    assert.equal(
      f.app.db.get<any>(
        "SELECT endpoint FROM api_calls WHERE id=?",
        job.callId,
      )!.endpoint,
      "openrouter",
    );
  } finally {
    await f.cleanup();
  }
});

test("SiliconFlow media payloads reject unimplemented models and protect credential-free CDN downloads", () => {
  assert.throws(
    () =>
      siliconflowMediaPayload("image", {
        model: "siliconflow:unknown/model",
        aspect_ratio: "3:4",
      }),
    { code: "MEDIA_CAPABILITY_MISMATCH" },
  );
  assert.throws(
    () =>
      siliconflowMediaPayload("image", { model: sfImage, aspect_ratio: "4:5" }),
    { code: "MEDIA_CAPABILITY_MISMATCH" },
  );
  assert.throws(
    () =>
      siliconflowMediaPayload("video", {
        model: sfVideo,
        aspect_ratio: "3:4",
        duration: 7,
        resolution: "1080p",
      }),
    { code: "MEDIA_CAPABILITY_MISMATCH" },
  );
  for (const url of [
    "http://media.example.com/a.png",
    "https://127.0.0.1/a.png",
    "https://localhost/a.png",
    "https://user:password@media.example.com/a.png",
  ])
    assert.throws(() => siliconflowAssetUrl(url), {
      code: "MEDIA_OUTPUT_INVALID",
    });
});

test("desktop media transport receives only supported provider API targets, not result CDN downloads", async () => {
  const seen: string[] = [];
  const request = studioMediaRequest(async (url) => {
    seen.push(String(url));
    return Response.json({ data: [] });
  });
  await request("https://api.siliconflow.cn/v1/models?sub_type=text-to-image");
  await request("https://api.siliconflow.cn/v1/video/status", {
    method: "POST",
    body: JSON.stringify({ requestId: "sf-id" }),
  });
  assert.deepEqual(seen, [
    "https://api.siliconflow.cn/v1/models?sub_type=text-to-image",
    "https://api.siliconflow.cn/v1/video/status",
  ]);
});
