"use client";

import type { ReactNode } from "react";
import type { CloudGatewayRegistryEndpoint } from "@/lib/endpoints/gateway-contract";
import { SectionHeading } from "@/components/ui/page-section";
import { cn } from "@/lib/utils";

function methodClass(method: string) {
  if (method === "GET") return "bg-success-soft text-success";
  if (method === "POST") return "bg-accent-soft text-accent";
  if (method === "DELETE") return "bg-destructive/10 text-destructive";
  return "bg-bg-alt text-muted-foreground";
}

export function MethodBadge({ method }: { method: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 min-w-11 items-center justify-center rounded px-1.5 font-mono text-base font-semibold tracking-[0.05em]",
        methodClass(method),
      )}
    >
      {method}
    </span>
  );
}

export function ApiSectionHeading({
  title,
  trailing,
  id,
}: {
  title: string;
  trailing?: ReactNode;
  id?: string;
}) {
  return <SectionHeading id={id} title={title} actions={trailing} />;
}

export function endpointDescription(endpoint: CloudGatewayRegistryEndpoint) {
  return (
    endpoint.description ?? endpoint.summary ?? `Execute the ${endpoint.name} analytics query.`
  );
}
