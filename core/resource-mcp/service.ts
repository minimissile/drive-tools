import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type {
  ResourceMcpSettings,
  ResourceMcpStatus,
} from "../../shared/resource-mcp";
import { AppError } from "../errors";
import type { Repository } from "../repository";
import type { SecretStore } from "../secrets";
import { createResourceMcpTools } from "./tools";

const host = "127.0.0.1";
const endpoint = "/mcp";
const settingsKey = "resourceMcp";
const tokenKey = "resourceMcp:token";
const defaults: ResourceMcpSettings = {
  enabled: false,
  includeShareLinks: false,
};
function bearerMatches(header: string | undefined, token: string) {
  const match = /^Bearer +([A-Za-z0-9_-]+)$/i.exec(header ?? "");
  if (!match) return false;
  const value = Buffer.from(match[1]);
  const expected = Buffer.from(token);
  return value.length === expected.length && timingSafeEqual(value, expected);
}

function rpcError(
  response: ServerResponse,
  status: number,
  code: number,
  message: string,
) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(
    JSON.stringify({ jsonrpc: "2.0", id: null, error: { code, message } }),
  );
}

export class ResourceMcp {
  private listener: Server | null = null;
  private token: string | null = null;
  private error: string | null = null;
  private closed = false;
  private transition: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly repo: Repository,
    private readonly secrets: SecretStore,
    private readonly dataPath: string,
    private readonly changed: () => void,
    private readonly port = 18770,
  ) {}

  private settings() {
    return this.repo.db.setting(settingsKey, defaults);
  }

  status(): ResourceMcpStatus {
    const address = this.listener?.address();
    return {
      ...this.settings(),
      url:
        address && typeof address !== "string"
          ? `http://${host}:${address.port}${endpoint}`
          : null,
      error: this.error,
    };
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.transition.then(() => {
      if (this.closed) throw new AppError("MCP_CLOSED", "资源库 MCP 已关闭。");
      return operation();
    });
    this.transition = next.catch(() => {});
    return next;
  }

  start() {
    return this.serialize(async () => {
      if (!this.settings().enabled) return;
      await this.listen();
      if (!this.closed) this.changed();
    });
  }

  configure(patch: Partial<ResourceMcpSettings>) {
    return this.serialize(async () => {
      const settings = { ...this.settings(), ...patch };
      this.repo.db.setSetting(settingsKey, settings);
      if (settings.enabled) await this.listen();
      else this.stopListener();
      if (!this.closed) this.changed();
      return this.status();
    });
  }

  copyToken(copy: (token: string) => Promise<void>) {
    return this.serialize(async () => {
      if (!this.listener || !this.token)
        throw new AppError("MCP_NOT_RUNNING", "请先启动资源库 MCP。");
      await copy(this.token);
      return true as const;
    });
  }

  rotateToken() {
    return this.serialize(async () => {
      if (!this.settings().enabled)
        throw new AppError("MCP_NOT_ENABLED", "请先开启资源库 MCP。");
      const token = randomBytes(32).toString("base64url");
      const save = await this.secrets.prepareSet(tokenKey, token);
      if (this.closed) throw new AppError("MCP_CLOSED", "资源库 MCP 已关闭。");
      save();
      this.token = token;
      this.listener?.closeAllConnections();
      await this.listen();
      if (!this.closed) this.changed();
      return this.status();
    });
  }

  private async listen() {
    if (this.listener || this.closed) return;
    let listener: Server | undefined;
    try {
      let token = this.token ?? (await this.secrets.get(tokenKey));
      if (!token) {
        token = randomBytes(32).toString("base64url");
        const save = await this.secrets.prepareSet(tokenKey, token);
        if (this.closed) return;
        save();
      }
      if (this.closed) return;
      this.token = token;
      listener = createServer(
        { headersTimeout: 5000, requestTimeout: 10_000 },
        (request, response) => {
          const address = listener?.address();
          if (!address || typeof address === "string") return response.end();
          void this.handle(request, response, address.port).catch(() => {
            if (response.destroyed || response.writableEnded) return;
            if (!response.headersSent)
              rpcError(response, 500, -32603, "Internal error");
            else response.destroy();
          });
        },
      );
      listener.maxConnections = 32;
      listener.setTimeout(15_000);
      const server = listener;
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(this.port, host, () => {
          server.off("error", reject);
          if (this.closed) server.close();
          else this.listener = server;
          resolve();
        });
      });
      this.error = null;
    } catch (error) {
      listener?.close();
      this.token = null;
      this.error =
        (error as NodeJS.ErrnoException).code === "EADDRINUSE"
          ? `本机端口 ${this.port} 已被占用。释放端口后可以重试启动。`
          : error instanceof AppError && error.code === "ENCRYPTION_UNAVAILABLE"
            ? error.message
            : "无法启动资源库 MCP。请重试，或重新生成令牌后再连接。";
    }
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
    port: number,
  ) {
    response.setHeader("Cache-Control", "no-store");
    const authority = request.headers.host;
    if (
      (authority !== `${host}:${port}` && authority !== `localhost:${port}`) ||
      (request.headers.origin !== undefined &&
        request.headers.origin !== `http://${authority}`)
    ) {
      rpcError(response, 403, -32000, "Forbidden origin");
      return;
    }
    if (request.url !== endpoint) {
      rpcError(response, 404, -32000, "Not found");
      return;
    }
    const token = this.token;
    if (!token || !bearerMatches(request.headers.authorization, token)) {
      response.setHeader("WWW-Authenticate", 'Bearer realm="panxu-resources"');
      rpcError(response, 401, -32000, "Bearer token required");
      return;
    }
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      rpcError(response, 405, -32000, "Method not allowed");
      return;
    }

    // Stateless Streamable HTTP uses one SDK server and transport per request.
    const mcp = createResourceMcpTools(
      this.repo,
      this.secrets,
      this.dataPath,
      () => this.settings().includeShareLinks,
    );
    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true,
      maxRequestBodySize: 32 * 1024,
    });
    response.once("close", () => void mcp.close().catch(() => {}));
    await mcp.connect(transport);
    await transport.handleRequest(request, response);
  }

  private stopListener() {
    const listener = this.listener;
    this.listener = null;
    this.token = null;
    this.error = null;
    listener?.close();
    listener?.closeAllConnections();
  }

  close() {
    this.closed = true;
    this.stopListener();
  }
}
