"use client";

import { Label } from "@/components/ui/label";
import { MultiSelect, type MultiSelectOption } from "@/components/ui/multi-select";
import { validatePermissionList } from "@/lib/gateway-credentials/permission-list";
import { datasetReach, unusedClaims, type KeyPolicy } from "@/lib/gateway-credentials/key-policy";

/** Roles and scopes a key carries: picked from the release, plus any added by hand. */
export interface KeyClaims {
  readonly roles: readonly string[];
  readonly scopes: readonly string[];
}

export const NO_CLAIMS: KeyClaims = { roles: [], scopes: [] };

const list = (values: readonly string[]) => values.join(", ");

/** A role or scope typed into the dropdown, checked as a saved list would be. */
const addable = (text: string) => validatePermissionList(text) === true && !text.includes(",");

/**
 * Whether there's anything for a key's access to choose: the release asks for
 * roles or scopes, a surface offers its own (MCP), or the key already has some.
 */
export function hasKeyAccessChoices(
  policy: KeyPolicy | null,
  value: KeyClaims,
  extraScopes: readonly MultiSelectOption[] = [],
) {
  return Boolean(
    policy?.roles.length ||
    policy?.scopes.length ||
    extraScopes.length ||
    value.roles.length ||
    value.scopes.length,
  );
}

/**
 * What a key may reach in the active release: the roles and scopes
 * its datasets ask for, each a dropdown (one not published yet can be typed
 * in), and, only when the choice leaves some out, which datasets it can't
 * call and why.
 */
export function KeyAccessFields({
  policy,
  value,
  onChange,
  disabled,
  idPrefix,
  extraScopes = [],
}: {
  /** The active release's access; null before anything is published. */
  policy: KeyPolicy | null;
  value: KeyClaims;
  onChange: (next: KeyClaims) => void;
  disabled: boolean;
  idPrefix: string;
  /** Scopes a surface offers besides the release's, e.g. MCP's. */
  extraScopes?: readonly MultiSelectOption[];
}) {
  const roles = (policy?.roles ?? []).map((role) => ({ value: role }));
  const scopes = [
    ...extraScopes,
    ...(policy?.scopes ?? [])
      .filter((scope) => !extraScopes.some((extra) => extra.value === scope))
      .map((scope) => ({ value: scope })),
  ];
  const reach = policy ? datasetReach(policy, value.roles, value.scopes) : null;
  const unused = policy ? unusedClaims(policy, value.roles, value.scopes) : null;
  const unusedNames = unused
    ? [...unused.roles, ...unused.scopes].filter(
        (claim) => !extraScopes.some((extra) => extra.value === claim),
      )
    : [];

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-roles`}>Roles</Label>
          <MultiSelect
            id={`${idPrefix}-roles`}
            ariaLabel="Roles"
            options={roles}
            value={value.roles}
            onChange={(next) => onChange({ ...value, roles: next })}
            disabled={disabled}
            canAdd={addable}
            searchPlaceholder="Search roles"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-scopes`}>Scopes</Label>
          <MultiSelect
            id={`${idPrefix}-scopes`}
            ariaLabel="Scopes"
            options={scopes}
            value={value.scopes}
            onChange={(next) => onChange({ ...value, scopes: next })}
            disabled={disabled}
            canAdd={addable}
            searchPlaceholder="Search scopes"
          />
        </div>
      </div>
      {/* Only what the choice leaves out: a key that can call everything needs no list. */}
      {reach?.blocked.length || unusedNames.length ? (
        <div
          aria-live="polite"
          aria-label="What this key can't call"
          className="space-y-1 text-base text-muted-foreground"
        >
          {reach?.blocked.length ? (
            <>
              <p>
                Can&apos;t call {reach.blocked.length} of {policy?.datasets.length} datasets:
              </p>
              <ul className="space-y-0.5 pl-4">
                {reach.blocked.map(({ dataset, missingRoles, missingScopes }) => (
                  <li key={dataset.name} className="list-disc">
                    <span className="font-mono text-foreground">{dataset.name}</span> needs{" "}
                    {[
                      missingRoles.length ? `role ${list(missingRoles)}` : null,
                      missingScopes.length ? `scope ${list(missingScopes)}` : null,
                    ]
                      .filter(Boolean)
                      .join(" and ")}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {unusedNames.length ? (
            <p className="text-warning">
              No published dataset uses <span className="font-mono">{list(unusedNames)}</span>, so
              it grants nothing until a release asks for it.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
