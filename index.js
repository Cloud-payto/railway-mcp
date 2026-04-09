import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import express from "express";
import cors from "cors";
import { z } from "zod";

const app = express();
app.use(cors());
app.use(express.json());

// ── Config ──────────────────────────────────────────────────────────────────
const RAILWAY_API_TOKEN = process.env.RAILWAY_API_TOKEN;
const RAILWAY_API_URL = "https://backboard.railway.app/graphql/v2";
const SERVICE_URL = process.env.SERVICE_URL || "https://sales-dashboard-production-8249.up.railway.app";
const PROJECT_ID = process.env.RAILWAY_PROJECT_ID || "7235a012-b7de-4ccc-b005-3e33f2c2cf71";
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

// ── MCP Server ───────────────────────────────────────────────────────────────
const server = new McpServer({
  name: "railway-monitor",
  version: "1.0.0",
});

// Tool: health_check
server.tool(
  "health_check",
  "Ping the live service URL and return HTTP status code and response time",
  {},
  async () => {
    const start = Date.now();
    try {
      const res = await fetch(SERVICE_URL, { method: "GET", signal: AbortSignal.timeout(10000) });
      const ms = Date.now() - start;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              status: res.status,
              statusText: res.statusText,
              responseTimeMs: ms,
              url: SERVICE_URL,
              healthy: res.status >= 200 && res.status < 400,
              checkedAt: new Date().toISOString(),
            }, null, 2),
          },
        ],
      };
    } catch (err) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              healthy: false,
              error: err.message,
              url: SERVICE_URL,
              checkedAt: new Date().toISOString(),
            }, null, 2),
          },
        ],
      };
    }
  }
);

// Tool: get_service_status
server.tool(
  "get_service_status",
  "Get the current deployment status and metadata for the sales_dashboard Railway service",
  {},
  async () => {
    const data = await railwayQuery(`
      query GetService($serviceId: String!, $environmentId: String!) {
        service(id: $serviceId) {
          id
          name
          createdAt
          updatedAt
          serviceInstances {
            edges {
              node {
                environmentId
                serviceId
                buildCommand
                startCommand
                numReplicas
                latestDeployment {
                  id
                  status
                  createdAt
                  updatedAt
                  meta
                }
              }
            }
          }
        }
      }
    `, { serviceId: SERVICE_ID, environmentId: ENVIRONMENT_ID });

    const instance = data.service.serviceInstances.edges.find(
      (e) => e.node.environmentId === ENVIRONMENT_ID
    );

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            serviceName: data.service.name,
            serviceId: data.service.id,
            latestDeployment: instance?.node?.latestDeployment ?? null,
            numReplicas: instance?.node?.numReplicas ?? null,
            startCommand: instance?.node?.startCommand ?? null,
            checkedAt: new Date().toISOString(),
          }, null, 2),
        },
      ],
    };
  }
);

// Tool: get_recent_deployments
server.tool(
  "get_recent_deployments",
  "List recent deployments for the sales_dashboard service with status and timing",
  { limit: z.number().min(1).max(20).default(5).describe("Number of recent deployments to return") },
  async ({ limit }) => {
    const data = await railwayQuery(`
      query GetDeployments($serviceId: String!, $environmentId: String!) {
        deployments(
          input: { serviceId: $serviceId, environmentId: $environmentId }
          first: 20
        ) {
          edges {
            node {
              id
              status
              createdAt
              updatedAt
              meta
              url
            }
          }
        }
      }
    `, { serviceId: SERVICE_ID, environmentId: ENVIRONMENT_ID });

    const deployments = data.deployments.edges
      .slice(0, limit)
      .map((e) => ({
        id: e.node.id,
        status: e.node.status,
        createdAt: e.node.createdAt,
        updatedAt: e.node.updatedAt,
        url: e.node.url,
        commitMessage: e.node.meta?.commitMessage ?? null,
        commitHash: e.node.meta?.commitHash ?? null,
      }));

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ deployments, fetchedAt: new Date().toISOString() }, null, 2),
        },
      ],
    };
  }
);

// Tool: get_service_logs
server.tool(
  "get_service_logs",
  "Fetch recent log lines from the sales_dashboard Railway service",
  {
    limit: z.number().min(10).max(500).default(100).describe("Number of log lines to return"),
    filter: z.string().optional().describe("Optional string to filter log lines by"),
  },
  async ({ limit, filter }) => {
    // Get the latest deployment ID first
    const deploymentsData = await railwayQuery(`
      query GetLatestDeployment($serviceId: String!, $environmentId: String!) {
        deployments(
          input: { serviceId: $serviceId, environmentId: $environmentId }
          first: 1
        ) {
          edges {
            node {
              id
              status
            }
          }
        }
      }
    `, { serviceId: SERVICE_ID, environmentId: ENVIRONMENT_ID });

    const latestDeployment = deploymentsData.deployments.edges[0]?.node;
    if (!latestDeployment) {
      return { content: [{ type: "text", text: "No deployments found." }] };
    }

    const logsData = await railwayQuery(`
      query GetDeploymentLogs($deploymentId: String!) {
        deploymentLogs(deploymentId: $deploymentId) {
          timestamp
          message
          severity
        }
      }
    `, { deploymentId: latestDeployment.id });

    let logs = logsData.deploymentLogs ?? [];
    if (filter) {
      logs = logs.filter((l) => l.message?.toLowerCase().includes(filter.toLowerCase()));
    }
    logs = logs.slice(-limit);

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            deploymentId: latestDeployment.id,
            deploymentStatus: latestDeployment.status,
            logCount: logs.length,
            filter: filter ?? null,
            logs,
            fetchedAt: new Date().toISOString(),
          }, null, 2),
        },
      ],
    };
  }
);

// Tool: get_environment_info
server.tool(
  "get_environment_info",
  "Get environment variable keys (not values) and service configuration metadata",
  {},
  async () => {
    const data = await railwayQuery(`
      query GetEnvVars($serviceId: String!, $environmentId: String!) {
        variables(serviceId: $serviceId, environmentId: $environmentId)
      }
    `, { serviceId: SERVICE_ID, environmentId: ENVIRONMENT_ID });

    const keys = Object.keys(data.variables ?? {});

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            environmentVariableCount: keys.length,
            keys,
            note: "Values are not returned for security reasons.",
            fetchedAt: new Date().toISOString(),
          }, null, 2),
        },
      ],
    };
  }
);

// ── SSE Transport (Cowork-compatible MCP endpoint) ────────────────────────────
const transports = {};

app.get("/sse", async (req, res) => {
  const transport = new SSEServerTransport("/messages", res);
  transports[transport.sessionId] = transport;
  res.on("close", () => delete transports[transport.sessionId]);
  await server.connect(transport);
});

app.post("/messages", async (req, res) => {
  const sessionId = req.query.sessionId;
  const transport = transports[sessionId];
  if (!transport) return res.status(400).json({ error: "No session found" });
  await transport.handlePostMessage(req, res);
});

// Health endpoint for Railway
app.get("/health", (_, res) => res.json({ status: "ok", server: "railway-monitor-mcp" }));

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Railway Monitor MCP server running on port ${PORT}`);
  console.log(`SSE endpoint: http://localhost:${PORT}/sse`);
});
