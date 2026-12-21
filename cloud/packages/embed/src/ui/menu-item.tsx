"use client";

import * as React from "react";

import { cn } from "./utils";

/**
 * A row in a popover menu (answer actions, tile and chat options): an icon
 * and a label, full width. The app and the embed use it for every such menu.
 */
const MenuItem = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { destructive?: boolean }
>(({ className, destructive = false, type = "button", ...props }, ref) => (
  <button
    ref={ref}
    type={type}
    className={cn(
      "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-base outline-none hover:bg-accent-soft focus-visible:bg-accent-soft disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:shrink-0",
      destructive ? "text-destructive [&_svg]:text-destructive" : "[&_svg]:text-muted-foreground",
      className,
    )}
    {...props}
  />
));
MenuItem.displayName = "MenuItem";

export { MenuItem };
