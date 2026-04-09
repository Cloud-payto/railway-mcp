import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import cors from "cors";
import express from "express";
import { z } from "zod";

const app = express();
app.use(cors());
app.use(express.json());

const RAILWAY_API_TOKEN = process.env.RAILWAY_API_TOKEN;
const RAILWAY_API_URL = "https://backboard.railway.app/graphql/v2";

const DEFAULT_TARGET = {
  workspaceId: process.env.RAILWAY_WORKSPACE_ID || null,
  projectId: process.env.RAILWAY_PROJECT_ID || "7235a012-b7de-4ccc-b005-3e33f2c2cf71",
  projectName: process.env.RAILWAY_PROJECT_NAME || null,
  serviceId: process.env.RAILWAY_SERVICE_ID || "28413957-4d46-4e87-a777-ea230e351759",
  serviceName: process.env.RAILWAY_SERVICE_NAME || null,
  environmentId: process.env.RAILWAY_ENVIRONMENT_ID || "be34cf20-2bbd-4874-93b2-a0a54101f9e9",
  environmentName: process.env.RAILWAY_ENVIRONMENT_NAME || null,
  serviceUrl: process.env.SERVICE_URL || "https://sales-dashboard-production-8249.up.railway.app",
};

const TARGET_SELECTOR_SHAPE = {
  workspaceId: z.string().optional().describe("Optional Railway workspace ID to scope project discovery"),
  projectId: z.string().optional().describe("Railway project ID"),
  projectName: z.string().optional().describe("Railway project name"),
  serviceId: z.string().optional().describe("Railway service ID"),
  serviceName: z.string().optional().describe("Railway service name"),
  environmentId: z.string().optional().describe("Railway environment ID"),
  environmentName: z.string().optional().describe("Railway environment name"),
  serviceUrl: z.string().optional().describe("Public Railway URL or hostname to match against service domains"),
};

function jsonResult(payload) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}

function buildTool(handler) {
  return async (args = {}) => {
    try {
      return jsonResult({ ok: true, ...(await handler(args)) });
    } catch (error) {
      return jsonResult({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        checkedAt: new Date().toISOString(),
      });
    }
  };
}

function isBlank(value) {
  return value == null || String(value).trim() === "";
}

function cleanString(value) {
  return isBlank(value) ? null : String(value).trim();
}

function cleanSelector(selector = {}) {
  return Object.fromEntries(
    Object.entries(selector)
      .map(([key, value]) => [key, cleanString(value)])
      .filter(([, value]) => value != null),
  );
}

function hasSelector(selector = {}) {
  return Object.keys(selector).length > 0;
}

function normalizeText(value) {
  return cleanString(value)?.toLowerCase() ?? "";
}

function normalizeHost(value) {
  const raw = cleanString(value);
  if (!raw) return null;

  try {
    const withProtocol = raw.includes("://") ? raw : `https://${raw}`;
    return new URL(withProtocol).host.toLowerCase();
  } catch {
    return raw.toLowerCase().replace(/^https?:\/\//, "").split("/")[0];
  }
}

function buildScopedProjectsWarning(workspaceId) {
  const workspaceText = workspaceId ? ` for workspace ${workspaceId}` : "";
  return `Project discovery returned 0 accessible projects${workspaceText}. This usually means the Railway API token is project-scoped. Use a personal/workspace Railway token if you want this MCP to browse all projects.`;
}

function pickNamedMatch(items, desiredName, label) {
  const name = normalizeText(desiredName);
  if (!name) return null;

  const exact = items.filter((item) => normalizeText(item.name) === name);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw new Error(`Multiple ${label}s matched "${desiredName}". Please use the ${label} ID instead.`);
  }

  const partial = items.filter((item) => normalizeText(item.name).includes(name));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    throw new Error(`Multiple ${label}s partially matched "${desiredName}". Please use the ${label} ID instead.`);
  }

  return null;
}

