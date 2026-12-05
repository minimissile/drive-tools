import { z } from "zod";

export const wechatTemplateIds = [
  "classic",
  "minimal",
  "ice-blue",
  "warm-gold",
] as const;
export const wechatTemplateSchema = z.enum(wechatTemplateIds);
export type WechatTemplateId = z.infer<typeof wechatTemplateSchema>;
export const defaultWechatTemplate = "classic";
export const selectableWechatTemplateIds = wechatTemplateIds.filter(
  (id) => id !== "minimal",
);
export function currentWechatTemplateId(
  id: WechatTemplateId = defaultWechatTemplate,
) {
  return id === "minimal" ? defaultWechatTemplate : id;
}
export interface WechatResourceAppearance {
  container: string;
  title: string;
  address: string;
  link?: string;
  code: string;
  help: string;
}
export interface WechatTemplate {
  id: WechatTemplateId;
  name: string;
  description: string;
  bodyStyle: string;
  styles: Record<string, string>;
  resource: WechatResourceAppearance;
  headingDetails?: Partial<
    Record<`h${2 | 3 | 4 | 5 | 6}`, { label?: string; decoration?: string }>
  >;
  sectionLayout?: {
    intro: string;
    panel: string;
    heading: string;
    headingLabel: string;
    chevrons: readonly string[];
  };
}

const classicBodyStyle =
  "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;font-size:16px;line-height:1.85;color:#283245;text-align:left;text-align-last:left;letter-spacing:0;word-break:normal;overflow-wrap:break-word;";
const classicStyles: Record<string, string> = {
  p: "margin:0 0 18px;padding:0;line-height:1.85;text-align:left;text-align-last:left;letter-spacing:0;",
  h2: "margin:28px 0 14px;font-size:22px;font-weight:700;line-height:1.5;color:#1d293d;",
  h3: "margin:26px 0 12px;font-size:20px;font-weight:700;line-height:1.5;color:#1d293d;",
  h4: "margin:22px 0 10px;font-size:18px;font-weight:600;line-height:1.5;color:#1d293d;",
  h5: "margin:20px 0 10px;font-size:17px;font-weight:600;line-height:1.5;color:#1d293d;",
  h6: "margin:20px 0 10px;font-size:16px;font-weight:600;line-height:1.5;color:#1d293d;",
  strong: "font-weight:700;color:#1d293d;",
  blockquote:
    "margin:20px 0;padding:12px 16px;background-color:#f5f7fb;color:#52627a;line-height:1.8;text-align:left;",
  ul: "margin:0 0 20px;padding-left:1.5em;list-style-type:disc;",
  ol: "margin:0 0 20px;padding-left:1.5em;list-style-type:decimal;",
  li: "margin:0 0 8px;padding-left:2px;line-height:1.85;text-align:left;",
  a: "color:#2d5edb;text-decoration:underline;word-break:break-all;letter-spacing:0;",
  img: "display:block;max-width:100%;height:auto;margin:20px auto;",
  hr: "margin:28px 0;border:0;border-top:1px solid #e0e6ef;",
  pre: "margin:20px 0;padding:14px 16px;background-color:#f5f7fb;white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px;line-height:1.7;",
  code: "font-family:Menlo,Consolas,monospace;font-size:0.9em;",
};

const classicResource: WechatResourceAppearance = {
  container:
    "margin:22px 0;padding:16px 18px;border:1px solid #e0e6ef;border-radius:12px;background-color:#f7f9fc;text-align:left;text-align-last:left;letter-spacing:0;",
  title:
    "margin:0 0 10px;font-size:16px;font-weight:600;line-height:1.5;color:#1d293d;",
  address:
    "margin:0 0 10px;font-size:14px;line-height:1.7;text-align:left;text-align-last:left;letter-spacing:0;word-break:break-all;overflow-wrap:anywhere;",
  code: "margin:0 0 8px;font-size:14px;line-height:1.6;color:#52627a;",
  help: "margin:0;font-size:13px;line-height:1.6;color:#52627a;",
};

const warmGoldLink =
  "color:#854910;text-decoration:underline;word-break:break-all;overflow-wrap:anywhere;letter-spacing:0;";
