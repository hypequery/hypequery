"use client";
import { ResizableSidebar } from "@/components/ui/resizable-sidebar";
import { APIS_SIDEBAR_KEY } from "@/lib/client/workspace-sidebars";
import { EndpointNavigation } from "./endpoint-navigation";
import { TestKeyButton } from "@/components/credentials/test-key-button";

import { useState } from "react";
import Link from "next/link";
import { RiCodeSSlashLine as Code2 } from "@remixicon/react";

import { LiveDataNotice } from "@/components/app/live-data-notice";
import { DeployReleaseDialog } from "@/components/deployments/deploy-release-dialog";
import { EmptyReleaseState } from "@/components/deployments/empty-release-state";
import { Button } from "@/components/ui/button";
import { createEndpointInputExample } from "@/lib/api-explorer/model";
import { createResponseType } from "@/lib/api-explorer/response-type";
import type { CloudGatewayRegistry } from "@/lib/endpoints/gateway-contract";
import { EndpointDetails } from "./endpoint-details";
import { RequestRunner } from "./request-runner";
import type { GitHubActionsDeploymentTarget } from "@/lib/deployments/github-actions";

function EmptyExplorer({
  hasActiveRelease,
  target,
  canDeploy,
}: {
  hasActiveRelease: boolean;
  target: GitHubActionsDeploymentTarget;
  canDeploy: boolean;
}) {
  if (!hasActiveRelease) {
    return (
      <EmptyReleaseState icon={Code2} target={target} canDeploy={canDeploy} className="flex-1" />
    );
  }
  return (
    <div className="flex flex-1 items-center justify-center px-6 py-16">
      <div className="max-w-sm text-center">
        <div className="mx-auto flex size-10 items-center justify-center rounded-full bg-bg-alt text-text-dim">
          <Code2 />
        </div>
        <h2 className="mt-4 text-lg font-medium text-foreground">No APIs in this deployment</h2>
        <p className="mt-2 text-base leading-relaxed text-muted-foreground">
          Publish a dataset endpoint and deploy again. It will appear here automatically.
        </p>
        {canDeploy ? (
          <DeployReleaseDialog target={target} triggerClassName="mt-5 text-base" />
        ) : (
          <Button asChild variant="outline" size="sm" className="mt-5 text-base">
            <Link href="/deployments">View deployments</Link>
          </Button>
        )}
      </div>
    </div>
  );
}

