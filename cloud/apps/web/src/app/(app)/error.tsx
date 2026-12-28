"use client";

import { RouteError, type RouteErrorProps } from "@/components/app/route-error";

/** Inside the workspace, so the navigation stays and the rest of the app is one click away. */
export default function WorkspaceError(props: RouteErrorProps) {
  return <RouteError {...props} />;
}
