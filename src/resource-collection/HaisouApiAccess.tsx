import { useState } from "react";
import { Button, Field } from "../ui/primitives";
import { useOperationAction } from "../zhidao/hooks";

export function HaisouApiAccess({
  configured,
  busy,
  confirmed,
  onConfirm,
  onSaved,
}: {
  configured: boolean;
  busy: boolean;
  confirmed: boolean;
  onConfirm(value: boolean): void;
  onSaved(): void;
}) {
  const [key, setKey] = useState("");
  const action = useOperationAction();
  const pending = busy || !!action.pending;
  return (
    <div className="collection-api-access">
      <div className="collection-api-connection">
        <Field
          label="iDataRiver API Key"
          hint={
            configured
              ? "Key 已加密保存；留空保留当前 Key。"
              : "仅保存在当前工作空间的加密凭据中。"
          }
        >
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            disabled={pending}
            onChange={(event) => setKey(event.target.value)}
          />
        </Field>
        <Button
          disabled={pending || !key.trim()}
          onClick={() =>
            void action.run(
              "zhidao.collection.saveHaisouApiKey",
              { value: key },
              () => {
                setKey("");
                onConfirm(false);
                onSaved();
              },
              "海搜 API Key 已加密保存",
            )
          }
        >
          保存 Key
        </Button>
        {configured ? (
          <Button
            quiet
            disabled={pending}
            onClick={() =>
              void action.run(
                "zhidao.collection.saveHaisouApiKey",
                { value: "" },
                () => {
                  setKey("");
                  onConfirm(false);
                  onSaved();
                },
                "海搜 API Key 已移除",
              )
            }
          >
            移除 Key
          </Button>
        ) : null}
        <Button
          quiet
          disabled={!!action.pending}
          onClick={() =>
            void action.run("system.external", {
              url: "https://www.idatariver.com/zh-cn/project/haisou-api-b9d1",
            })
          }
        >
          接口与计费说明
        </Button>
      </div>
      <p className="muted">
        iDataRiver
        提供免费用量，超出后可能消耗积分，实际用量以平台账号为准。保存 Key
        不会发起搜索。
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={confirmed}
          disabled={pending || !configured}
          onChange={(event) => onConfirm(event.target.checked)}
        />
        我已了解计费规则，同意本次任务使用海搜 API
      </label>
    </div>
  );
}
