export function executionPath(basePath: string, endpointPath: string) {
  return `${basePath.replace(/\/$/, "")}/${endpointPath.replace(/^\/+/, "")}`;
}
