# Railway Monitor MCP Server

Custom MCP server for monitoring the `sales_dashboard` Railway service. Designed to connect as a Cowork connector via SSE transport.

## Tools

| Tool | Description |
|------|-------------|
| `health_check` | Pings the live service URL, returns HTTP status + response time |
| `get_service_status` | Current deployment status and metadata from Railway API |
| `get_recent_deployments` | Last N deploys with status, timing, and commit info |
| `get_service_logs` | Recent log lines from the active deployment (filterable) |
| `get_environment_info` | Env var keys only (no values) + service config |

## Environment Variables

Set these in your Railway service:

| Variable | Value |
|----------|-------|
| `RAILWAY_API_TOKEN` | Your Railway API token (Account Settings → API Tokens) |
| `RAILWAY_PROJECT_ID` | `7235a012-b7de-4ccc-b005-3e33f2c2cf71` |
| `RAILWAY_SERVICE_ID` | `28413957-4d46-4e87-a777-ea230e351759` |
| `RAILWAY_ENVIRONMENT_ID` | `be34cf20-2bbd-4874-93b2-a0a54101f9e9` |
| `SERVICE_URL` | `https://sales-dashboard-production-8249.up.railway.app` |
| `PORT` | Set automatically by Railway |

## Deploy to Railway

1. Push this repo to GitHub
2. Create a new Railway service → Deploy from GitHub repo
3. Set the environment variables above
4. Railway will auto-detect Node.js and run `node index.js`

## Cowork Connection

Once deployed, connect in Cowork as a custom MCP connector:

```
URL: https://YOUR-MCP-SERVICE.up.railway.app/sse
Type: SSE
```

## Scheduled Monitoring Tasks (Cowork)

Example tasks to schedule:

- **Every 5 min**: `health_check` → alert if unhealthy
- **Every hour**: `get_recent_deployments` with limit=3 → check for failed deploys
- **Daily**: `get_service_logs` with filter="error" → summarize errors
- **On demand**: `get_service_status` → full status snapshot
