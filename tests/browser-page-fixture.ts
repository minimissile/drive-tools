import type { BrowserContext } from "playwright-core";
/** Extend small business fixtures with the CDP/page-lifecycle methods, without
 * treating lifecycle probes as business evaluations or remote submissions. */
export function withPageLifecycleFixture(
  context: BrowserContext,
): BrowserContext {
  const c = context as any;
  const ids = new WeakMap<object, string>();
  const pages = new Set<any>();
  const guards = new WeakMap<
    object,
    { touched: boolean; documentId: string; url: string; binding: string }
  >();
  const originalPages = c.pages?.bind(c);
  const decorate = (page: any) => {
    if (ids.has(page)) return page;
    ids.set(page, `fixture-${idsCounter++}`);
    pages.add(page);
    page.isClosed ??= () => false;
    page.context ??= () => c;
    page.addInitScript = async () => {};
    page.exposeFunction = async () => {};
    const frame = page.mainFrame?.() ?? {};
    frame.evaluate = async () => true;
    page.frames = () => [frame];
    page.mainFrame ??= () => frame;
    page.on ??= () => page;
    page.off ??= () => page;
    const evaluate = page.evaluate?.bind(page);
    page.evaluate = async (fn: any, ...args: any[]) =>
      typeof fn === "function" && String(fn).includes("__panxuPageGuard")
        ? { ...guards.get(page), url: page.url() }
        : evaluate?.(fn, ...args);
    return page;
  };
  c.pages = () =>
    [...new Set([...(originalPages?.() ?? []), ...pages])].map(decorate);
  const newPage =
    c.newPage?.bind(c) ??
    (async () => {
      throw new Error("此业务夹具不应新建页面");
    });
  c.newPage = async () => decorate(await newPage());
  c.newCDPSession = async (page: any) => {
    decorate(page);
    const session = {
      on: () => session,
      off: () => session,
      send: async (method: string, params: any = {}) => {
        if (method === "Target.getTargetInfo")
          return { targetInfo: { targetId: ids.get(page) } };
        if (method === "Page.getFrameTree")
          return { frameTree: { frame: { id: "fixture-frame" } } };
        if (method === "Runtime.addBinding")
          guards.set(page, {
            touched: false,
            documentId: ids.get(page)!,
            url: page.url(),
            binding: params.name,
          });
        if (method === "Page.addScriptToEvaluateOnNewDocument")
          return { identifier: "fixture-script" };
        if (method === "Runtime.evaluate")
          return {
            result: { value: { ...guards.get(page), url: page.url() } },
          };
        return {};
      },
      detach: async () => {},
    };
    return session;
  };
  // A user's pre-existing tab is outside each temporary business fixture.
  const list = c.pages;
  c.pages = () => [
    ...list(),
    {
      isClosed: () => false,
      url: () => "about:blank",
      evaluate: async () => false,
    },
  ];
  return context;
}
let idsCounter = 0;
