# Railway Monitor MCP Server

Custom MCP server for monitoring Railway projects, services, deployments, and logs.

## Tools

| Tool | Description |
|------|-------------|
| `list_projects` | List Railway projects accessible to the current token |
| `describe_project` | Show a project's services, environments, and domains |
| `resolve_service_target` | Resolve the correct project/service/environment by IDs, names, or service URL |
| `health_check` | Ping the resolved service URL; 401/403 still count as reachable |
| `get_service_status` | Current deployment status for the resolved service |
| `get_recent_deployments` | Last N deployments for the resolved service/environment |
| `get_service_logs` | Recent log lines from the active deployment, with optional filters/time bounds |
| `get_environment_info` | Env var keys only (no values) for the resolved target |

## Targeting Behavior

Every monitoring tool can accept optional selectors:

- `workspaceId`
- `projectId` or `projectName`
- `serviceId` or `serviceName`
- `environmentId` or `environmentName`
- `serviceUrl`

If no selectors are passed, the MCP falls back to the default Railway env vars below.

## Environment Variables

Set these in your Railway MCP service:

| Variable | Required | Purpose |
|----------|----------|---------|
| `RAILWAY_API_TOKEN` | Yes | Railway API token used for GraphQL access |
| `RAILWAY_WORKSPACE_ID` | No | Optional default workspace for project discovery |
| `RAILWAY_PROJECT_ID` | No | Default project ID when a tool call does not pass selectors |
| `RAILWAY_PROJECT_NAME` | No | Default project name fallback |
| `RAILWAY_SERVICE_ID` | No | Default service ID |
| `RAILWAY_SERVICE_NAME` | No | Default service name fallback |
| `RAILWAY_ENVIRONMENT_ID` | No | Default environment ID |
| `RAILWAY_ENVIRONMENT_NAME` | No | Default environment name fallback |
| `SERVICE_URL` | No | Default public URL for health checks |
| `PORT` | No | Set automatically by Railway |

## Important Token Note

Some Railway tokens return zero projects unless the query is scoped to a workspace. This MCP will try to resolve the workspace automatically from the default project, and you can also set `RAILWAY_WORKSPACE_ID` explicitly.

If `list_projects` still returns zero projects but direct ID-based queries work, the token is probably too narrowly scoped. In that case:

1. Set `RAILWAY_WORKSPACE_ID`
2. Use a broader Railway token
3. Keep using explicit IDs/names in tool calls

## Deploy to Railway

1. Push this repo to GitHub
2. Create a new Railway service and deploy from the repo
3. Set the environment variables above
4. Railway will run `node index.js`

## Cowork / MCP Connection

Connect using the streamable HTTP endpoint:

```text
URL: https://YOUR-MCP-SERVICE.up.railway.app/mcp
Transport: Streamable HTTP
```

## Local Helper

You can inspect accessible projects locally with:

```bash
node get_services.js
```

Or inspect a specific project directly:

```bash
RAILWAY_PROJECT_ID=your-project-id node get_services.js
```