const warmGoldHeadingV9 =
  "margin:28px 0 16px;padding:4px 9px 4px 12px;background-color:#fcf9f1;background-image:linear-gradient(90deg,#f8edd6,#fdfbf6);border-left:1px solid #edc681;font-size:22px;font-weight:700;line-height:1.45;color:#9a6018;letter-spacing:1px;text-align:left;overflow-wrap:anywhere;";

const legacyIceBlueResource: WechatResourceAppearance = {
  container:
    "margin:18px 0 0;padding:15px;background-color:#f6fcff;text-align:left;text-align-last:left;letter-spacing:0;box-sizing:border-box;",
  title:
    "margin:0 0 10px;font-size:15px;font-weight:700;line-height:1.7;color:#2d699c;letter-spacing:1px;",
  address:
    "margin:0 0 10px;font-size:14px;line-height:1.9;text-align:left;text-align-last:left;letter-spacing:0;word-break:break-all;overflow-wrap:anywhere;",
  code: "margin:0 0 8px;font-size:13px;line-height:1.8;color:#3e3e3e;letter-spacing:0;",
  help: "margin:0;font-size:13px;line-height:1.8;color:#2d699c;letter-spacing:0;",
};

const iceBlueResourceV6: WechatResourceAppearance = {
  container:
    "margin:20px 0;padding:14px 16px;border:1px solid #9ac4e1;border-left:4px solid #256596;border-radius:10px;background-color:#eaf5ff;text-align:left;text-align-last:left;letter-spacing:0;box-sizing:border-box;",
  title:
    "display:inline-block;max-width:100%;margin:0 0 10px;padding:4px 10px;border-radius:5px;background-color:#205d8c;color:#fff;font-size:15px;font-weight:700;line-height:1.6;overflow-wrap:anywhere;box-sizing:border-box;",
  address:
    "margin:0;padding:8px 10px;border:1px solid #c0dbed;border-radius:6px;background-color:#fff;font-size:14px;line-height:1.65;text-align:left;text-align-last:left;letter-spacing:0;word-break:break-all;overflow-wrap:anywhere;",
  link: "color:#174d79;font-weight:600;text-decoration:underline;word-break:break-all;overflow-wrap:anywhere;letter-spacing:0;",
  code: "display:inline-block;margin:10px 0 0;padding:2px 8px;border-radius:4px;background-color:#d7eafb;color:#174d79;font-size:14px;font-weight:700;line-height:1.65;",
  help: "margin:10px 0 0;font-size:14px;font-weight:700;line-height:1.6;color:#174d79;",
};

const iceBlueSections: NonNullable<WechatTemplate["sectionLayout"]> = {
  intro:
    "width:95%;margin:0 auto 24px;padding:15px;border:1px solid #6ca1c3;border-radius:20px 0;background-color:#fff;box-sizing:border-box;",
  panel:
    "width:95%;margin:0 auto 24px;padding:15px;border:1px solid #6ca1c3;background-color:#fff;box-sizing:border-box;",
  heading:
    "width:95%;margin:24px auto 20px;padding:0;font-size:18px;font-weight:700;line-height:1.6;text-align:center;text-align-last:center;letter-spacing:0;",
  headingLabel:
    "display:inline-block;max-width:calc(100% - 76px);margin:0 6px;padding:5px 16px;vertical-align:middle;background-color:#2d699c;color:#fff;font-size:18px;font-weight:700;line-height:1.6;letter-spacing:2px;overflow-wrap:anywhere;box-sizing:border-box;",
  chevrons: ["#dbeaf2", "#a9cde2", "#6ca1c3"],
};

const iceBlueFrame = "border:1px solid #a9cde2;border-radius:10px;";
const iceBlueDetailRadius = "border-radius:6px;";
const iceBlueTitleFill = "background-color:#2d699c;color:#fff;";
const iceBluePanel = `width:95%;margin:0 auto 24px;padding:15px;${iceBlueFrame}background-color:#fff;box-sizing:border-box;`;
const iceBlueSectionsV7 = {
  ...iceBlueSections,
  intro: iceBluePanel,
  panel: iceBluePanel,
  headingLabel: `display:inline-block;max-width:calc(100% - 76px);margin:0 6px;padding:5px 16px;vertical-align:middle;${iceBlueDetailRadius}${iceBlueTitleFill}font-size:18px;font-weight:700;line-height:1.6;letter-spacing:2px;overflow-wrap:anywhere;box-sizing:border-box;`,
};

