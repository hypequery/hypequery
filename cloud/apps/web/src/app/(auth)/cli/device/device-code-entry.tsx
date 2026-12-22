import { RiTerminalBoxLine as Terminal } from "@remixicon/react";

import { PageHeading } from "@/components/app/page-heading";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorNotice } from "@/components/ui/error-notice";

/** Enter the code `hypequery login --device` printed. A plain GET form. */
export function DeviceCodeEntry({ error }: { error?: string }) {
  return (
    <div className="mx-auto w-full max-w-[400px] bg-bg/90 p-7">
      <Terminal className="size-5 text-accent" />
      <div className="mt-5">
        <PageHeading title="Sign in the hypequery CLI" />
      </div>
      <p className="mt-2 text-base leading-relaxed text-muted-foreground">
        Enter the code shown in your terminal.
      </p>
      {error ? <ErrorNotice message={error} className="mt-5" /> : null}
      <form method="get" action="/cli/device" className="mt-6 space-y-4">
        <div className="space-y-2">
          <Label htmlFor="code" className="text-base font-medium text-foreground">
            Code
          </Label>
          <Input
            id="code"
            name="code"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="BCDF-GHJK"
            maxLength={16}
            required
            className="font-mono"
          />
        </div>
        <Button type="submit" className="h-9 w-full rounded-md">
          Continue
        </Button>
      </form>
    </div>
  );
}