export function ApiExplorer({
  registry,
  selectedEndpointKey,
  releaseIdentity,
  connectionConfigured,
  canConfigure,
  canDeploy,
  target,
  customerOrigin,
  canManageKeys = false,
}: {
  registry: CloudGatewayRegistry;
  selectedEndpointKey?: string;
  releaseIdentity?: string;
  connectionConfigured: boolean;
  canConfigure: boolean;
  canDeploy: boolean;
  target: GitHubActionsDeploymentTarget;
  /** Where apps call this project's APIs, for a test key's first request. */
  customerOrigin?: string;
  canManageKeys?: boolean;
}) {
  const initialKey = registry.endpoints.some((item) => item.key === selectedEndpointKey)
    ? (selectedEndpointKey ?? "")
    : (registry.endpoints[0]?.key ?? "");
  const initialEndpoint = registry.endpoints.find((item) => item.key === initialKey);
  const initialInput = initialEndpoint ? createEndpointInputExample(initialEndpoint) : undefined;
  const [selectedKey, setSelectedKey] = useState(initialKey);
  const [playgroundInput, setPlaygroundInput] = useState(
    initialInput === undefined ? "" : JSON.stringify(initialInput, null, 2),
  );
  const [requested, setRequested] = useState({
    endpoints: registry.endpoints,
    key: selectedEndpointKey,
  });
  if (requested.endpoints !== registry.endpoints || requested.key !== selectedEndpointKey) {
    setRequested({ endpoints: registry.endpoints, key: selectedEndpointKey });
    if (
      selectedEndpointKey &&
      registry.endpoints.some((item) => item.key === selectedEndpointKey)
    ) {
      setSelectedKey(selectedEndpointKey);
    }
  }
  const selected =
    registry.endpoints.find((item) => item.key === selectedKey) ?? registry.endpoints[0];
  // Reset the example only when the endpoint changes, not on every re-render
  // that produces a new `selected` object for the same endpoint.
  const [exampleKey, setExampleKey] = useState(selected?.key);
  if (selected && selected.key !== exampleKey) {
    setExampleKey(selected.key);
    const example = createEndpointInputExample(selected);
    setPlaygroundInput(example === undefined ? "" : JSON.stringify(example, null, 2));
  }
  let parsedInput: unknown;
  try {
    parsedInput = JSON.parse(playgroundInput);
  } catch {
    parsedInput = null;
  }
  const currentInput =
    typeof parsedInput === "object" && parsedInput !== null && !Array.isArray(parsedInput)
      ? (parsedInput as Record<string, unknown>)
      : {};
  const selectedDimensions = Array.isArray(currentInput.dimensions)
    ? currentInput.dimensions.filter((item): item is string => typeof item === "string")
    : [];
  const selectedMeasures = Array.isArray(currentInput.measures)
    ? currentInput.measures.filter((item): item is string => typeof item === "string")
    : [];

  function toggleQueryOption(kind: "dimensions" | "measures", name: string) {
    setPlaygroundInput((current) => {
      let value: unknown;
      try {
        value = JSON.parse(current);
      } catch {
        value = selected ? createEndpointInputExample(selected) : {};
      }
      if (typeof value !== "object" || value === null || Array.isArray(value)) value = {};
      const input = value as Record<string, unknown>;
      const options = Array.isArray(input[kind])
        ? (input[kind] as unknown[]).filter(
            (option): option is string => typeof option === "string",
          )
        : [];
      if (options.includes(name)) {
        return JSON.stringify(
          { ...input, [kind]: options.filter((option) => option !== name) },
          null,
          2,
        );
      }
      options.push(name);
      return JSON.stringify({ ...input, [kind]: options }, null, 2);
    });
  }

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      {/* The same resizable sidebar as the Data Model: every API, searchable. */}
      {registry.endpoints.length ? (
        <ResizableSidebar storageKey={APIS_SIDEBAR_KEY} label="API sidebar">
          <EndpointNavigation
            endpoints={registry.endpoints}
            selectedKey={selected?.key ?? ""}
            onSelect={(endpoint) => {
              setSelectedKey(endpoint.key);
              // Shareable: the URL names the API, without a navigation.
              window.history.replaceState(
                null,
                "",
                `/apis?api=${encodeURIComponent(endpoint.key)}`,
              );
            }}
          />
        </ResizableSidebar>
      ) : null}
      <div className="flex h-full min-h-[38rem] min-w-0 flex-1 flex-col">
        {!connectionConfigured ? (
          <LiveDataNotice canConfigure={canConfigure} className="shrink-0" />
        ) : null}
        {!selected ? (
          <EmptyExplorer
            hasActiveRelease={Boolean(releaseIdentity)}
            target={target}
            canDeploy={canDeploy}
          />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto xl:grid xl:grid-cols-[minmax(0,1fr)_22rem] xl:overflow-hidden">
            <EndpointDetails
              key={`details-${selected.key}`}
              endpoint={selected}
              basePath={registry.basePath}
              customerOrigin={customerOrigin}
              responseType={createResponseType(selected, selectedDimensions, selectedMeasures)}
              selectedDimensions={selectedDimensions}
              selectedMeasures={selectedMeasures}
              onToggleOption={toggleQueryOption}
            />
            <div className="min-w-0 xl:min-h-0 xl:overflow-y-auto">
              <RequestRunner
                key={`runner-${selected.key}`}
                endpoint={selected}
                basePath={registry.basePath}
                input={playgroundInput}
                onInputChange={setPlaygroundInput}
                canTestAsCustomer={canManageKeys}
              />
              {/* From your own code: a short-lived key and the same request, ready to run. */}
              {canManageKeys && customerOrigin ? (
                <section
                  aria-label="Call it from your code"
                  className="space-y-2 border-t border-border p-4"
                >
                  <p className="text-base font-medium text-foreground">Call it from your code</p>
                  <TestKeyButton
                    key={selected.key}
                    example={{
                      url: `${customerOrigin}${selected.path}`,
                      dataset: selected.name,
                      measure:
                        selected.responseFields.find((field) => field.type === "scalar")?.name ??
                        null,
                      scoped: selected.hasTenant,
                    }}
                  />
                </section>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