const warmGoldV9: WechatTemplate = {
  id: "warm-gold",
  name: "暖金图文",
  description: "浅金细框、金色章节条、黄底红字小标题与带阴影的插图。",
  bodyStyle:
    "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;font-size:15px;line-height:1.8;color:#202020;background-color:#fff;border:1px solid #ffd99c;padding:10px 20px;box-sizing:border-box;letter-spacing:1px;overflow-wrap:break-word;",
  styles: {
    ...classicStyles,
    p: "margin:0 0 24px;padding:0;font-size:15px;line-height:1.8;letter-spacing:1px;text-align:justify;text-align-last:left;",
    h2: warmGoldHeadingV9,
    h3: warmGoldHeadingV9,
    h4: "margin:28px 0 18px;padding:8px 0 0;border-top:1px solid #efd995;font-size:18px;font-weight:700;line-height:1.8;color:#9c211a;letter-spacing:1px;overflow-wrap:anywhere;",
    h5: "margin:22px 0 12px;font-size:16px;font-weight:700;line-height:1.7;color:#9a6018;",
    h6: "margin:18px 0 10px;font-size:15px;font-weight:700;line-height:1.7;color:#9a6018;",
    strong: "font-weight:700;color:inherit;",
    blockquote:
      "margin:18px 0;padding:10px 14px;background-color:#fcf6e8;color:#6d481e;font-size:15px;line-height:1.8;text-align:left;",
    ul: "margin:0 0 24px;padding-left:1.5em;list-style-type:disc;",
    ol: "margin:0 0 24px;padding-left:1.5em;list-style-type:decimal;",
    a: warmGoldLink,
    img: "display:block;max-width:100%;height:auto;margin:20px auto;box-shadow:0 2px 8px rgba(47,34,18,0.28);",
    hr: "margin:26px 0;border:0;border-top:1px solid #efd995;",
    pre: "margin:18px 0;padding:12px 14px;background-color:#fcf6e8;white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px;line-height:1.7;letter-spacing:0;",
  },
  headingDetails: {
    h4: { label: "padding:1px 3px;background-color:#ffca00;color:inherit;box-decoration-break:clone;-webkit-box-decoration-break:clone;" },
  },
  resource: {
    container:
      "margin:20px 0 24px;padding:13px 14px;border:1px solid #efcf98;background-color:#fdf8ee;text-align:left;letter-spacing:0;box-sizing:border-box;",
    title:
      "margin:0 0 8px;color:#8a5117;font-size:16px;font-weight:700;line-height:1.55;overflow-wrap:anywhere;",
    address:
      "margin:0 0 8px;font-size:14px;line-height:1.7;word-break:break-all;overflow-wrap:anywhere;",
    link: warmGoldLink,
    code: "margin:0 0 7px;color:#8a391c;font-size:14px;font-weight:700;line-height:1.6;",
    help: "margin:0;color:#775321;font-size:13px;line-height:1.6;",
  },
};

const warmGoldHeading =
  "margin:25px 0 15px;padding:0 5px 0 0;background-color:#fdfbf6;background-image:linear-gradient(90deg,#faf4e6,#fdfbf6 62%,#fff);font-size:22px;font-weight:700;line-height:1.3;color:#a66c20;letter-spacing:1px;text-align:left;overflow-wrap:anywhere;";
const warmGoldMark =
  '<span aria-hidden="true" style="display:inline-block;width:15px;height:15px;margin:0 10px 0 3px;vertical-align:1px;border:1px solid #efdbad;border-radius:3px 8px 3px 8px;background-color:#fbf1db;transform:rotate(-12deg);box-sizing:border-box;"><span style="display:block;width:7px;height:7px;margin:3px auto;border:1px solid #e8cb8d;border-radius:2px 4px 2px 4px;box-sizing:border-box;"></span></span>';
const warmGoldDivider =
  '<span aria-hidden="true" style="display:flex;align-items:flex-end;width:100%;height:17px;margin:0 0 7px;">' +
  '<span style="display:block;flex:1;min-width:0;border-bottom:1px solid #ecd696;"></span>' +
  '<span style="display:block;position:relative;flex:0 0 22px;height:17px;">' +
  '<span style="position:absolute;left:5px;top:1px;width:5px;height:10px;border:1px solid #ecd696;border-radius:70% 50% 55% 45%;transform:rotate(-22deg);"></span>' +
  '<span style="position:absolute;right:5px;top:0;width:5px;height:11px;border:1px solid #ecd696;border-radius:55% 70% 45% 55%;transform:rotate(22deg);"></span>' +
  '<span style="position:absolute;left:0;bottom:0;width:22px;height:7px;border:1px solid #ecd696;border-bottom:0;border-radius:12px 12px 0 0;background-color:#fff;box-sizing:border-box;"></span></span>' +
  '<span style="display:block;flex:0 0 7px;border-bottom:1px solid #ecd696;"></span></span>';

