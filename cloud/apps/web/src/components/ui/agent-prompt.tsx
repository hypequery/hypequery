import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";

/** A step's instructions as a prompt for the member's coding agent. */
export function AgentPrompt({ prompt }: { prompt: string }) {
  return (
    <div className="space-y-1">
      <CopyableCodeBlock label="Copy for your agent" code={prompt} wrap />
      <p className="text-base text-muted-foreground">
        Paste into Claude Code, Cursor or another coding agent working in your repo.
      </p>
    </div>
  );
}
