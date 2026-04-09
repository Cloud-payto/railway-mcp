import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express from "express";
import cors from "cors";
import { z } from "zod";

const app = express();
app.use(cors());
app.use(express.json());

// ── Config ───────────────────────────────────────────────────────────────────
const RAILWAY_API_TOKEN = process.env.RAILWAY_API_TOKEN;
const RAILWAY_API_URL = "https://backboard.railway.app/graphql/v2";
const SERVICE_URL = process.env.SERVICE_URL || "https://sales-dashboard-production-8249.up.railway.app";
const SERVICE_ID = process.env.RAILWAY_SERVICE_ID || "28413957-4d46-4e87-a777-ea230e351759";
const ENVIRONMENT_ID = process.env.RAILWAY_ENVIRONMENT_ID || "be34cf20-2bbd-4874-93b2-a0a54101f9e9";

// ── Railway GraphQL helper ───────────────────────────────────────────────────
async function railwayQuery(query, variables = {}) {
  const res = await fetch(RAILWAY_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${RAILWAY_API_TOKEN}`,
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`Railway API error: ${res.status} ${res.statusText}`);
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join(", "));
  return json.data;
}

// ── Build MCP server instance (stateless - new per request) ──────────────────
function buildServer() {
  const server = new McpServer({ name: "railway-monitor", version: "1.0.0" });

  server.tool("health_check", "Ping the live sales_dashboard service and return HTTP status + response time", {}, async () => {
    const start = Date.now();
    try {
      const res = await fetch(SERVICE_URL, { method: "GET", signal: AbortSignal.timeout(10000) });
      const ms = Date.now() - start;
      return { content: [{ type: "text", text: JSON.stringify({ status: res.status, statusText: res.statusText, responseTimeMs: ms, url: SERVICE_URL, healthy: res.status >= 200 && res.status < 400, checkedAt: new Date().toISOString() }, null, 2) }] };
    } catch (err) {
      return { content: [{ type: "text", text: JSON.stringify({ healthy: false, error: err.message, url: SERVICE_URL, checkedAt: new Date().toISOString() }, null, 2) }] };
    }
  });

  server.tool("get_service_status", "Get current deployment status for the sales_dashboard Railway service", {}, async () => {
    const data = await railwayQuery(`
      query { service(id: "${SERVICE_ID}") { id name createdAt updatedAt serviceInstances { edges { node { environmentId numReplicas startCommand latestDeployment { id status createdAt updatedAt } } } } } }
    `);
    const instance = data.service.serviceInstances.edges.find(e => e.node.environmentId === ENVIRONMENT_ID);
    return { content: [{ type: "text", text: JSON.stringify({ serviceName: data.service.name, serviceId: data.service.id, latestDeployment: instance?.node?.latestDeployment ?? null, numReplicas: instance?.node?.numReplicas ?? null, checkedAt: new Date().toISOString() }, null, 2) }] };
  });

  server.tool("get_recent_deployments", "List recent deployments with status, timing, and commit info", { limit: z.number().min(1).max(20).default(5).describe("Number of recent deployments to return") }, async ({ limit }) => {
    const data = await railwayQuery(`
      query { deployments(input: { serviceId: "${SERVICE_ID}", environmentId: "${ENVIRONMENT_ID}" }, first: 20) { edges { node { id status createdAt updatedAt meta url } } } }
    `);
    const deployments = data.deployments.edges.slice(0, limit).map(e => ({
      id: e.node.id, status: e.node.status, createdAt: e.node.createdAt,
      updatedAt: e.node.updatedAt, url: e.node.url,
      commitMessage: e.node.meta?.commitMessage ?? null, commitHash: e.node.meta?.commitHash ?? null,
    }));
    return { content: [{ type: "text", text: JSON.stringify({ deployments, fetchedAt: new Date().toISOString() }, null, 2) }] };
  });

  server.tool("get_service_logs", "Fetch recent log lines from the active deployment", {
    limit: z.number().min(10).max(500).default(100).describe("Number of log lines to return"),
    filter: z.string().optional().describe("Optional string to filter log lines by"),
  }, async ({ limit, filter }) => {
    const d = await railwayQuery(`query { deployments(input: { serviceId: "${SERVICE_ID}", environmentId: "${ENVIRONMENT_ID}" }, first: 1) { edges { node { id status } } } }`);
    const latest = d.deployments.edges[0]?.node;
    if (!latest) return { content: [{ type: "text", text: "No deployments found." }] };
    const logsData = await railwayQuery(`query { deploymentLogs(deploymentId: "${latest.id}") { timestamp message severity } }`);
    let logs = logsData.deploymentLogs ?? [];
    if (filter) logs = logs.filter(l => l.message?.toLowerCase().includes(filter.toLowerCase()));
    logs = logs.slice(-limit);
    return { content: [{ type: "text", text: JSON.stringify({ deploymentId: latest.id, deploymentStatus: latest.status, logCount: logs.length, filter: filter ?? null, logs, fetchedAt: new Date().toISOString() }, null, 2) }] };
  });

  server.tool("get_environment_info", "Get environment variable keys (not values) for the service", {}, async () => {
    const data = await railwayQuery(`query { variables(serviceId: "${SERVICE_ID}", environmentId: "${ENVIRONMENT_ID}") }`);
    const keys = Object.keys(data.variables ?? {});
    return { content: [{ type: "text", text: JSON.stringify({ environmentVariableCount: keys.length, keys, note: "Values not returned for security.", fetchedAt: new Date().toISOString() }, null, 2) }] };
  });

  return server;
}

// ── Streamable HTTP endpoint (Claude connector compatible) ────────────────────
app.post("/mcp", async (req, res) => {
  try {
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    await server.close();
  } catch (err) {
    console.error("MCP error:", err);
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

app.get("/mcp", (_, res) => res.status(405).json({ error: "Use POST for MCP" }));
app.delete("/mcp", (_, res) => res.status(405).json({ error: "Method not allowed" }));
app.get("/health", (_, res) => res.json({ status: "ok", server: "railway-monitor-mcp", transport: "streamable-http" }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Railway Monitor MCP running on :${PORT}`);
  console.log(`MCP endpoint: http://localhost:${PORT}/mcp`);
});
