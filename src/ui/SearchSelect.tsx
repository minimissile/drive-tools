import { Loading } from "./DataState";
import { QueryError } from "./QueryError";
import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronsUpDown } from "lucide-react";
import type { ReactNode } from "react";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}
/** Shared searchable selection; the caller owns data reads and scope. */
export function SearchSelect({
  label,
  items,
  value,
  inputValue,
  onChange,
  onQueryChange,
  onOpenChange,
  renderLabel,
  placeholder = "输入标题搜索资源…",
  emptyMessage = "没有匹配资源，试试更短的关键词",
  loading = false,
  error = "",
  onRetry,
}: {
  label: string;
  items: SelectOption[];
  value: SelectOption;
  inputValue?: string;
  onChange(value: string): void;
  onQueryChange?(query: string): void;
  onOpenChange?(open: boolean): void;
  renderLabel?(item: SelectOption): ReactNode;
  placeholder?: string;
  emptyMessage?: string;
  loading?: boolean;
  error?: string;
  onRetry?(): void;
}) {
  return (
    <Combobox.Root
      items={items}
      value={value}
      inputValue={inputValue}
      isItemEqualToValue={(a, b) => a.value === b.value}
      filter={onQueryChange ? null : undefined}
      onValueChange={(next) => {
        if (next) onChange(next.value);
      }}
      onInputValueChange={(query, details) => {
        if (
          ["input-change", "input-clear", "clear-press"].includes(
            details.reason,
          )
        )
          onQueryChange?.(query);
      }}
      onOpenChange={(open) => {
        onOpenChange?.(open);
        if (!open) onQueryChange?.("");
      }}
    >
      <Combobox.InputGroup className="input-frame search-select">
        <Combobox.Input aria-label={label} placeholder={placeholder} />
        <Combobox.Trigger aria-label={`展开${label}`}>
          <ChevronsUpDown size={15} />
        </Combobox.Trigger>
      </Combobox.InputGroup>
      <Combobox.Portal>
        <Combobox.Positioner
          sideOffset={5}
          className="select-positioner"
          align="start"
        >
          <Combobox.Popup className="select-popup">
            {loading ? (
              <Combobox.Status className="select-feedback">
                <Loading label="正在读取…" announce={false} />
              </Combobox.Status>
            ) : null}
            {error ? (
              <QueryError
                error={error}
                loading={loading}
                onRetry={() => onRetry?.()}
              />
            ) : null}
            {!loading && !error ? (
              <Combobox.Empty className="select-feedback">
                {emptyMessage}
              </Combobox.Empty>
            ) : null}
            <Combobox.List>
              {(item: SelectOption) => (
                <Combobox.Item
                  key={item.value}
                  value={item}
                  disabled={item.disabled}
                  className="select-option"
                >
                  {renderLabel ? renderLabel(item) : <span>{item.label}</span>}
                  <Combobox.ItemIndicator>
                    <Check size={14} />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