function requireRailwayToken() {
  if (!RAILWAY_API_TOKEN) {
    throw new Error("RAILWAY_API_TOKEN is not set.");
  }
}

async function railwayQuery(query, variables = {}) {
  requireRailwayToken();

  const res = await fetch(RAILWAY_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${RAILWAY_API_TOKEN}`,
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!res.ok) {
    throw new Error(`Railway API error: ${res.status} ${res.statusText}`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(json.errors.map((entry) => entry.message).join(", "));
  }

  return json.data;
}

async function resolveWorkspaceId(workspaceId) {
  if (cleanString(workspaceId)) {
    return cleanString(workspaceId);
  }

  if (cleanString(DEFAULT_TARGET.workspaceId)) {
    return cleanString(DEFAULT_TARGET.workspaceId);
  }

  if (cleanString(DEFAULT_TARGET.projectId)) {
    try {
      const project = await fetchProject(DEFAULT_TARGET.projectId);
      return cleanString(project.workspaceId);
    } catch {
      return null;
    }
  }

  return null;
}

async function fetchProjects({ limit = 50, workspaceId, includeDeleted = false } = {}) {
  const resolvedWorkspaceId = await resolveWorkspaceId(workspaceId);
  const data = await railwayQuery(
    `
      query ListProjects($first: Int, $workspaceId: String, $includeDeleted: Boolean) {
        projects(first: $first, workspaceId: $workspaceId, includeDeleted: $includeDeleted) {
          edges {
            node {
              id
              name
              description
              createdAt
              updatedAt
              deletedAt
              workspaceId
            }
          }
        }
      }
    `,
    { first: limit, workspaceId: resolvedWorkspaceId ?? null, includeDeleted },
  );

  return (data.projects?.edges ?? []).map(({ node }) => node);
}

async function fetchProject(projectId) {
  const data = await railwayQuery(
    `
      query GetProject($id: String!) {
        project(id: $id) {
          id
          name
          description
          createdAt
          updatedAt
          deletedAt
          workspaceId
          environments {
            edges {
              node {
                id
                name
                createdAt
                updatedAt
                deletedAt
              }
            }
          }
          services {
            edges {
              node {
                id
                name
                createdAt
                updatedAt
              }
            }
          }
        }
      }
    `,
    { id: projectId },
  );

  const project = data.project;
  if (!project) {
    throw new Error(`Railway project ${projectId} was not found.`);
  }

  return {
    ...project,
    environments: (project.environments?.edges ?? []).map(({ node }) => node),
    services: (project.services?.edges ?? []).map(({ node }) => node),
  };
}

async function fetchService(serviceId) {
  const data = await railwayQuery(
    `
      query GetService($id: String!) {
        service(id: $id) {
          id
          name
          projectId
          createdAt
          updatedAt
          serviceInstances {
            edges {
              node {
                environmentId
                numReplicas
                startCommand
                latestDeployment {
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
        }
      }
    `,
    { id: serviceId },
  );

  const service = data.service;
  if (!service) {
    throw new Error(`Railway service ${serviceId} was not found.`);
  }

  return {
    ...service,
    serviceInstances: (service.serviceInstances?.edges ?? []).map(({ node }) => node),
  };
}

async function fetchDomains({ projectId, serviceId, environmentId }) {
  const data = await railwayQuery(
    `
      query GetDomains($projectId: String!, $serviceId: String!, $environmentId: String!) {
        domains(projectId: $projectId, serviceId: $serviceId, environmentId: $environmentId) {
          serviceDomains {
            id
            domain
            environmentId
            serviceId
            projectId
          }
          customDomains {
            id
            domain
            environmentId
            serviceId
            projectId
          }
        }
      }
    `,
    { projectId, serviceId, environmentId },
  );

  const serviceDomains = (data.domains?.serviceDomains ?? []).map((domain) => ({
    ...domain,
    type: "service",
  }));
  const customDomains = (data.domains?.customDomains ?? []).map((domain) => ({
    ...domain,
    type: "custom",
  }));

  return [...serviceDomains, ...customDomains];
}

async function fetchProjectInventory(projectId, includeDomains = true) {
  const project = await fetchProject(projectId);

  const services = await Promise.all(
    project.services.map(async (service) => {
      const environments = await Promise.all(
        project.environments.map(async (environment) => ({
          environmentId: environment.id,
          environmentName: environment.name,
          domains: includeDomains ? await fetchDomains({ projectId: project.id, serviceId: service.id, environmentId: environment.id }) : [],
        })),
      );

      return {
        id: service.id,
        name: service.name,
        createdAt: service.createdAt,
        updatedAt: service.updatedAt,
        environments,
      };
    }),
  );

  return {
    project: {
      id: project.id,
      name: project.name,
      description: project.description,
      workspaceId: project.workspaceId,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      deletedAt: project.deletedAt,
    },
    environments: project.environments,
    services,
  };
}

async function listAccessibleProjectsOrThrow(workspaceId) {
  const resolvedWorkspaceId = await resolveWorkspaceId(workspaceId);
  const projects = await fetchProjects({ limit: 100, workspaceId: resolvedWorkspaceId });
  if (projects.length === 0) {
    throw new Error(buildScopedProjectsWarning(resolvedWorkspaceId));
  }
  return projects;
}

async function resolveProjectByName(projectName, workspaceId) {
  const projects = await listAccessibleProjectsOrThrow(workspaceId);
  const match = pickNamedMatch(projects, projectName, "project");
  if (!match) {
    throw new Error(`No accessible Railway project matched "${projectName}".`);
  }
  return fetchProject(match.id);
}

async function findDomainMatchesInProject(project, host, selector = {}) {
  const serviceCandidates = selector.serviceId
    ? project.services.filter((service) => service.id === selector.serviceId)
    : selector.serviceName
      ? (() => {
          const match = pickNamedMatch(project.services, selector.serviceName, "service");
          return match ? [match] : [];
        })()
      : project.services;

  if (selector.serviceId && serviceCandidates.length === 0) {
    throw new Error(`Project ${project.name} does not contain service ${selector.serviceId}.`);
  }
  if (selector.serviceName && serviceCandidates.length === 0) {
    throw new Error(`Project ${project.name} does not contain a service matching "${selector.serviceName}".`);
  }

  const environmentCandidates = selector.environmentId
    ? project.environments.filter((environment) => environment.id === selector.environmentId)
    : selector.environmentName
      ? (() => {
          const match = pickNamedMatch(project.environments, selector.environmentName, "environment");
          return match ? [match] : [];
        })()
      : project.environments;

  if (selector.environmentId && environmentCandidates.length === 0) {
    throw new Error(`Project ${project.name} does not contain environment ${selector.environmentId}.`);
  }
  if (selector.environmentName && environmentCandidates.length === 0) {
    throw new Error(`Project ${project.name} does not contain an environment matching "${selector.environmentName}".`);
  }

  const domainChecks = await Promise.all(
    serviceCandidates.flatMap((service) =>
      environmentCandidates.map(async (environment) => {
        const domains = await fetchDomains({
          projectId: project.id,
          serviceId: service.id,
          environmentId: environment.id,
        });
        const domain = domains.find((entry) => normalizeHost(entry.domain) === host);

        return domain
          ? {
              project,
              service,
              environment,
              domain,
              domains,
            }
          : null;
      }),
    ),
  );

  return domainChecks.filter(Boolean);
}

async function resolveByServiceUrl(selector) {
  const host = normalizeHost(selector.serviceUrl);
  if (!host) return null;

  if (selector.projectId) {
    const project = await fetchProject(selector.projectId);
    const matches = await findDomainMatchesInProject(project, host, selector);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new Error(`Multiple Railway targets matched service URL ${selector.serviceUrl}. Please provide a service ID.`);
    }
    return null;
  }

  const projectCandidates = selector.projectName
    ? [await resolveProjectByName(selector.projectName, selector.workspaceId)]
    : await listAccessibleProjectsOrThrow(selector.workspaceId).then((projects) => Promise.all(projects.map((project) => fetchProject(project.id))));

  const matches = (
    await Promise.all(projectCandidates.map((project) => findDomainMatchesInProject(project, host, selector)))
  ).flat();

  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(`Multiple Railway targets matched service URL ${selector.serviceUrl}. Please provide a project or service ID.`);
  }

  return null;
}

async function resolveServiceAcrossProjects(selector) {
  const projectCandidates = selector.projectName
    ? [await resolveProjectByName(selector.projectName, selector.workspaceId)]
    : await listAccessibleProjectsOrThrow(selector.workspaceId).then((projects) => Promise.all(projects.map((project) => fetchProject(project.id))));

  const matches = projectCandidates.flatMap((project) => {
    const service = pickNamedMatch(project.services, selector.serviceName, "service");
    return service ? [{ project, service }] : [];
  });

  if (matches.length === 1) {
    return matches[0];
  }
  if (matches.length > 1) {
    throw new Error(`Multiple Railway services matched "${selector.serviceName}". Please provide a project ID or service ID.`);
  }

  return null;
}

function getInstanceForEnvironment(service, environmentId) {
  return service.serviceInstances.find((instance) => instance.environmentId === environmentId) ?? null;
}

async function resolveTarget(rawSelector = {}, { allowDefaultTarget = true } = {}) {
  const requestedSelector = cleanSelector(rawSelector);
  const selector = hasSelector(requestedSelector)
    ? requestedSelector
    : allowDefaultTarget
      ? cleanSelector(DEFAULT_TARGET)
      : {};

  if (!hasSelector(selector)) {
    throw new Error("No Railway target was provided. Pass IDs/names in the tool call or configure default Railway env vars.");
  }

  let project = null;
  let service = null;
  let environment = null;
  let matchedDomain = null;
  const matchedBy = [];

  if (selector.serviceId) {
    service = await fetchService(selector.serviceId);
    project = await fetchProject(service.projectId);
    matchedBy.push("serviceId");
  }

  if (!project && selector.projectId) {
    project = await fetchProject(selector.projectId);
    matchedBy.push("projectId");
  }

  if (!project && selector.serviceUrl) {
    const urlMatch = await resolveByServiceUrl(selector);
    if (urlMatch) {
      project = urlMatch.project;
      service = await fetchService(urlMatch.service.id);
      environment = urlMatch.environment;
      matchedDomain = urlMatch.domain;
      matchedBy.push("serviceUrl");
    }
  }

  if (!project && selector.serviceName) {
    const serviceMatch = await resolveServiceAcrossProjects(selector);
    if (serviceMatch) {
      project = serviceMatch.project;
      service = await fetchService(serviceMatch.service.id);
      matchedBy.push("serviceName");
    }
  }

  if (!project && selector.projectName) {
    project = await resolveProjectByName(selector.projectName, selector.workspaceId);
    matchedBy.push("projectName");
  }

  if (!project) {
    throw new Error(
      "Unable to resolve a Railway project from the provided selectors. Pass a project/service ID or use a token that can enumerate projects.",
    );
  }

  if (!service) {
    if (selector.serviceId) {
      service = await fetchService(selector.serviceId);
    } else if (selector.serviceName) {
      const match = pickNamedMatch(project.services, selector.serviceName, "service");
      if (!match) {
        throw new Error(`Project ${project.name} does not contain a service matching "${selector.serviceName}".`);
      }
      service = await fetchService(match.id);
      if (!matchedBy.includes("serviceName")) matchedBy.push("serviceName");
    } else if (project.services.length === 1) {
      service = await fetchService(project.services[0].id);
      matchedBy.push("singleService");
    } else {
      throw new Error(`Project ${project.name} has multiple services. Please provide a service ID or service name.`);
    }
  }

  if (service.projectId !== project.id) {
    throw new Error(`Service ${service.name} does not belong to project ${project.name}.`);
  }

  if (!environment) {
    if (selector.environmentId) {
      environment = project.environments.find((entry) => entry.id === selector.environmentId) ?? null;
      if (!environment) {
        throw new Error(`Project ${project.name} does not contain environment ${selector.environmentId}.`);
      }
      matchedBy.push("environmentId");
    } else if (selector.environmentName) {
      environment = pickNamedMatch(project.environments, selector.environmentName, "environment");
      if (!environment) {
        throw new Error(`Project ${project.name} does not contain an environment matching "${selector.environmentName}".`);
      }
      matchedBy.push("environmentName");
    } else if (service.serviceInstances.length === 1) {
      environment =
        project.environments.find((entry) => entry.id === service.serviceInstances[0].environmentId) ??
        { id: service.serviceInstances[0].environmentId, name: "unknown" };
      matchedBy.push("singleEnvironment");
    } else if (project.environments.length === 1) {
      environment = project.environments[0];
      matchedBy.push("singleEnvironment");
    } else {
      throw new Error(`Project ${project.name} has multiple environments. Please provide an environment ID or environment name.`);
    }
  }

  const domains = await fetchDomains({
    projectId: project.id,
    serviceId: service.id,
    environmentId: environment.id,
  });

  if (!matchedDomain && selector.serviceUrl) {
    matchedDomain = domains.find((entry) => normalizeHost(entry.domain) === normalizeHost(selector.serviceUrl)) ?? null;
  }

  const serviceUrl = selector.serviceUrl
    ? cleanString(selector.serviceUrl)
    : matchedDomain
      ? `https://${matchedDomain.domain}`
      : domains[0]
        ? `https://${domains[0].domain}`
        : DEFAULT_TARGET.serviceUrl;

  return {
    project,
    service,
    environment,
    domains,
    serviceUrl,
    latestDeployment: getInstanceForEnvironment(service, environment.id)?.latestDeployment ?? null,
    matchedBy,
  };
}

function formatResolvedTarget(resolved) {
  return {
    project: {
      id: resolved.project.id,
      name: resolved.project.name,
      workspaceId: resolved.project.workspaceId,
    },
    service: {
      id: resolved.service.id,
      name: resolved.service.name,
      projectId: resolved.service.projectId,
    },
    environment: {
      id: resolved.environment.id,
      name: resolved.environment.name,
    },
    matchedBy: resolved.matchedBy,
    serviceUrl: resolved.serviceUrl,
    domains: resolved.domains,
  };
}

function buildServer() {
  const server = new McpServer({ name: "railway-monitor", version: "1.1.0" });

  server.tool(
    "list_projects",
    "List Railway projects accessible to the current API token. Use a personal/workspace Railway token if you want cross-project discovery.",
    {
      workspaceId: z.string().optional().describe("Optional Railway workspace ID"),
      limit: z.number().int().min(1).max(200).default(50).describe("Maximum number of projects to return"),
      includeDeleted: z.boolean().default(false).describe("Include deleted projects"),
    },
    buildTool(async ({ workspaceId, limit, includeDeleted }) => {
      const resolvedWorkspaceId = await resolveWorkspaceId(workspaceId);
      const projects = await fetchProjects({ workspaceId, limit, includeDeleted });
      return {
        workspaceId: resolvedWorkspaceId,
        projectCount: projects.length,
        projects,
        warning: projects.length === 0 ? buildScopedProjectsWarning(resolvedWorkspaceId) : null,
        fetchedAt: new Date().toISOString(),
      };
    }),
  );

  server.tool(
    "describe_project",
    "Describe a Railway project by ID or name, including services, environments, and optional domains.",
    {
      workspaceId: z.string().optional().describe("Optional Railway workspace ID used when resolving by project name"),
      projectId: z.string().optional().describe("Railway project ID"),
      projectName: z.string().optional().describe("Railway project name"),
      includeDomains: z.boolean().default(true).describe("Include domains for each service/environment pair"),
    },
    buildTool(async ({ workspaceId, projectId, projectName, includeDomains }) => {
      let resolvedProjectId = cleanString(projectId);

      if (!resolvedProjectId) {
        if (!cleanString(projectName)) {
          throw new Error("describe_project requires either projectId or projectName.");
        }
        const project = await resolveProjectByName(projectName, workspaceId);
        resolvedProjectId = project.id;
      }

      const inventory = await fetchProjectInventory(resolvedProjectId, includeDomains);
      return {
        ...inventory,
        fetchedAt: new Date().toISOString(),
      };
    }),
  );

  server.tool(
    "resolve_service_target",
    "Resolve a Railway target by IDs, names, or service URL so the agent can pick the correct project/service/environment before querying logs or deployments.",
    TARGET_SELECTOR_SHAPE,
    buildTool(async (selector) => {
      const resolved = await resolveTarget(selector, { allowDefaultTarget: false });
      return {
        resolvedTarget: formatResolvedTarget(resolved),
        latestDeployment: resolved.latestDeployment,
        fetchedAt: new Date().toISOString(),
      };
    }),
  );

  server.tool(
    "health_check",
    "Ping a Railway service URL. HTTP 401/403 still count as reachable because many backends require auth at the root URL.",
    TARGET_SELECTOR_SHAPE,
    buildTool(async (selector) => {
      const resolved = await resolveTarget(selector);
      const startedAt = Date.now();

      try {
        const res = await fetch(resolved.serviceUrl, {
          method: "GET",
          signal: AbortSignal.timeout(10000),
        });
        const responseTimeMs = Date.now() - startedAt;
        const authRequired = res.status === 401 || res.status === 403;
        const reachable = res.status < 500;

        return {
          resolvedTarget: formatResolvedTarget(resolved),
          status: res.status,
          statusText: res.statusText || null,
          responseTimeMs,
          url: resolved.serviceUrl,
          reachable,
          healthy: reachable,
          authRequired,
          checkedAt: new Date().toISOString(),
        };
      } catch (error) {
        return {
          resolvedTarget: formatResolvedTarget(resolved),
          url: resolved.serviceUrl,
          reachable: false,
          healthy: false,
          error: error instanceof Error ? error.message : String(error),
          checkedAt: new Date().toISOString(),
        };
      }
    }),
  );

  server.tool(
    "get_service_status",
    "Get deployment status for a Railway service. You can target the service by ID, by name, or by matching a public service URL.",
    TARGET_SELECTOR_SHAPE,
    buildTool(async (selector) => {
      const resolved = await resolveTarget(selector);
      const instance = getInstanceForEnvironment(resolved.service, resolved.environment.id);

      return {
        resolvedTarget: formatResolvedTarget(resolved),
        latestDeployment: instance?.latestDeployment ?? null,
        numReplicas: instance?.numReplicas ?? null,
        startCommand: instance?.startCommand ?? null,
        checkedAt: new Date().toISOString(),
      };
    }),
  );

  server.tool(
    "get_recent_deployments",
    "List recent deployments for a Railway service/environment. Optional selectors let the agent choose the right target first.",
    {
      ...TARGET_SELECTOR_SHAPE,
      limit: z.number().int().min(1).max(20).default(5).describe("Number of recent deployments to return"),
    },
    buildTool(async ({ limit, ...selector }) => {
      const resolved = await resolveTarget(selector);
      const data = await railwayQuery(
        `
          query RecentDeployments($serviceId: String!, $environmentId: String!, $first: Int!) {
            deployments(input: { serviceId: $serviceId, environmentId: $environmentId }, first: $first) {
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
        `,
        {
          serviceId: resolved.service.id,
          environmentId: resolved.environment.id,
          first: limit,
        },
      );

      const deployments = (data.deployments?.edges ?? []).map(({ node }) => ({
        id: node.id,
        status: node.status,
        createdAt: node.createdAt,
        updatedAt: node.updatedAt,
        url: node.url,
        commitMessage: node.meta?.commitMessage ?? null,
        commitHash: node.meta?.commitHash ?? null,
        branch: node.meta?.branch ?? null,
        repo: node.meta?.repo ?? null,
        rootDirectory: node.meta?.rootDirectory ?? null,
      }));

      return {
        resolvedTarget: formatResolvedTarget(resolved),
        deployments,
        fetchedAt: new Date().toISOString(),
      };
    }),
  );

  server.tool(
    "get_service_logs",
    "Fetch log lines from the active Railway deployment for a service/environment. Supports optional time bounds and text filtering.",
    {
      ...TARGET_SELECTOR_SHAPE,
      limit: z.number().int().min(10).max(500).default(100).describe("Maximum number of log lines to return"),
      filter: z.string().optional().describe("Optional text filter"),
      startDate: z.string().optional().describe("Optional ISO timestamp lower bound"),
      endDate: z.string().optional().describe("Optional ISO timestamp upper bound"),
      deploymentId: z.string().optional().describe("Optional deployment ID override"),
    },
    buildTool(async ({ limit, filter, startDate, endDate, deploymentId, ...selector }) => {
      const resolved = await resolveTarget(selector);
      const activeDeploymentId =
        cleanString(deploymentId) ?? getInstanceForEnvironment(resolved.service, resolved.environment.id)?.latestDeployment?.id;

      if (!activeDeploymentId) {
        throw new Error("No active deployment was found for the resolved Railway target.");
      }

      const data = await railwayQuery(
        `
          query DeploymentLogs(
            $deploymentId: String!
            $limit: Int
            $filter: String
            $startDate: DateTime
            $endDate: DateTime
          ) {
            deploymentLogs(
              deploymentId: $deploymentId
              limit: $limit
              filter: $filter
              startDate: $startDate
              endDate: $endDate
            ) {
              timestamp
              message
              severity
            }
          }
        `,
        {
          deploymentId: activeDeploymentId,
          limit,
          filter: cleanString(filter),
          startDate: cleanString(startDate),
          endDate: cleanString(endDate),
        },
      );

      const logs = data.deploymentLogs ?? [];

      return {
        resolvedTarget: formatResolvedTarget(resolved),
        deploymentId: activeDeploymentId,
        logCount: logs.length,
        filter: cleanString(filter),
        startDate: cleanString(startDate),
        endDate: cleanString(endDate),
        logs,
        fetchedAt: new Date().toISOString(),
      };
    }),
  );

  server.tool(
    "get_environment_info",
    "Get Railway environment variable keys for a target project/service/environment. Values are never returned.",
    TARGET_SELECTOR_SHAPE,
    buildTool(async (selector) => {
      const resolved = await resolveTarget(selector);
      const data = await railwayQuery(
        `
          query EnvironmentVariables($projectId: String!, $environmentId: String!, $serviceId: String) {
            variables(projectId: $projectId, environmentId: $environmentId, serviceId: $serviceId)
          }
        `,
        {
          projectId: resolved.project.id,
          environmentId: resolved.environment.id,
          serviceId: resolved.service.id,
        },
      );

      const keys = Object.keys(data.variables ?? {}).sort();

      return {
        resolvedTarget: formatResolvedTarget(resolved),
        environmentVariableCount: keys.length,
        keys,
        note: "Values are intentionally omitted for security.",
        fetchedAt: new Date().toISOString(),
      };
    }),
  );

  return server;
}

app.post("/mcp", async (req, res) => {
  try {
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    await server.close();
  } catch (error) {
    console.error("MCP error:", error);
    if (!res.headersSent) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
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
