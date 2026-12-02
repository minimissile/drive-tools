import type { Page, Request } from "playwright-core";
import { tiebaCurrentUser } from "./identity";
import type { TiebaAutocarePageSnapshot } from "./autocare-page";
import {
  officialTiebaImage,
  tiebaReceiptLinkLabel,
  tiebaReceiptLinkTarget,
  type TiebaTopicPageSnapshot,
} from "./topic-page";
import { tiebaObjectId, tiebaThreadIdFromUrl } from "./participation-page";

const object = (v: unknown): Record<string, any> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, any>)
    : {};
const number = (v: unknown) =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
const flag = (v: unknown) =>
  v === 1 || v === true ? true : v === 0 || v === false ? false : null;
export function tiebaModernViewer(value: unknown) {
  const data = object(value),
    user = object(data.user);
  const viewer = tiebaCurrentUser({ ...user, open_uid: undefined });
  return data.error_code === 0 && [1, true, "1"].includes(user.is_login)
    ? viewer
    : null;
}
/** Only the current viewer and forum from the page's own successful response. Never retain tokens/posts. */
export function tiebaModernForum(value: unknown) {
  const data = object(value),
    forum = object(data.forum);
  const viewer = tiebaModernViewer(data);
  const fid = number(forum.id),
    sign = object(object(forum.sign_in_info).user_info);
  if (
    data.error_code !== 0 ||
    !viewer ||
    !fid ||
    typeof forum.name !== "string" ||
    !forum.name.trim() ||
    forum.name.length > 100
  )
    return null;
  if (sign.user_id != null && String(sign.user_id) !== viewer.uid) return null;
  return {
    viewer,
    forum: { id: String(fid), name: forum.name },
    signed: flag(sign.is_sign_in),
    followed: flag(forum.is_like),
    level: number(forum.user_level ?? forum.level_id),
    experience: number(forum.cur_score),
    memberCount: number(forum.member_num),
    postCount: number(forum.post_num),
    threadCount: number(forum.thread_num),
  };
}
type ModernForum = NonNullable<ReturnType<typeof tiebaModernForum>>;
export function tiebaModernThread(value: unknown) {
  const data = object(value);
  const user = object(data.user);
  const viewer =
    data.error_code === 0
      ? tiebaCurrentUser({ ...user, open_uid: undefined })
      : null;
  const forum = object(data.forum);
  const thread = object(data.thread);
  const floor = object(data.first_floor);
  const tid = tiebaObjectId(thread.id);
  const pid = tiebaObjectId(floor.id);
  const uid = tiebaObjectId(floor.author_id);
  if (
    !viewer ||
    !tiebaObjectId(forum.id) ||
    typeof forum.name !== "string" ||
    !tid ||
    !pid ||
    !uid ||
    tiebaObjectId(thread.post_id) !== pid ||
    tiebaObjectId(object(thread.author).id ?? object(thread.author).user_id) !==
      uid ||
    floor.floor !== 1 ||
    !Array.isArray(floor.content) ||
    typeof thread.title !== "string"
  )
    return null;
  const replies = Array.isArray(data.post_list) ? data.post_list : [];
  const seen = new Set([pid]);
  const topicPosts = [tiebaModernPost(floor, 1, pid, uid)];
  for (const value of replies) {
    const reply = object(value);
    const replyId = tiebaObjectId(reply.id);
    const author = tiebaObjectId(reply.author_id);
    const floorNumber = number(reply.floor);
    if (
      !replyId ||
      !author ||
      !floorNumber ||
      floorNumber < 2 ||
      seen.has(replyId) ||
      !Array.isArray(reply.content)
    )
      continue;
    seen.add(replyId);
    topicPosts.push(tiebaModernPost(reply, floorNumber, replyId, author));
  }
  return {
    viewer: { id: viewer.uid, is_login: 1 },
    forum: { id: String(forum.id), name: forum.name },
    thread: { id: tid },
    title: thread.title,
    sort: number(data.sort_type),
    topicPosts,
  };
}

