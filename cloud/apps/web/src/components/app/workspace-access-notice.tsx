/** Shown on data model, deployment, log and API pages to roles without `workspace:view`. */
export function WorkspaceAccessNotice() {
  return (
    <p className="px-4 py-5 text-base text-muted-foreground">
      Your role doesn&apos;t include the data model, deployments, logs or APIs. Ask an organisation
      admin if you need access.
    </p>
  );
}
