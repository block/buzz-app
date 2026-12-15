import { Environment } from "@marcbachmann/cel-js";
import { MAX_MESSAGE_DATA } from "./card-layout";

export type PreviewInput = {
  expression: string;
  provider: string;
  sample: string;
};

export type PreviewResult = { messageData: string } | { error: string };

const cel = new Environment({
  // Card blocks contain strings, booleans, lists and nested maps together.
  homogeneousAggregateLiterals: false,
  unlistedVariablesAreDyn: true,
});

export function evaluatePreview({
  expression,
  provider,
  sample,
}: PreviewInput): PreviewResult {
  let payload: unknown;
  try {
    payload = JSON.parse(sample);
  } catch {
    return { error: "Enter valid JSON in the sample payload." };
  }
  try {
    const result = cel.evaluate(expression, { payload, event: { provider } });
    const messageData = JSON.stringify(result, (_, value) =>
      typeof value === "bigint" ? Number(value) : value,
    );
    if (messageData.length > MAX_MESSAGE_DATA)
      return { error: "The message data exceeds the 16 KB card limit." };
    return { messageData };
  } catch (reason) {
    const detail = reason instanceof Error ? reason.message.split("\n")[0] : "";
    return {
      error: `Couldn’t preview this expression with the sample payload. ${detail}`,
    };
  }
}
