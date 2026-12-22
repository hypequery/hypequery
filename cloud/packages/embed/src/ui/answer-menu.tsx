"use client";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { RiCheckLine as Check, RiMoreLine as More } from "@remixicon/react";
import { ActionMenu, ActionMenuItem, ActionMenuLabel } from "./action-menu";
import { IconButton } from "./button";
import { MenuItem } from "./menu-item";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "./popover";
import { cn } from "./utils";

type AnswerMenuItemProps = {
  readonly icon: ReactNode;
  readonly children: ReactNode;
  /** A line under the label, e.g. why it's off or what went wrong. */
  readonly hint?: ReactNode;
  readonly disabled?: boolean;
  /** Leaves the menu open once chosen, e.g. while it loads; it closes it with `useAnswerMenu`. */
  readonly keepOpen?: boolean;
  readonly onSelect: () => void;
};

type AnswerMenuState = {
  /** Adds or updates a host's item; items keep the order they first joined in. */
  readonly register: (id: string, item: AnswerMenuItemProps) => void;
  readonly unregister: (id: string) => void;
  /** Closes the menu. */
  readonly close: () => void;
  /** The "More actions" button: what an item opens sits by it and gives focus back to it. */
  readonly trigger: RefObject<HTMLButtonElement | null>;
};

const AnswerMenuContext = createContext<AnswerMenuState | null>(null);
/** Inside the menu itself, where an item draws in place rather than joining from outside. */
const InMenu = createContext(false);

/** The menu an answer card's actions are in, for a host item that opens something of its own. */
export function useAnswerMenu() {
  const menu = useContext(AnswerMenuContext);
  return {
    close: () => menu?.close(),
    /** Gives focus back to the "More actions" button, e.g. once a dialog an item opened closes. */
    focusTrigger: () => menu?.trigger.current?.focus(),
  };
}

/** Up and Down move between a menu's items (wrapping), Home and End go to the ends. */
function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)'),
  ];
  if (!items.length) return;
  event.preventDefault();
  const at = items.indexOf(document.activeElement as HTMLElement);
  const last = items.length - 1;
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? last
        : event.key === "ArrowDown"
          ? at < 0 || at === last
            ? 0
            : at + 1
          : at <= 0
            ? last
            : at - 1;
  items[next]?.focus();
}

