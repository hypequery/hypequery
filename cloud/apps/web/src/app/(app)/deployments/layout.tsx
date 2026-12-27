import type { ReactNode } from "react";
import { DeploymentsNavigation } from "@/components/deployments/deployments-navigation";

export default function DeploymentsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <DeploymentsNavigation>{children}</DeploymentsNavigation>
    </div>
  );
}
