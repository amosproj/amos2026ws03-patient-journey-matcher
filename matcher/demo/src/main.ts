import { fileURLToPath } from "node:url";
import { createToolCaller } from "./mcp.ts";
import { createPatients } from "./patients.ts";
import { createDemoServer } from "./server.ts";

const port = Number(process.env.DEMO_PORT || 8770);
const mcpUrl = `http://127.0.0.1:${process.env.MCP_PORT || 3000}/mcp`;
const folder = fileURLToPath(new URL("../../../patientdata/", import.meta.url));

createDemoServer({
  patients: createPatients(folder),
  callTool: createToolCaller(mcpUrl),
}).listen(port, "127.0.0.1", () => {
  console.log(`Demo UI on http://127.0.0.1:${port}, matcher at ${mcpUrl}`);
});