/** An item as drawn in the menu: its icon, its label and any hint under it. */
function Item({
  icon,
  children,
  hint,
  disabled,
  keepOpen = false,
  onSelect,
  close,
}: AnswerMenuItemProps & { readonly close: () => void }) {
  return (
    <ActionMenuItem
      disabled={disabled}
      onSelect={() => {
        if (!keepOpen) close();
        onSelect();
      }}
    >
      {icon}
      <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        <span>{children}</span>
        {/* The space keeps the label and hint apart in the item's name; the column hides it. */}
        {hint ? " " : null}
        {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
      </span>
    </ActionMenuItem>
  );
}

/**
 * An answer card's actions in one "More actions" (⋯) menu: the host's
 * `AnswerMenuItem`s first, then the card's own `items`. `children` are the
 * host's actions, drawn beside the button so whatever an item opens (a
 * dialog, a popover) stays mounted once the menu closes; their
 * `AnswerMenuItem`s draw in the menu.
 */
export function AnswerMenu({
  label = "More actions",
  items,
  children,
}: {
  readonly label?: string;
  /** The card's own items, after the host's. */
  readonly items?: ReactNode;
  /** The host's actions. */
  readonly children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [hosted, setHosted] = useState<
    readonly { readonly id: string; readonly item: AnswerMenuItemProps }[]
  >([]);
  const trigger = useRef<HTMLButtonElement>(null);
  const state = useMemo<AnswerMenuState>(
    () => ({
      register: (id, item) =>
        setHosted((list) => {
          const at = list.findIndex((entry) => entry.id === id);
          if (at < 0) return [...list, { id, item }];
          return list.map((entry, index) => (index === at ? { id, item } : entry));
        }),
      unregister: (id) => setHosted((list) => list.filter((entry) => entry.id !== id)),
      close: () => setOpen(false),
      trigger,
    }),
    [],
  );
  return (
    <AnswerMenuContext.Provider value={state}>
      {children}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild ref={trigger}>
          <IconButton
            type="button"
            variant="ghost"
            tooltip={label}
            className={cn(
              "size-7 text-muted-foreground [&_svg]:size-3.5",
              open && "bg-accent-soft text-foreground",
            )}
          >
            <More aria-hidden />
          </IconButton>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          // As wide as its longest item, within reason; longer labels wrap.
          className="w-max min-w-48 max-w-[min(18rem,calc(100vw-2rem))] rounded-lg p-1"
          onKeyDown={moveFocus}
          // What an item opened (a popover, a dialog) keeps the focus it took.
          onCloseAutoFocus={(event) => {
            const active = document.activeElement;
            if (active && active !== document.body) event.preventDefault();
          }}
        >
          <InMenu.Provider value>
            <ActionMenu label={label}>
              {hosted.map(({ id, item }) => (
                <Item key={id} {...item} close={state.close} />
              ))}
              {items}
            </ActionMenu>
          </InMenu.Provider>
        </PopoverContent>
      </Popover>
    </AnswerMenuContext.Provider>
  );
}

/**
 * An item in an answer card's "More actions" menu, with its icon and label
 * (and a `hint` under it). Choosing it closes the menu first, unless
 * `keepOpen`. A host draws it among its actions; it shows in the menu, and
 * outside an `AnswerMenu` nowhere.
 */
export function AnswerMenuItem(props: AnswerMenuItemProps) {
  const menu = useContext(AnswerMenuContext);
  const inMenu = useContext(InMenu);
  const id = useId();
  // Kept current: the menu draws what this rendered last.
  useEffect(() => {
    if (!inMenu) menu?.register(id, props);
  });
  useEffect(() => {
    if (!menu || inMenu) return;
    return () => menu.unregister(id);
  }, [menu, inMenu, id]);
  return inMenu && menu ? <Item {...props} close={menu.close} /> : null;
}

/** A labelled set of choices in the menu, one of them current, e.g. how a result is drawn. */
export function AnswerMenuChoices<T extends string>({
  label,
  options,
  value,
  onSelect,
}: {
  readonly label: string;
  readonly options: readonly {
    readonly value: T;
    readonly label: string;
    readonly icon: ReactNode;
  }[];
  readonly value: T;
  readonly onSelect: (value: T) => void;
}) {
  const menu = useContext(AnswerMenuContext);
  return (
    <div role="group" aria-label={label}>
      <ActionMenuLabel>{label}</ActionMenuLabel>
      {options.map((option) => (
        <MenuItem
          key={option.value}
          role="menuitemradio"
          aria-checked={option.value === value}
          className={option.value === value ? "font-medium [&_svg]:text-foreground" : undefined}
          onClick={() => {
            menu?.close();
            onSelect(option.value);
          }}
        >
          {option.icon}
          <span className="flex-1">{option.label}</span>
          {option.value === value ? <Check aria-hidden /> : null}
        </MenuItem>
      ))}
    </div>
  );
}

/**
 * What a menu item opens beside the "More actions" button, e.g. the download
 * formats or the dashboards to add to. Closing it gives focus back to the
 * button, unless the person moved on elsewhere.
 */
export function AnswerMenuPopover({
  open,
  onOpenChange,
  className,
  children,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const menu = useContext(AnswerMenuContext);
  const outside = useRef(false);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {menu ? <PopoverAnchor virtualRef={menu.trigger} /> : null}
      <PopoverContent
        align="end"
        className={cn("max-w-[calc(100vw-2rem)] rounded-lg", className)}
        onOpenAutoFocus={() => {
          outside.current = false;
        }}
        onInteractOutside={() => {
          outside.current = true;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!outside.current) menu?.trigger.current?.focus();
        }}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
