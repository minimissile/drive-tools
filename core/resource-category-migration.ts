import type { DatabaseSync } from "node:sqlite";
import {
  normalizeResourceCategory,
  resourceCategoryRenames,
} from "../shared/resource-categories";

export const intakeCategoryKey = "intake:categories";

/** Called inside a transaction. Only explicit aliases and the old test bucket are migrated. */
export function migrateResourceCategories(db: DatabaseSync) {
  const rename = db.prepare("UPDATE resources SET category=? WHERE category=?");
  for (const [previous, category] of resourceCategoryRenames)
    rename.run(category, previous);

  const update = db.prepare("UPDATE resources SET category=? WHERE id=?");
  const testEntries = db.prepare("SELECT id,title FROM resources WHERE category='测试'").all();
  for (const row of testEntries)
    update.run(normalizeResourceCategory("测试", String(row.title)), row.id);

  const options = db.prepare("SELECT value FROM settings WHERE key=?").get(intakeCategoryKey);
  if (typeof options?.value === "string") {
    let saved: unknown;
    try {
      saved = JSON.parse(options.value);
    } catch {
      saved = null;
    }
    if (Array.isArray(saved)) {
      const normalized = [...new Set(
        saved
          .filter((item): item is string => typeof item === "string")
          .map((item) => normalizeResourceCategory(item))
          .filter(Boolean),
      )];
      if (JSON.stringify(saved) !== JSON.stringify(normalized))
        db.prepare("UPDATE settings SET value=? WHERE key=?").run(JSON.stringify(normalized), intakeCategoryKey);
    }
  }

  const catalog = db.prepare(`UPDATE settings SET value=json_set(value,'$.catalog.category',?)
    WHERE key GLOB 'resourceCatalog:v1:*' AND key NOT GLOB '*:snapshot:*'
      AND json_valid(value) AND json_extract(value,'$.catalog.category')=?`);
  for (const [previous, category] of resourceCategoryRenames)
    catalog.run(category, previous);
}