const warmGoldTemplate: WechatTemplate = {
  ...warmGoldV9,
  styles: {
    ...warmGoldV9.styles,
    p: "margin:0 0 25px;padding:0;font-size:15px;line-height:1.8;letter-spacing:1px;text-align:justify;text-align-last:left;",
    h2: warmGoldHeading,
    h3: warmGoldHeading,
    h4: "margin:32px 0 21px;padding:0;font-size:18px;font-weight:700;line-height:1.65;color:#a02b15;letter-spacing:1px;overflow-wrap:anywhere;",
    h5: "margin:22px 0 12px;font-size:16px;font-weight:700;line-height:1.7;color:#a66c20;",
    h6: "margin:18px 0 10px;font-size:15px;font-weight:700;line-height:1.7;color:#a66c20;",
    img: "display:block;max-width:100%;height:auto;margin:0 auto;box-shadow:0 2px 8px rgba(28,24,21,0.32);",
    hr: "margin:26px 0;border:0;border-top:1px dashed #ecd696;",
  },
  headingDetails: {
    h2: { decoration: warmGoldMark },
    h3: { decoration: warmGoldMark },
    h4: {
      ...warmGoldV9.headingDetails?.h4,
      decoration: warmGoldDivider,
    },
  },
  resource: {
    ...warmGoldV9.resource,
    container:
      "width:100%;max-width:440px;margin:14px auto 24px;padding:14px 16px;border:1px solid #eee3cc;border-radius:8px;background-color:#faf7ef;text-align:left;letter-spacing:0;box-sizing:border-box;",
    title:
      "margin:0 0 7px;color:#754919;font-size:16px;font-weight:700;line-height:1.55;overflow-wrap:anywhere;",
    help:
      "margin:9px 0 0;padding:8px 0 0;border-top:1px solid #ebe1cc;color:#775321;font-size:13px;line-height:1.6;",
  },
};

