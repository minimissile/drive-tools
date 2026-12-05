import { createHash } from "node:crypto";
import { z } from "zod";
import type { SecretStore } from "./secrets";

export const baiduMarketingHosts = [
  "fengchao.baidu.com",
  "cdp.baidu.com",
] as const;
type Host = (typeof baiduMarketingHosts)[number];
const uid = z.string().regex(/^[1-9]\d{0,19}$/);
const headerValue = z
  .string()
  .max(8192)
  .regex(/^[\x20-\x7e]*$/);
const headers = z.object({
  ds: headerValue.optional(),
  tk: headerValue.optional(),
});
const cookie = z.object({
  name: z
    .string()
    .regex(/^(?:CPTK_(?:3|590)|CPID_(?:3|590)|__cas__(?:st|id)__(?:3|590))$/),
  value: headerValue,
  domain: z.enum([
    "baidu.com",
    ".baidu.com",
    "fengchao.baidu.com",
    ".fengchao.baidu.com",
    "cdp.baidu.com",
    ".cdp.baidu.com",
  ]),
  path: z.string().max(2048).startsWith("/"),
  secure: z.boolean(),
  httpOnly: z.boolean(),
  hostOnly: z.boolean().optional(),
  expirationDate: z.number().finite().optional(),
  sameSite: z
    .enum(["unspecified", "no_restriction", "lax", "strict"])
    .optional(),
});
export type BaiduMarketingCookie = z.infer<typeof cookie>;
const record = z.object({
  version: z.literal(1),
  uid: uid.nullable(),
  owner: uid.optional(),
  headers,
  industryHeaders: headers,
  cookies: z.array(cookie).max(40),
  invalidSignature: z.string().length(64).optional(),
});
type SavedCredentials = z.infer<typeof record>;
type CookiePort = {
  get(filter: { url: string }): Promise<unknown[]>;
  set(
    value: Omit<BaiduMarketingCookie, "hostOnly" | "domain"> & {
      domain?: string;
      url: string;
    },
  ): Promise<void>;
  flushStore(): Promise<void>;
};
const usable = (c: BaiduMarketingCookie) =>
  c.expirationDate === undefined || c.expirationDate > Date.now() / 1000;
const tokenFor = (cookies: BaiduMarketingCookie[], host: Host) =>
  cookies.find(
    (c) =>
      usable(c) &&
      (host === "cdp.baidu.com" ? c.name === "CPTK_590" : c.name === "CPTK_3"),
  )?.value ||
  (host === "fengchao.baidu.com"
    ? cookies.find((c) => usable(c) && c.name === "__cas__st__3")?.value
    : undefined);
const ownerFor = (cookies: BaiduMarketingCookie[]) =>
  cookies.find((c) => usable(c) && c.name === "CPID_3")?.value ||
  cookies.find((c) => usable(c) && c.name === "__cas__id__3")?.value;
const signedOut = (value: string | undefined) => !value || value === "NLI";

