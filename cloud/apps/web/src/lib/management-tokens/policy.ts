import { can } from "@/lib/organizations/capabilities";

export function canAuthorizeCli(role: string | undefined) {
  return can(role, "cli:authorize");
}
