import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";

export function DeploymentInstructionStep({
  number,
  title,
  description,
  command,
  commandLabel = "Terminal",
  commandPrefix = "$ ",
}: {
  number: number;
  title: string;
  description: string;
  command: string;
  commandLabel?: string;
  commandPrefix?: string;
}) {
  return (
    <section className="pt-5">
      <div className="flex gap-3.5">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border-strong font-mono text-base text-text-dim">
          {number}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-medium text-foreground">{title}</h2>
          <p className="mt-1.5 max-w-[520px] text-base leading-relaxed text-muted-foreground">
            {description}
          </p>
        </div>
      </div>
      <div className="mt-3">
        <CopyableCodeBlock
          label={commandLabel}
          code={command}
          prefix={commandPrefix}
          language={commandLabel === "Terminal" ? "shell" : undefined}
          wrap
        />
      </div>
    </section>
  );
}
