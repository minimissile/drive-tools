export type ModelPriceDraft = Record<string, { input: string; output: string }>;

export function modelPricesDraft(
  prices: Record<string, { input: number | null; output: number | null }> = {},
): ModelPriceDraft {
  return Object.fromEntries(
    Object.entries(prices).map(([id, value]) => [
      id,
      {
        input: value.input == null ? "" : String(value.input),
        output: value.output == null ? "" : String(value.output),
      },
    ]),
  );
}

export function storedModelPrices(prices: ModelPriceDraft) {
  return Object.fromEntries(
    Object.entries(prices)
      .filter(([, value]) => value.input !== "" || value.output !== "")
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([id, value]) => [
        id,
        {
          input: value.input === "" ? null : Number(value.input),
          output: value.output === "" ? null : Number(value.output),
        },
      ]),
  );
}
