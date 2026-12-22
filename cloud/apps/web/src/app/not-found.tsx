import Link from "next/link";

import { RouteProblem } from "@/components/app/route-problem";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <div className="flex h-dvh flex-col">
      <RouteProblem
        title="Page not found"
        actions={
          <Button asChild size="sm">
            <Link href="/">Go to the start</Link>
          </Button>
        }
      >
        <p>
          Nothing lives at this address. It may have been renamed or deleted, or it may belong to a
          project you are not a member of.
        </p>
      </RouteProblem>
    </div>
  );
}
