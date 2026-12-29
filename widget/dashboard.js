// Keep in sync with odh-dashboard's ProjectSectionID and frontend/src/routes.
const sections = new Map(Object.entries({
  overview: 'Overview', workbenches: 'Workbenches', 'workbenches-v2': 'Workspaces',
  'cluster-storages': 'Cluster storage', connections: 'Connections', 'model-server': 'Deployments',
  'pipelines-projects': 'Pipelines', permissions: 'Permissions', roles: 'Roles',
  settings: 'Settings', 'feature-store-integration': 'Feature Store',
}));

const pages = new Map([
  ['', 'Dashboard home'],
  ['/applications/enabled', 'Enabled applications'],
  ['/applications/explore', 'Explore applications'],
  ['/learning-resources', 'Learning resources'],
  ['/projects', 'Projects'],
  ['/settings/cluster/general', 'Cluster settings'],
  ['/settings/cluster/storage-classes', 'Storage classes'],
  ['/settings/environment-setup/workbench-images', 'Workbench images'],
  ['/settings/environment-setup/connection-types', 'Connection types'],
  ['/settings/user-management', 'User management'],
]);

const routes = [
  ['/develop-train/pipelines/definitions', 'Pipelines'],
  ['/develop-train/pipelines/runs', 'Pipeline runs'],
  ['/develop-train/pipelines/artifacts', 'Artifacts'],
  ['/develop-train/pipelines/executions', 'Executions'],
  ['/develop-train/experiments', 'Experiments'],
  ['/ai-hub/models/deployments', 'Model deployments'],
];

function page(label, project) {
  if (project && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(project)) {
    return `${label} · Project ${project}`;
  }
  return `${label} · No project identified`;
}

export function dashboardPage({ pathname, search }) {
  const params = new URLSearchParams(search);
  const path = pathname.replace(/\/$/, '');
  if (pages.has(path)) return page(pages.get(path));
  if (path.startsWith('/projects/')) {
    const [, , project, child] = path.split('/');
    if (child === 'spawner') return page('Workbench setup', project);
    const section = child || params.get('section') || 'overview';
    return page(sections.get(section) || 'Project details', project);
  }
  for (const [base, label] of routes) {
    if (path === base || path.startsWith(base + '/')) {
      return page(label, path.slice(base.length + 1).split('/')[0]);
    }
  }
  if (/^\/develop-train\/mlflow\/experiments(?:\/|$)/.test(path)) {
    return page('MLflow experiments', params.get('workspace'));
  }
  if (/^\/ai-hub\/models\/catalog(?:\/|$)/.test(path)) return page('Model catalog');
  if (/^\/ai-hub\/models\/registry(?:\/|$)/.test(path)) return page('Model registry');
  return page('Unknown page');
}
