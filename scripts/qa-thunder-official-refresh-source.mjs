import assert from "node:assert/strict";
import {devConnection} from "./dev-session-client.mjs";
import {refreshThunderPage} from "../desktop/thunder-session-refresh.ts";

/** Reuse only an exact official target this task created earlier. */
export async function run(){
  const targetId=process.env.PANXU_THUNDER_TASK_TARGET;
  assert.match(targetId??"",/^[A-F0-9]{32}$/);
  const c=await devConnection(),version=await fetch(`http://127.0.0.1:${c.cdpPort}/json/version`).then(r=>r.json());
  const socket=new WebSocket(version.webSocketDebuggerUrl),pending=new Map();let serial=0;
  socket.addEventListener("message",event=>{const message=JSON.parse(event.data);if(message.id){const p=pending.get(message.id);pending.delete(message.id);message.error?p?.reject(Error(message.error.message)):p?.resolve(message.result);}});
  await new Promise(r=>socket.addEventListener("open",r,{once:true}));
  const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{const id=++serial;pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});
  try{
    const info=(await send("Target.getTargetInfo",{targetId})).targetInfo;
    assert.equal(new URL(info.url).origin,"https://pan.xunlei.com");
    const sessionId=(await send("Target.attachToTarget",{targetId,flatten:true})).sessionId;
    await refreshThunderPage({isDestroyed:()=>false,webContents:{getURL:()=>info.url,executeJavaScript:async expression=>{
      const r=await send("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true},sessionId);
      if(r.exceptionDetails)throw Error(r.exceptionDetails.text);
      return r.result.value;
    }}});
    console.log(JSON.stringify({phase:"source-sdk-refresh",ok:true,scope:"official read only; source function, not loaded backend acceptance"}));
  }finally{
    console.log(JSON.stringify({phase:"task-official-cleanup",targetId,...await send("Target.closeTarget",{targetId}).catch(()=>({success:false}))}));
    socket.close();
  }
}
