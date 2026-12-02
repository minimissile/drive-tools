/** Read only the official, server-rendered account header; never treat a cookie as a UID. */
export function read5118Session() {
  if (location.origin !== "https://www.5118.com") return null;
  const header = document.querySelector(".account-wrap");
  if (!header) return null;
  const visible = (node: Element) =>
    !!node.getClientRects().length &&
    getComputedStyle(node).visibility !== "hidden";
  const text = (node: Element) =>
    (node.textContent || "").replace(/\s+/g, " ").trim();
  const links = Array.from(header.querySelectorAll<HTMLAnchorElement>("a"));
  if (
    links.some(
      (node) =>
        visible(node) && /^(?:登录|注册|登录\s*[/／]\s*注册)$/.test(text(node)),
    )
  )
    return null;
  const logout = links.some((node) => {
    try {
      const url = new URL(node.href, location.href);
      return (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.port &&
        ["www.5118.com", "account.5118.com"].includes(url.hostname) &&
        /^(?:退出|退出登录|注销)$/.test(text(node))
      );
    } catch {
      return false;
    }
  });
  if (!logout) return null;
  const name = Array.from(
    header.querySelectorAll(".user-name, .username, .nickname, .name, a"),
  ).find(
    (node) =>
      visible(node) &&
      !!text(node) &&
      !/登录|注册|退出|注销|会员|个人中心|账户中心|账号中心|我的|管理|充值/.test(
        text(node),
      ),
  );
  // The header proves a local web session, not an API identity or authorization.
  return { uid: null, nickname: name ? text(name).slice(0, 100) : null };
}

export const website5118IdentityScript = () =>
  `(() => { const __name = fn => fn; return (${read5118Session.toString()})(); })()`;
