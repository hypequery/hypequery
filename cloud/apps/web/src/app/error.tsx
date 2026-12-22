"use client";

import { RouteError, type RouteErrorProps } from "@/components/app/route-error";

/** Any page outside the workspace: sign-in, onboarding, an embed frame. */
export default function AppError(props: RouteErrorProps) {
  return (
    <div className="flex h-dvh flex-col">
      <RouteError {...props} />
    </div>
  );
}
