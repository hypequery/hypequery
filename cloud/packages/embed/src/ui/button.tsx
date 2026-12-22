"use client";

import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { RiLoader4Line as LoaderCircle } from "@remixicon/react";

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";

import { cn } from "./utils";

const buttonVariants = cva(
  "inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-default disabled:pointer-events-none aria-disabled:cursor-default aria-disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        outline: "border border-border-strong bg-card hover:bg-accent-soft text-foreground",
        secondary: "bg-secondary text-secondary-foreground hover:bg-accent-soft",
        ghost: "text-foreground hover:bg-accent-soft hover:text-foreground",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 rounded-md px-4 text-base",
        sm: "h-8 rounded-md px-3 text-base",
        lg: "h-10 rounded-md px-6",
        icon: "h-9 w-9 rounded-md",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

type ButtonBaseProps = React.ButtonHTMLAttributes<HTMLButtonElement> &
  Omit<VariantProps<typeof buttonVariants>, "size"> & {
    asChild?: boolean;
    loading?: boolean;
    loadingText?: string;
  };
type ButtonSize = VariantProps<typeof buttonVariants>["size"];

// An icon-sized control cannot be created without its tooltip in TypeScript.
export type ButtonProps = ButtonBaseProps &
  ({ size: "icon"; tooltip: string } | { size?: Exclude<ButtonSize, "icon">; tooltip?: string });
export type IconButtonProps = ButtonBaseProps & { tooltip: string };

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant,
      size,
      asChild = false,
      loading = false,
      loadingText,
      disabled,
      children,
      tooltip,
      title,
      "aria-label": ariaLabel,
      ...props
    },
    ref,
  ) => {
    const Comp = asChild ? Slot : "button";
    const button = (
      <Comp
        className={cn(
          buttonVariants({ variant, size, className }),
          // A disabled button with a reason (`title`) still takes hover, so the reason shows;
          // it stays disabled, so it takes no click.
          title && !tooltip && "disabled:pointer-events-auto",
        )}
        ref={ref}
        aria-busy={loading || undefined}
        aria-label={ariaLabel ?? tooltip}
        title={tooltip ? undefined : title}
        disabled={asChild ? undefined : disabled || loading}
        {...props}
      >
        {asChild ? (
          children
        ) : (
          <>
            {loading ? <LoaderCircle className="animate-spin" /> : null}
            {/* The label stays beside the spinner, so a busy button never turns into a bare loader. */}
            {loading ? (loadingText ?? children) : children}
          </>
        )}
      </Comp>
    );
    if (!tooltip) return button;
    return (
      <TooltipProvider delayDuration={150}>
        <Tooltip>
          <TooltipTrigger asChild>
            {disabled || loading ? (
              <span
                tabIndex={0}
                role="group"
                aria-label={ariaLabel ?? tooltip}
                className="inline-flex shrink-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {button}
              </span>
            ) : (
              button
            )}
          </TooltipTrigger>
          <TooltipContent>{tooltip}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  },
);
Button.displayName = "Button";

const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>((props, ref) => (
  <Button {...props} size="icon" ref={ref} />
));
IconButton.displayName = "IconButton";

export { Button, IconButton, buttonVariants };
