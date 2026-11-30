import { BrowserWindow, session } from "electron";
import { createHash } from "node:crypto";
import { AppError } from "../core/errors";
import type { TelegramWebSnapshot } from "../core/telegram/channel";
import {
  telegramSourceUrl,
  telegramWebChatId,
} from "../shared/telegram-resources";

function visibleMessages(chatId: string): TelegramWebSnapshot {
  const bubbles = [
    ...document.querySelectorAll<HTMLElement>(
      ".bubble[data-mid][data-peer-id]",
    ),
  ]
    .filter(
      (bubble) =>
        bubble.dataset.peerId === `-${chatId}` &&
        bubble.getClientRects().length,
    )
    .sort((a, b) => Number(a.dataset.mid) - Number(b.dataset.mid));
  const anchor = bubbles.findLastIndex((bubble) => {
    const bounds = bubble.getBoundingClientRect();
    const scroll = bubble.closest(".scrollable")?.getBoundingClientRect();
    return (
      bounds.top < Math.min(innerHeight, scroll?.bottom ?? innerHeight) &&
      bounds.bottom > Math.max(0, scroll?.top ?? 0)
    );
  });
  const messages = (
    anchor < 0 ? [] : bubbles.slice(Math.max(0, anchor - 19), anchor + 1)
  ).flatMap((bubble) => {
    const body = bubble.querySelector<HTMLElement>(".message");
    if (!body) return [];
    const links = [...body.querySelectorAll<HTMLAnchorElement>("a[href]")]
      .map((anchor) => anchor.href)
      .filter((href) => href.startsWith("https://"))
      .slice(0, 30);
    return [
      {
        id: Number(bubble.dataset.mid),
        text: body.innerText.slice(0, 16000),
        links,
        timestamp: Number(bubble.dataset.timestamp),
      },
    ];
  });
  const title =
    [...document.querySelectorAll<HTMLElement>(".chat-info .peer-title")].find(
      (element) => element.getClientRects().length,
    )?.innerText ?? "";
  return { chatId, title, messages };
}

function officialWebUrl(raw: string) {
  const parsed = URL.parse(raw);
  return (
    parsed?.origin === "https://web.telegram.org" && parsed.pathname === "/k/"
  );
}

export function createTelegramWebSession(workspace: () => string) {
  let view: BrowserWindow | null = null;
  let partition = "";
  const workspacePartition = () =>
    `persist:panxu-telegram-web-${createHash("sha256").update(workspace()).digest("hex").slice(0, 24)}`;
  return {
    async open(channel: string) {
      if (!telegramWebChatId(channel))
        throw new AppError(
          "TELEGRAM_CHANNEL_INVALID",
          "此频道没有 Telegram Web 地址。",
        );
      const targetPartition = workspacePartition();
      if (view && !view.isDestroyed() && targetPartition !== partition)
        view.close();
      const target = telegramSourceUrl(channel);
      if (!view || view.isDestroyed() || targetPartition !== partition) {
        const profile = session.fromPartition(targetPartition);
        profile.setPermissionRequestHandler((_contents, _permission, reply) =>
          reply(false),
        );
        profile.setPermissionCheckHandler(() => false);
        const opened = new BrowserWindow({
          width: 1120,
          height: 800,
          title: "Telegram 采集窗口",
          webPreferences: {
            session: profile,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
          },
        });
        opened.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
        opened.webContents.on("will-navigate", (event, url) => {
          if (!officialWebUrl(url)) event.preventDefault();
        });
        opened.webContents.on("will-redirect", (event, url) => {
          if (!officialWebUrl(url)) event.preventDefault();
        });
        opened.on("closed", () => {
          if (view === opened) view = null;
        });
        view = opened;
        partition = targetPartition;
      }
      view.show();
      view.focus();
      if (view.webContents.getURL() !== target) await view.loadURL(target);
    },
    async read(channel: string): Promise<TelegramWebSnapshot> {
      const id = telegramWebChatId(channel);
      const current = view;
      if (
        !id ||
        !current ||
        current.isDestroyed() ||
        partition !== workspacePartition()
      )
        throw new AppError(
          "TELEGRAM_WEB_WINDOW_REQUIRED",
          "请先打开 Telegram 采集窗口，并用已加入频道的账号登录。",
        );
      if (current.webContents.getURL() !== telegramSourceUrl(channel))
        throw new AppError(
          "TELEGRAM_CHANNEL_MISMATCH",
          "请在 Telegram 采集窗口切回要采集的频道。",
        );
      const result = (await current.webContents.executeJavaScript(
        `(${visibleMessages.toString()})(${JSON.stringify(id)})`,
      )) as TelegramWebSnapshot;
      if (
        current.isDestroyed() ||
        partition !== workspacePartition() ||
        current.webContents.getURL() !== telegramSourceUrl(channel)
      )
        throw new AppError(
          "TELEGRAM_CHANNEL_MISMATCH",
          "采集期间 Telegram 频道发生切换，请重新采集。",
        );
      return result;
    },
  };
}
