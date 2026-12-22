import type { ComponentProps } from "react";
import { RiSearchLine as Search } from "@remixicon/react";
import { Input } from "./input";
import { cn } from "./utils";

export function SearchInput({ className, ...props }: ComponentProps<typeof Input>) {
  return (
    <div className="relative min-w-0 w-full">
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-text-dim"
      />
      <Input type="search" className={cn("pl-9 text-base", className)} {...props} />
    </div>
  );
}