/** Encrypted, account/profile-scoped API credentials. No browser or external request is opened here. */
export class BaiduMarketingCredentials {
  private state: SavedCredentials;
  private loaded?: Promise<void>;
  private writes: Promise<void> = Promise.resolve();
  private lastSaved = "";
  private suppressRestore = false;
  constructor(
    private store: () => Pick<SecretStore, "get" | "set" | "remove">,
    private key: string,
    private cookies: CookiePort,
    accountUid: string | null,
  ) {
    this.state = {
      version: 1,
      uid: accountUid,
      headers: {},
      industryHeaders: {},
      cookies: [],
    };
  }
  private async liveCookies() {
    const values = await Promise.all(
      baiduMarketingHosts.map((host) =>
        this.cookies.get({ url: `https://${host}/` }),
      ),
    );
    return [
      ...new Map(
        values.flat().flatMap((value) => {
          const parsed = cookie.safeParse(value);
          return parsed.success
            ? [
                [
                  `${parsed.data.domain}\0${parsed.data.path}\0${parsed.data.name}`,
                  parsed.data,
                ] as const,
              ]
            : [];
        }),
      ).values(),
    ];
  }
  private async ready() {
    if (!this.loaded)
      this.loaded = this.restore().catch((error) => {
        this.loaded = undefined;
        throw error;
      });
    await this.loaded;
  }
  private async restore() {
    const raw = await this.store().get(this.key);
    if (!raw) return;
    let saved: SavedCredentials;
    try {
      saved = record.parse(JSON.parse(raw));
    } catch {
      return;
    }
    this.state.uid = saved.uid ?? this.state.uid;
    const live = await this.liveCookies();
    const liveOwner = ownerFor(live);
    // A newly logged-in identity takes precedence over the saved profile. Never combine two accounts.
    if (liveOwner && saved.owner && liveOwner !== saved.owner) {
      this.state.uid = liveOwner;
      this.state.owner = liveOwner;
      return;
    }
    if (
      live.some(
        (c) => ["CPTK_3", "__cas__st__3"].includes(c.name) && c.value === "NLI",
      )
    )
      return;
    this.state = {
      ...saved,
      headers: { ...saved.headers, ...this.state.headers },
      industryHeaders: {
        ...saved.industryHeaders,
        ...this.state.industryHeaders,
      },
      uid: saved.uid ?? this.state.uid,
    };
    for (const c of saved.cookies.filter(usable)) {
      if (this.suppressRestore) break;
      const host = c.name.endsWith("590")
        ? "cdp.baidu.com"
        : "fengchao.baidu.com";
      if (
        live.some((item) => item.name === c.name) ||
        !signedOut(tokenFor(live, host))
      )
        continue;
      const { hostOnly, domain: savedDomain, ...value } = c;
      const domain = c.domain.replace(/^\./, "");
      await this.cookies.set({
        ...value,
        ...(hostOnly ? {} : { domain: savedDomain }),
        url: `https://${domain}${c.path}`,
      });
    }
    await this.cookies.flushStore();
  }
  private save() {
    const value = JSON.stringify(this.state);
    if (value === this.lastSaved) return this.writes;
    this.lastSaved = value;
    const write = this.writes
      .catch(() => {})
      .then(() => this.store().set(this.key, value));
    this.writes = write;
    return write.catch((error) => {
      if (this.lastSaved === value) this.lastSaved = "";
      throw error;
    });
  }
  async capture(
    host: Host,
    input: { uid?: string; headers?: Record<string, string> },
  ) {
    await this.ready();
    if (input.uid && uid.safeParse(input.uid).success)
      this.state.uid = input.uid;
    const destination =
      host === "cdp.baidu.com"
        ? this.state.industryHeaders
        : this.state.headers;
    for (const [name, value] of Object.entries(input.headers ?? {}))
      if (
        ["ds", "tk"].includes(name.toLowerCase()) &&
        headerValue.safeParse(value).success
      )
        destination[name.toLowerCase() as "ds" | "tk"] = value;
    await this.read();
  }
  async read() {
    await this.ready();
    const cookies = await this.liveCookies(),
      owner = ownerFor(cookies);
    if (owner && uid.safeParse(owner).success) {
      if (this.state.owner && owner !== this.state.owner) {
        this.state.uid = owner;
        this.state.headers = {};
        this.state.industryHeaders = {};
      }
      this.state.owner = owner;
      this.state.uid ??= owner;
    }
    this.state.cookies = cookies;
    const token = tokenFor(cookies, "fengchao.baidu.com");
    const signature = createHash("sha256")
      .update(`${token ?? ""}\0${this.state.uid ?? ""}`)
      .digest("hex");
    // Persist only product authentication data, never arbitrary request headers or analytics cookies.
    if (this.state.uid) await this.save();
    return {
      token: signedOut(token) ? undefined : token,
      uid: this.state.uid,
      industryToken: tokenFor(cookies, "cdp.baidu.com"),
      headers: { ...this.state.headers },
      industryHeaders: { ...this.state.industryHeaders },
      signature,
      invalid: this.state.invalidSignature === signature,
    };
  }
  async invalidate() {
    const auth = await this.read();
    this.state.invalidSignature = auth.signature;
    await this.save();
  }
  async cookieChanged(value: unknown, removed: boolean, cause: string) {
    const parsed = cookie.safeParse(value);
    if (
      !parsed.success ||
      (removed && ["overwrite", "expired-overwrite"].includes(cause))
    )
      return;
    if (
      /^(?:CPTK_|__cas__st__)/.test(parsed.data.name) &&
      (removed || parsed.data.value === "NLI")
    )
      this.suppressRestore = true;
    // Persist rotations and explicit logout too, so an older saved token cannot reappear on restart.
    await this.read();
  }
  async clear() {
    await this.ready();
    await this.writes.catch(() => {});
    this.store().remove(this.key);
    this.state = {
      version: 1,
      uid: null,
      headers: {},
      industryHeaders: {},
      cookies: [],
    };
    this.lastSaved = "";
  }
}
