import { RiAddLine as Plus } from "@remixicon/react";
import { Button, IconButton, type ButtonProps, type IconButtonProps } from "./button";

/** Compile-time regression checks: removing the constraint makes tsc fail. */
export function iconButtonTypeContract() {
  const icon = (
    <IconButton tooltip="Add dataset">
      <Plus />
    </IconButton>
  );
  const button = (
    <Button size="icon" tooltip="Add dataset">
      <Plus />
    </Button>
  );
  const text = <Button>Add dataset</Button>;
  // @ts-expect-error Every IconButton requires tooltip text.
  const missing: IconButtonProps = {};
  // @ts-expect-error A title or aria-label does not replace the shared tooltip.
  const nativeTitle: IconButtonProps = { title: "Add", "aria-label": "Add" };
  // @ts-expect-error Bare icon-sized Buttons cannot bypass the contract.
  const bare: ButtonProps = { size: "icon" };
  // @ts-expect-error Disabled icon controls still require an explanation.
  const disabled: IconButtonProps = { disabled: true };
  return [icon, button, text, missing, nativeTitle, bare, disabled];
}
