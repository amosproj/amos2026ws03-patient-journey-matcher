import { createHash } from "node:crypto";
import { configuration, type Model } from "@matcher/models";

export function indexTable(model: Model): string {
  // One index for every device: the worker chooses its device, which changes a vector only by
  // rounding. Hashed with "cpu", so the tables keep the names they got when it was a setting.
  const hash = createHash("sha256")
    .update(JSON.stringify({ ...configuration(model), device: "cpu" }))
    .digest("hex")
    .slice(0, 16);
  return `ai_summary.${model}_${hash}`;
}
