import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

export async function run({ page, windowId }) {
  const account = await page.evaluate(async () => {
    const a = (await window.panxu.invoke("snapshot", {})).accounts.find(
      (a) => a.provider === "xunlei" && a.enabled,
    );
    if (!a || a.capacity?.error) throw Error("迅雷容量未恢复");
    return {
      alias: a.alias,
      capacity: a.capacity.value,
      membership: a.membership?.value,
    };
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("tab", { name: /^迅雷\s*\d+$/ }).click();
  const capacity = page.getByRole("region", {
    name: account.alias + "网盘容量",
  });
  await capacity.waitFor();
  assert.ok((await capacity.innerText()).includes("24.82 GB"));
  assert.ok((await capacity.innerText()).includes("10 GB"));
  await capacity.locator(".capacity-error").waitFor({ state: "hidden" });
  await mkdir("/private/tmp/panxu-thunder-20261130", { recursive: true });
  await page.screenshot({
    path: "/private/tmp/panxu-thunder-20261130/accounts.png",
  });
  console.log(JSON.stringify({ windowId, account, staleErrorHidden: true }));
}
