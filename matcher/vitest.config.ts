import { configDefaults, defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    // The temporal bonus is off by default: its tests run with the weight of #77, whatever .env says.
    env: { TEMPORAL_WEIGHT: "0.2" },
    exclude: [...configDefaults.exclude, "mcp-server/src/integration/**"],
  },
});
