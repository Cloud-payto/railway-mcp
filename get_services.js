import fs from "fs";

const RAILWAY_API_URL = "https://backboard.railway.app/graphql/v2";

function readFallbackToken() {
  try {
    const config = JSON.parse(fs.readFileSync("./railway_config.json", "utf8"));
    return config.user?.token ?? null;
  } catch {
    return null;
  }
}

function readFallbackProjectId() {
  try {
    const config = JSON.parse(fs.readFileSync("./railway_config.json", "utf8"));
    const firstProject = Object.values(config.projects ?? {})[0];
    return firstProject?.project ?? null;
  } catch {
    return null;
  }
}

async function railwayQuery(token, query, variables = {}) {
  const res = await fetch(RAILWAY_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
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

async function resolveWorkspaceId(token, workspaceId, projectId) {
  if (workspaceId) return workspaceId;
  if (!projectId) return null;

  const data = await railwayQuery(
    token,
    `
      query ProjectWorkspace($id: String!) {
        project(id: $id) {
          workspaceId
        }
      }
    `,
    { id: projectId },
  );

  return data.project?.workspaceId ?? null;
}

async function showProject(token, projectId) {
  const data = await railwayQuery(
    token,
    `
      query ProjectInventory($id: String!) {
        project(id: $id) {
          id
          name
          workspaceId
          environments {
            edges {
              node {
                id
                name
              }
            }
          }
          services {
            edges {
              node {
                id
                name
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
    console.log(`No project found for ${projectId}`);
    return;
  }

  console.log(`Project: ${project.name} (${project.id})`);
  console.log(`Workspace: ${project.workspaceId ?? "unknown"}`);
  console.log("Environments:");
  for (const { node } of project.environments.edges) {
    console.log(`  - ${node.name}: ${node.id}`);
  }
  console.log("Services:");
  for (const { node } of project.services.edges) {
    console.log(`  - ${node.name}: ${node.id}`);
  }
}

async function listProjects(token, workspaceId) {
  const data = await railwayQuery(
    token,
    `
      query ListProjects($workspaceId: String) {
        projects(first: 100, workspaceId: $workspaceId) {
          edges {
            node {
              id
              name
              workspaceId
            }
          }
        }
      }
    `,
    { workspaceId: workspaceId ?? null },
  );

  const projects = data.projects?.edges ?? [];
  if (projects.length === 0) {
    console.log(
      "No projects were returned. This usually means the token is project-scoped. Pass a project ID to inspect directly or use a personal/workspace Railway token.",
    );
    return;
  }

  for (const { node } of projects) {
    console.log(`Project: ${node.name} (${node.id})`);
    console.log(`Workspace: ${node.workspaceId ?? "unknown"}`);
    console.log("-----------");
  }
}

async function main() {
  const token = process.env.RAILWAY_API_TOKEN || readFallbackToken();
  if (!token) {
    throw new Error("Set RAILWAY_API_TOKEN or add railway_config.json with a user token.");
  }

  const projectId = process.env.RAILWAY_PROJECT_ID || process.argv[2] || null;
  const fallbackProjectId = readFallbackProjectId();
  const workspaceId = await resolveWorkspaceId(token, process.env.RAILWAY_WORKSPACE_ID || null, projectId || fallbackProjectId);

  if (projectId) {
    await showProject(token, projectId);
    return;
  }

  await listProjects(token, workspaceId);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