function tiebaModernPost(
  floor: Record<string, unknown>,
  floorNumber: number,
  pid: string,
  uid: string,
): TiebaTopicPageSnapshot["topicPosts"][number] {
  let text = "";
  let linkText = "";
  const links: { text: string; href: string }[] = [];
  const replacedLinkHrefs: string[] = [];
  const images: string[] = [];
  let truncated = flag(floor.is_fold) === true;
  for (const part of Array.isArray(floor.content) ? floor.content : []) {
    const block = object(part);
    if (block.type === 0 && typeof block.text === "string") {
      text += block.text;
      linkText += block.text;
    } else if (
      block.type === 1 &&
      typeof block.text === "string" &&
      typeof block.link === "string"
    ) {
      const label = block.text.trim();
      const target = tiebaReceiptLinkLabel(label)
        ? tiebaReceiptLinkTarget(block.link)
        : null;
      links.push({ text: label, href: block.link });
      text += block.text;
      if (target) replacedLinkHrefs.push(target);
      linkText += target ?? block.text;
    } else if (block.type === 3) {
      const url =
        block.origin_src ?? block.big_cdn_src ?? block.cdn_src ?? block.src;
      if (typeof url === "string" && officialTiebaImage(url)) images.push(url);
      else truncated = true;
    } else {
      truncated = true;
    }
  }
  return {
    data: {
      author: { user_id: uid },
      content: { post_no: floorNumber, post_id: pid },
    },
    createdAt: String(floor.time ?? ""),
    text: text.trim(),
    linkText: linkText.trim(),
    links,
    replacedLinkHrefs,
    images,
    truncated,
  };
}
type ModernThread = NonNullable<ReturnType<typeof tiebaModernThread>>;
type ViewerRead = { path: string; body: number[] | null; contentType: string | null };
const captures = new WeakMap<
  Page,
  {
    read(): ModernForum | null;
    viewer(): ReturnType<typeof tiebaModernViewer>;
    wait(): Promise<ModernForum | null>;
    thread(): ModernThread | null;
    waitThread(): Promise<ModernThread | null>;
    observedNavigation(): boolean;
    readCurrentViewer(): Promise<ReturnType<typeof tiebaModernViewer>>;
  }
