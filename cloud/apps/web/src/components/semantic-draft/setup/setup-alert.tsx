import { TurnReply } from "@hypequery/embed/internal/ui";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";

/** Something that stopped setup, as a reply in the conversation with what to do about it. */
export function SetupAlert({
  message,
  actions,
}: {
  message: string;
  actions: { label: string; disabled?: boolean; onClick: () => void }[];
}) {
  return (
    <TurnReply>
      <div className="space-y-2 text-base">
        <ErrorNotice message={message} />
        <div className="flex flex-wrap gap-2 pl-6">
          {actions.map((action) => (
            <Button
              key={action.label}
              type="button"
              size="sm"
              variant="outline"
              disabled={action.disabled}
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          ))}
        </div>
      </div>
    </TurnReply>
  );
}
