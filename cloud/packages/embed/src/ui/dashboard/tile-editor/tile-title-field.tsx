import { RiEyeLine as Shown, RiEyeOffLine as Hidden } from "@remixicon/react";
import { IconButton } from "../../button";
import { Input } from "../../input";
import { cn } from "../../utils";

/**
 * A tile's title in its editor, and whether the tile shows it. Hidden, it still
 * names the tile where a name is needed: its menu, its downloads and to screen readers.
 */
export function TileTitleField({
  title,
  suggested,
  hidden,
  onTitle,
  onHidden,
}: {
  readonly title: string;
  /** What the tile is called while none is typed. */
  readonly suggested: string;
  readonly hidden: boolean;
  readonly onTitle: (title: string) => void;
  readonly onHidden: (hidden: boolean) => void;
}) {
  return (
    <div className="-ml-2 flex items-center gap-1">
      <Input
        aria-label="Title"
        className={cn(
          "h-9 min-w-0 flex-1 border-transparent bg-transparent px-2 text-lg font-medium hover:border-border",
          hidden && "text-muted-foreground line-through placeholder:line-through",
        )}
        maxLength={120}
        placeholder={suggested}
        value={title}
        onChange={(event) => onTitle(event.target.value)}
      />
      <IconButton
        type="button"
        variant="ghost"
        tooltip={hidden ? "Show title on the tile" : "Remove title from the tile"}
        className="size-8 shrink-0 text-muted-foreground [&_svg]:size-4"
        onClick={() => onHidden(!hidden)}
      >
        {hidden ? <Hidden aria-hidden /> : <Shown aria-hidden />}
      </IconButton>
    </div>
  );
}
