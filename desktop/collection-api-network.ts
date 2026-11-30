/** Only the documented search endpoint may receive the collection credential. */
export function collectionApiTarget(value: string, method = "POST") {
  const invalid = () => new Error("海搜 API 请求地址或方法无效。");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid();
  }
  const keys = [...url.searchParams.keys()];
  const key = url.searchParams.get("apikey") ?? "";
  if (
    url.origin !== "https://apiok.us" ||
    url.pathname !== "/api/b9d1/search" ||
    url.username ||
    url.password ||
    url.hash ||
    method.toUpperCase() !== "POST" ||
    keys.length !== 1 ||
    keys[0] !== "apikey" ||
    !key ||
    key.length > 2000 ||
    /[\s\x00-\x1f\x7f]/.test(key)
  )
    throw invalid();
  return url;
}