/** The retired template is kept for historical draft verification. */
const wechatTemplates: readonly WechatTemplate[] = [
  {
    id: "classic",
    name: "清爽卡片",
    description: "当前样式，清晰标题与浅色资源卡片。",
    bodyStyle: classicBodyStyle,
    styles: classicStyles,
    resource: classicResource,
  },
  {
    id: "minimal",
    name: "简约阅读",
    description: "黑白文字、舒展段落与简洁资源分区。",
    bodyStyle:
      "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;font-size:17px;line-height:1.95;color:#30343b;text-align:left;text-align-last:left;letter-spacing:0;word-break:normal;overflow-wrap:break-word;",
    styles: {
      ...classicStyles,
      p: "margin:0 0 22px;padding:0;line-height:1.95;text-align:left;text-align-last:left;letter-spacing:0;",
      h2: "margin:34px 0 18px;font-size:24px;font-weight:600;line-height:1.5;color:#20242b;",
      h3: "margin:30px 0 16px;font-size:21px;font-weight:600;line-height:1.5;color:#20242b;",
      h4: "margin:26px 0 14px;font-size:19px;font-weight:600;line-height:1.5;color:#20242b;",
      strong: "font-weight:600;color:#20242b;",
      blockquote:
        "margin:24px 0;padding:0 16px;border-left:1px solid #d8dde5;color:#59616d;line-height:1.9;text-align:left;",
      hr: "margin:32px 0;border:0;border-top:1px solid #e4e7ec;",
      ul: "margin:0 0 24px;padding-left:1.5em;list-style-type:disc;",
      ol: "margin:0 0 24px;padding-left:1.5em;list-style-type:decimal;",
      li: "margin:0 0 10px;padding-left:2px;line-height:1.95;text-align:left;",
    },
    resource: {
      ...classicResource,
      container:
        "margin:26px 0;padding:18px 0;border-top:1px solid #dfe3e9;border-bottom:1px solid #dfe3e9;background-color:#fff;text-align:left;text-align-last:left;letter-spacing:0;",
      title:
        "margin:0 0 12px;font-size:17px;font-weight:600;line-height:1.6;color:#20242b;",
      help: "margin:0;font-size:13px;line-height:1.7;color:#59616d;",
    },
  },
  {
    id: "ice-blue",
    name: "冰蓝图文",
    description: "冰蓝底色、蓝色居中标题、细线内容框与对角圆角导语。",
    bodyStyle:
      "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;font-size:14px;line-height:2;color:#3e3e3e;background-color:#f6fcff;padding:20px 0 1px;text-align:left;text-align-last:left;letter-spacing:2px;word-break:normal;overflow-wrap:break-word;box-sizing:border-box;",
    styles: {
      ...classicStyles,
      p: "margin:0 0 16px;padding:0;font-size:14px;line-height:2;text-align:left;text-align-last:left;letter-spacing:2px;",
      h2: "margin:26px 0 18px;font-size:18px;line-height:1.6;color:#2d699c;",
      h3: "margin:26px 0 18px;font-size:18px;line-height:1.6;color:#2d699c;",
      h4: "margin:22px 0 12px;font-size:16px;font-weight:700;line-height:1.7;color:#2d699c;",
      h5: "margin:20px 0 10px;font-size:15px;font-weight:700;line-height:1.7;color:#2d699c;",
      h6: "margin:18px 0 10px;font-size:14px;font-weight:700;line-height:1.7;color:#2d699c;",
      strong: "font-weight:700;color:inherit;",
      blockquote:
        "margin:16px 0;padding:12px 15px;background-color:#f6fcff;color:#2d699c;font-size:13px;line-height:1.9;text-align:left;letter-spacing:1px;",
      ul: "margin:0 0 16px;padding-left:1.5em;list-style-type:disc;",
      ol: "margin:0 0 16px;padding-left:1.5em;list-style-type:decimal;",
      li: "margin:0 0 10px;padding:10px 12px;background-color:#f6fcff;font-size:14px;line-height:2;text-align:left;letter-spacing:1px;",
      a: "color:#2d699c;text-decoration:underline;word-break:break-all;overflow-wrap:anywhere;letter-spacing:0;",
      img: "display:block;max-width:100%;height:auto;margin:14px auto;",
      hr: "width:95%;margin:24px auto;border:0;border-top:1px solid #6ca1c3;",
      pre: "margin:16px 0;padding:12px 15px;background-color:#f6fcff;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.8;letter-spacing:0;",
    },
    resource: {
      ...iceBlueResourceV6,
      container: `margin:20px 0;padding:14px 15px;${iceBlueFrame}background-color:#eaf5ff;text-align:left;text-align-last:left;letter-spacing:0;box-sizing:border-box;`,
      title: `display:inline-block;max-width:100%;margin:0 0 10px;padding:4px 10px;${iceBlueDetailRadius}${iceBlueTitleFill}font-size:15px;font-weight:700;line-height:1.6;overflow-wrap:anywhere;box-sizing:border-box;`,
      address: `margin:0;padding:8px 10px;${iceBlueDetailRadius}background-color:#fff;font-size:14px;line-height:1.65;text-align:left;text-align-last:left;letter-spacing:0;word-break:break-all;overflow-wrap:anywhere;`,
      code: `display:inline-block;margin:10px 0 0;padding:2px 8px;${iceBlueDetailRadius}background-color:#d7eafb;color:#174d79;font-size:14px;font-weight:700;line-height:1.65;`,
    },
    sectionLayout: iceBlueSections,
  },
  warmGoldTemplate,
];
export function getWechatTemplate(
  id: WechatTemplateId = defaultWechatTemplate,
  version = Number.POSITIVE_INFINITY,
) {
  const resolved = version < 6 ? id : currentWechatTemplateId(id);
  const template =
    wechatTemplates.find((item) => item.id === resolved) ?? wechatTemplates[0];
  if (resolved === "warm-gold" && version < 10) return warmGoldV9;
  if (resolved !== "ice-blue" || version >= 8) return template;
  if (version === 7) return { ...template, sectionLayout: iceBlueSectionsV7 };
  return {
    ...template,
    resource: version < 6 ? legacyIceBlueResource : iceBlueResourceV6,
  };
}
