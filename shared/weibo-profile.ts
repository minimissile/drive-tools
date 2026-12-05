import { z } from "zod";

export const weiboAuthorUidSchema = z.string().regex(/^[1-9]\d{0,19}$/);

export const weiboAuthorUrl = (uid: string) =>
  `https://weibo.com/u/${weiboAuthorUidSchema.parse(uid)}`;
