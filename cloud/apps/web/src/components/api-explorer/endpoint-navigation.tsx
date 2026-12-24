"use client";

import { useMemo, useState } from "react";
import { SidebarNavigation } from "@/components/ui/content-sidebar";
import { SearchInput } from "@/components/ui/search-input";
import type { CloudGatewayRegistryEndpoint } from "@/lib/endpoints/gateway-contract";
import { MethodBadge } from "./api-explorer-shared";

export function EndpointNavigation({
  endpoints,
  selectedKey,
  onSelect,
}: {
  endpoints: readonly CloudGatewayRegistryEndpoint[];
  selectedKey: string;
  onSelect: (endpoint: CloudGatewayRegistryEndpoint) => void;
}) {
  const [search, setSearch] = useState("");
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return endpoints;
    return endpoints.filter((endpoint) =>
      [endpoint.name, endpoint.path, endpoint.summary, ...endpoint.tags]
        .filter(Boolean)
        .some((value) => value?.toLowerCase().includes(query)),
    );
  }, [endpoints, search]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-border p-3">
        <SearchInput
          aria-label="Search APIs"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search APIs…"
          className="h-8"
        />
      </div>

      <SidebarNavigation
        label="API endpoints"
        className="min-h-0 flex-1"
        emptyMessage="No matching APIs."
        items={filtered.map((endpoint) => ({
          id: endpoint.key,
          label: endpoint.name,
          active: endpoint.key === selectedKey,
          leading: <MethodBadge method={endpoint.method} />,
          onSelect: () => onSelect(endpoint),
        }))}
      />
    </div>
  );
}
