import {
  autocareAccountLimit,
  autocareConfigSchema,
  hasAutocareOperations,
  type AutocareConfig,
  type AutocareSnapshot,
} from "../../shared/zhihu-autocare";
import { Button, Empty, Field, Panel } from "../ui/primitives";
import { CheckboxField } from "../ui/CheckboxField";
import { AutocareAccountTargets } from "./AutocareAccountTargets";
import { formatMoney } from "../lib/format";
import { updateSelection } from "../lib/selection";

export function AutocareSettings({
  snapshot: s,
  config: cfg,
  update,
  disabled,
  starting,
  onStart,
  onManageAccounts,
  openSettings,
}: {
  snapshot: AutocareSnapshot;
  config: AutocareConfig;
  update(patch: Partial<AutocareConfig>): void;
  disabled: boolean;
  starting: boolean;
  onStart(): void;
  onManageAccounts(): void;
  openSettings(tab: "sources" | "ai"): void;
}) {
  const accounts = s.accounts.filter((a) => a.uid && a.engine === "bitbrowser");
  const selected = accounts.filter((a) => cfg.accountIds.includes(a.id));
  const atLimit = selected.length >= autocareAccountLimit;
  const missingDomain = selected.find(
    (a) =>
      cfg.accountTargets?.[a.id]?.enabled &&
      !cfg.accountTargets[a.id].domain.trim(),
  );
  const configValid = autocareConfigSchema.safeParse(cfg).success;
  const startHint = !selected.length
    ? "请选择至少一个账号。"
    : !selected.some((a) => a.status === "connected")
      ? "请先恢复至少一个所选账号的登录。"
      : !hasAutocareOperations(cfg)
        ? "请选择至少一项操作。"
        : missingDomain
          ? `请填写${missingDomain.nickname || missingDomain.alias}的领域关键词。`
          : !configValid
            ? "请检查数量与规则中的取值。"
            : "系统会在启动后 2 小时内排期并自动执行。";
  return (
    <Panel className="autocare-setup">
      <h2>准备本轮养号</h2>
      <fieldset
        disabled={disabled}
        className="autocare-settings"
        aria-label="本轮设置"
      >
        <section
          className="autocare-operation-group"
          aria-labelledby="autocare-participants"
        >
          <div className="row between">
            <h3 id="autocare-participants">
              参与账号 <small>已选 {selected.length} 个</small>
            </h3>
            {accounts.length ? (
              <Button quiet size="compact" onClick={onManageAccounts}>
                管理账号
              </Button>
            ) : null}
          </div>
          {accounts.length ? (
            <div className="autocare-accounts">
              {accounts.map((a) => {
                const checked = cfg.accountIds.includes(a.id);
                return (
                  <CheckboxField
                    key={a.id}
                    label={a.nickname || a.alias}
                    hint={a.status === "connected" ? undefined : "需重新登录"}
                    checked={checked}
                    disabled={!checked && atLimit}
                    onChange={(e) =>
                      update({
                        accountIds: updateSelection(
                          cfg.accountIds,
                          [a.id],
                          e.target.checked,
                          autocareAccountLimit,
                        ),
                      })
                    }
                  />
                );
              })}
            </div>
          ) : (
            <Empty
              compact
              title="还没有可选账号"
              action={
                <Button size="compact" onClick={onManageAccounts}>
                  连接账号
                </Button>
              }
            >
              在账号管理绑定比特环境并验证知乎登录。
            </Empty>
          )}
          {atLimit ? (
            <small>每轮最多选择 {autocareAccountLimit} 个账号。</small>
          ) : null}
        </section>
        <section
          className="autocare-operation-group"
          aria-labelledby="autocare-selected-actions"
        >
          <h3 id="autocare-selected-actions">执行操作</h3>
          <div className="autocare-actions">
            <CheckboxField
              label="自动发文"
              checked={cfg.publish}
              onChange={(e) => update({ publish: e.target.checked })}
            />
            <CheckboxField
              label="回答推荐问题"
              checked={cfg.answerRecommended}
              onChange={(e) => update({ answerRecommended: e.target.checked })}
            />
            <CheckboxField
              label="随机点赞"
              checked={cfg.randomLikes || cfg.likeCandidates}
              onChange={(e) =>
                update({
                  randomLikes: e.target.checked,
                  likeCandidates: false,
                })
              }
            />
            <CheckboxField
              label="随机评论"
              checked={cfg.randomComments}
              onChange={(e) => update({ randomComments: e.target.checked })}
            />
            <CheckboxField
              label="自动关注作者"
              checked={cfg.followCandidates}
              onChange={(e) => update({ followCandidates: e.target.checked })}
            />
            <CheckboxField
              label="读取推荐内容"
              checked={cfg.readRecommended}
              onChange={(e) => update({ readRecommended: e.target.checked })}
            />
          </div>
        </section>
        <div className="autocare-setup-options">
          <details className="autocare-more">
            <summary>
              数量与规则
              <small>
                发布 {cfg.dailyLimit}（含回答 {cfg.answersPerDay}） · 读取{" "}
                {cfg.researchPerDay} · 互动 {cfg.interactionDailyLimit}
              </small>
            </summary>
            <div className="autocare-primary-fields">
              <Field label="今日发布总上限">
                <input
                  aria-label="今日文章与回答发布总上限"
                  type="number"
                  min={1}
                  max={10}
                  value={cfg.dailyLimit}
                  onChange={(e) =>
                    update({ dailyLimit: Number(e.target.value) })
                  }
                />
              </Field>
              <Field label="其中回答最多">
                <input
                  aria-label="今日回答上限"
                  type="number"
                  min={1}
                  max={3}
                  value={cfg.answersPerDay}
                  onChange={(e) =>
                    update({ answersPerDay: Number(e.target.value) })
                  }
                />
              </Field>
              <Field label="今日读取上限">
                <input
                  aria-label="今日自动读取上限"
                  type="number"
                  min={1}
                  max={10}
                  value={cfg.researchPerDay}
                  onChange={(e) =>
                    update({ researchPerDay: Number(e.target.value) })
                  }
                />
              </Field>
              <Field label="今日互动总上限">
                <input
                  aria-label="今日点赞评论与关注总上限"
                  type="number"
                  min={1}
                  max={10}
                  value={cfg.interactionDailyLimit}
                  onChange={(e) =>
                    update({ interactionDailyLimit: Number(e.target.value) })
                  }
                />
              </Field>
            </div>
            <div className="autocare-primary-fields">
              <Field label="目标等级">
                <input
                  type="number"
                  min={4}
                  max={10}
                  value={cfg.targetLevel}
                  onChange={(e) =>
                    update({ targetLevel: Number(e.target.value) })
                  }
                />
              </Field>
              <Field label="每号每周最多">
                <input
                  type="number"
                  min={1}
                  max={70}
                  value={cfg.weeklyLimit}
                  onChange={(e) =>
                    update({ weeklyLimit: Number(e.target.value) })
                  }
                />
              </Field>
            </div>
            <CheckboxField
              label="补采原帖评论作为生成参考（使用额外采集请求）"
              checked={cfg.includeComments}
              onChange={(e) => update({ includeComments: e.target.checked })}
            />
            <div>
              <Button
                size="compact"
                onClick={() =>
                  update({
                    ...autocareConfigSchema.parse({}),
                    accountIds: cfg.accountIds,
                    accountTargets: cfg.accountTargets,
                  })
                }
              >
                恢复推荐预设
              </Button>
            </div>
          </details>
          {selected.length ? (
            <details className="autocare-more">
              <summary>
                账号领域
                <small>
                  {selected.some((a) => cfg.accountTargets?.[a.id]?.enabled)
                    ? `${selected.filter((a) => cfg.accountTargets?.[a.id]?.enabled).length} 个账号按领域养号`
                    : "提升创作分 · 皮皮虾优先"}
                </small>
              </summary>
              <AutocareAccountTargets
                config={cfg}
                update={update}
                accounts={selected}
              />
            </details>
          ) : null}
          <details className="autocare-more">
            <summary>数据源与模型</summary>
            <div className="autocare-budget">
              <span>
                模型：{s.modelName || "未设置"} · 今日生成 {s.generationCount}/
                {cfg.generationsPerDay} 次 · 全局AI日预算
                {s.globalAiBudgetMicros === null
                  ? "未设置金额上限"
                  : ` ${formatMoney(s.globalAiBudgetMicros, s.globalAiBudgetCurrency ?? "USD")}`}
              </span>
              <span>
                采集今日剩余 {s.requestsRemaining}/{s.requestsLimit} 次 ·{" "}
                {s.listPagesPerRun
                  ? "库存不足时自动补采"
                  : "新列表采集已关闭，仅用本地库存"}
              </span>
              <Button
                quiet
                size="compact"
                onClick={() => openSettings("sources")}
              >
                数据源设置
              </Button>
              <Button quiet size="compact" onClick={() => openSettings("ai")}>
                模型与预算
              </Button>
            </div>
          </details>
        </div>
      </fieldset>
      <div className="autocare-setup-footer">
        <span className="muted" role="status">
          {startHint}
        </span>
        <Button
          primary
          disabled={
            disabled ||
            !s.supportsRunSetup ||
            !configValid ||
            !hasAutocareOperations(cfg) ||
            !!missingDomain ||
            !selected.some((a) => a.status === "connected")
          }
          onClick={onStart}
        >
          {starting ? "正在安排…" : "开始本轮"}
        </Button>
      </div>
    </Panel>
  );
}