>();
export function captureTiebaModernPage(page: Page) {
  const existing = captures.get(page);
  if (existing) return existing;
  let epoch = 0,
    current: ModernForum | null = null;
  let viewer: ReturnType<typeof tiebaModernViewer> = null;
  let thread: ModernThread | null = null;
  let viewerRead: ViewerRead | null = null;
  const requests = new WeakMap<Request, number>();
  let resolve: ((v: ModernForum | null) => void) | undefined;
  let resolveThread: ((v: ModernThread | null) => void) | undefined;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      epoch++;
      current = null;
      viewer = null;
      thread = null;
      viewerRead = null;
      resolveThread?.(null);
      resolve?.(null);
      resolve = undefined;
    }
    requests.set(request, epoch);
  });
  page.on("response", async (response) => {
    const request = response.request();
    const url = new URL(response.url()),
      generation = requests.get(request);
    if (
      url.origin !== "https://tieba.baidu.com" ||
      !["/c/f/frs/page_pc", "/c/f/pb/page_pc"].includes(url.pathname) ||
      !response.ok()
    )
      return;
    try {
      const data = await response.json();
      if (generation !== epoch) return;
      if (
        request.frame() === page.mainFrame() && request.method() === "POST" &&
        request.redirectedFrom() === null && tiebaModernViewer(data)
      ) {
        const body = request.postDataBuffer();
        if (!body || body.byteLength <= 32000) {
          viewerRead = {
            path: url.pathname + url.search,
            body: body && [...body],
            contentType: request.headers()["content-type"] ?? null,
          };
        }
      }
      if (url.pathname === "/c/f/pb/page_pc") {
        if (response.request().frame() !== page.mainFrame()) return;
        const parsed = tiebaModernThread(data);
        if (parsed?.thread.id !== tiebaThreadIdFromUrl(page.url())) return;
        thread = parsed;
        resolveThread?.(thread);
        return;
      }
      const identity = tiebaModernViewer(data);
      const parsed = tiebaModernForum(data);
      if (generation !== epoch || !identity) return;
      viewer = identity;
      current = parsed;
      resolve?.(parsed);
      resolve = undefined;
    } catch {
      /* Unrecognized responses remain unknown. */
    }
  });
  const capture = {
    read: () => current,
    viewer: () => viewer,
    thread: () => thread,
    observedNavigation: () => epoch > 0,
    readCurrentViewer: async (): Promise<ReturnType<typeof tiebaModernViewer>> => {
      if (!viewerRead && epoch > 0) {
        if (tiebaThreadIdFromUrl(page.url())) await capture.waitThread();
        else await capture.wait();
      }
      const read = viewerRead;
      if (!read) return null;
      const currentEpoch = epoch;
      // Replay only the official document's own read request, with this tab's
      // current session. Cached viewer data cannot establish the current UID.
      const data = await page.evaluate(async ({ path, body, contentType }) => {
        if (location.origin !== "https://tieba.baidu.com") return null;
        const response = await fetch(path, {
          method: "POST",
          credentials: "same-origin",
          redirect: "error",
          cache: "no-store",
          body: body ? Uint8Array.from(body) : null,
          headers: contentType ? { "Content-Type": contentType } : {},
          signal: AbortSignal.timeout(10000),
        });
        return response.ok ? response.json() : null;
      }, read).catch(() => null);
      return currentEpoch === epoch ? tiebaModernViewer(data) : null;
    },
    waitThread: () =>
      thread
        ? Promise.resolve(thread)
        : new Promise<ModernThread | null>((done) => {
            const timer = setTimeout(() => {
              if (resolveThread === receive) resolveThread = undefined;
              done(null);
            }, 6000);
            const receive = (value: ModernThread | null) => {
              clearTimeout(timer);
              if (resolveThread === receive) resolveThread = undefined;
              done(value);
            };
            resolveThread = receive;
          }),
    wait: async () =>
      current || viewer
        ? current
        : await new Promise<ModernForum | null>((done) => {
            const timer = setTimeout(() => {
              if (resolve === receive) resolve = undefined;
              done(null);
            }, 10000);
            const receive = (value: ModernForum | null) => {
              clearTimeout(timer);
              done(value);
            };
            resolve = receive;
          }),
  };
  captures.set(page, capture);
  return capture;
}
export async function modernTiebaSnapshot(
  page: Page,
  legacy: TiebaAutocarePageSnapshot,
): Promise<TiebaAutocarePageSnapshot> {
  const capture = captures.get(page);
  const modern =
    capture?.read() ??
    (!legacy.forum && new URL(legacy.url).pathname === "/f"
      ? await capture?.wait()
      : null);
  if (!modern) return legacy;
  const location = new URL(legacy.url);
  if (
    location.origin !== "https://tieba.baidu.com" ||
    !/^\/f\/?$/.test(location.pathname) ||
    location.searchParams.get("kw")?.toLowerCase() !==
      modern.forum.name.toLowerCase()
  )
    return legacy;
  const controls = await page.evaluate<{
    signCount: number;
    signText: string;
    signDisabled: boolean;
    followCount: number;
    followText: string;
    followClasses: string;
  }>(String.raw`(() => {
    const visible = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const sign = [...document.querySelectorAll('.operate-btn.follow-sign')].filter(visible);
    const follow = [...document.querySelectorAll('.bar-info .follow-btn')].filter(visible);
    const text = e => e?.textContent?.trim() ?? '';
    return {signCount:sign.length,signText:text(sign[0]),signDisabled:!!sign[0]?.matches('[aria-disabled="true"], [disabled], .button-wrapper--disabled'),followCount:follow.length,followText:text(follow[0]),followClasses:follow[0]?.getAttribute('class') ?? ''};
  })()`);
  const signed = modern.signed === true || controls.signText === "已签到";
  return {
    ...legacy,
    modern: true,
    viewer: {
      id: modern.viewer.uid,
      is_login: 1,
      name_show: modern.viewer.nickname,
    },
    forum: modern.forum,
    heading: modern.forum.name,
    levelText: modern.level === null ? "" : `Lv.${modern.level}`,
    experienceText: modern.experience === null ? "" : String(modern.experience),
    memberText: modern.memberCount === null ? "" : String(modern.memberCount),
    postText: modern.postCount === null ? "" : String(modern.postCount),
    footerText:
      modern.threadCount === null ? "" : `主题数${modern.threadCount}`,
    signed,
    signButtons:
      !signed && controls.signText === "签到" ? controls.signCount : 0,
    signButtonText: controls.signText,
    signButtonTitle: controls.signText,
    signButtonHref: null,
    signDisabled: controls.signDisabled,
    followButtonCount:
      controls.followText === "关注" ? controls.followCount : 0,
    followButtonText: controls.followText,
    followButtonHref: null,
    followButtonClasses: controls.followClasses,
  };
}
