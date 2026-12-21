import * as React from "react";

import { cn } from "./utils";

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      aria-hidden="true"
      // A soft band sweeps over it (motion.css); still when motion is reduced.
      className={cn("hq-sweep rounded-md bg-border text-foreground", className)}
      {...props}
    />
  );
}

export { Skeleton };
