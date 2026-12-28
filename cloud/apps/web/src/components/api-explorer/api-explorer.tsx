"use client";
import { useState } from "react";
import Link from "next/link";
import { RiCodeSSlashLine as Code2 } from "@remixicon/react";
import { LiveDataNotice } from "@/components/app/live-data-notice";
import { TestKeyButton } from "@/components/credentials/test-key-button";
import { DeployReleaseDialog } from "@/components/deployments/deploy-release-dialog";
import { EmptyReleaseState } from "@/components/deployments/empty-release-state";
import { Button } from "@/components/ui/button";
import { ResizableSidebar } from "@/components/ui/resizable-sidebar";
import { exampleInput, selectedOptions, toggleOption } from "@/lib/api-explorer/playground-input";
import { createResponseType } from "@/lib/api-explorer/response-type";
import { APIS_SIDEBAR_KEY } from "@/lib/client/workspace-sidebars";
import type { GitHubActionsDeploymentTarget } from "@/lib/deployments/github-actions";
import type { CloudGatewayRegistry } from "@/lib/endpoints/gateway-contract";
import { EndpointDetails } from "./endpoint-details";
import { EndpointNavigation } from "./endpoint-navigation";
import { RequestRunner } from "./request-runner";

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
  const [selectedKey, setSelectedKey] = useState(initialKey);
  const [playgroundInput, setPlaygroundInput] = useState(() =>
    exampleInput(registry.endpoints.find((item) => item.key === initialKey)),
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
    setPlaygroundInput(exampleInput(selected));
  }
  const options = selectedOptions(playgroundInput);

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
              responseType={createResponseType(selected, options.dimensions, options.measures)}
              selectedDimensions={options.dimensions}
              selectedMeasures={options.measures}
              onToggleOption={(kind, name) =>
                setPlaygroundInput((current) =>
                  toggleOption(current, exampleInput(selected), kind, name),
                )
              }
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
                      dimension: selected.responseFields[0]?.name ?? null,
                      scoped: selected.hasTenant,
                    }}
                    roles={selected.requiredRoles ?? []}
                    scopes={selected.requiredScopes ?? []}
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
