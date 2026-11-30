import { AppError } from "../core/errors";
import { setTimeout as delay } from "node:timers/promises";

interface OfficialWindow {
  isDestroyed(): boolean;
  webContents: {
    getURL(): string;
    executeJavaScript(source: string): Promise<unknown>;
  };
}
/** Run only the official read action. The website handles its own session challenge. */
export async function refreshThunderPage(window: OfficialWindow) {
  const failure = () =>
    new AppError(
      "USER_ACTION_REQUIRED",
      "迅雷官网仍要求登录或安全验证，请打开该账号的原隔离窗口完成后重试。",
    );
  for (let attempt = 0; attempt < 3; attempt++) {
    let allowed = false;
    try {
      allowed =
        !window.isDestroyed() &&
        new URL(window.webContents.getURL()).origin ===
          "https://pan.xunlei.com";
    } catch {}
    if (!allowed) throw failure();
    let result: unknown;
    try {
      result = await window.webContents.executeJavaScript(`(async()=>{
    const deadline=Date.now()+7000;
    while(Date.now()<deadline){
      const store=window.$nuxt?.$store;
      const actions=Object.keys(store?._actions||{}).filter(key=>/(^|\\/)getAbout$/.test(key));
      if(actions.length===1){
        try{await store.dispatch(actions[0],{space:''});return {ok:true};}
        catch{return {ok:false};}
      }
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    return {ok:false};
  })()`);
    } catch (error) {
      if (
        attempt < 2 &&
        error instanceof Error &&
        /context|navigat/i.test(error.message)
      ) {
        await delay(150);
        continue;
      }
      throw failure();
    }
    if (
      !result ||
      typeof result !== "object" ||
      !("ok" in result) ||
      result.ok !== true
    )
      throw failure();
    return;
  }
}
