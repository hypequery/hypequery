"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { RiKey2Line as KeyRound } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { SectionHeading } from "@/components/ui/page-section";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { cn } from "@/lib/utils";
import { IssuedCredential } from "./issued-credential";
import { keysApi } from "./keys-api";
import { KEY_SECRET_NAMES } from "./keys-model";

/** Creates a deploy key where one is needed, and shows it once. The Keys page lists and revokes them. */
export function DeployKeyCreator({ className }: { className?: string }) {
  const [token, setToken] = useState<string | null>(null);
  const creating = useAsyncAction({ fallback: "Could not create the deploy key." });
  const form = useForm({ defaultValues: { label: "" } });
  const create = ({ label }: { label: string }) =>
    creating.run(async () => setToken((await keysApi.createDeployKey(label)).token));

  return (
    <section className={cn("mt-10", className)} aria-labelledby="deployment-keys-heading">
      <div className="border-b border-border pb-3">
        <SectionHeading
          id="deployment-keys-heading"
          title="Deploy key"
          description="For CLI and CI deployments to this project. It can do nothing else."
        />
      </div>
      {token ? (
        <div className="mt-5">
          <IssuedCredential token={token} secretName={KEY_SECRET_NAMES.deploy} />
        </div>
      ) : (
        <Form {...form}>
          <form onSubmit={form.handleSubmit(create)} className="mt-5 flex items-end gap-2">
            <FormField
              control={form.control}
              name="label"
              rules={{
                required: "Enter a key name.",
                maxLength: { value: 80, message: "Use 80 characters or fewer." },
              }}
              render={({ field }) => (
                <FormItem className="min-w-0 flex-1">
                  <FormLabel>Name</FormLabel>
                  <FormControl>
                    <Input
                      autoComplete="off"
                      placeholder="Your key name"
                      disabled={creating.running}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <Button size="default" type="submit" loading={creating.running} loadingText="Creating…">
              <KeyRound />
              Create key
            </Button>
          </form>
        </Form>
      )}
      {creating.error ? <ErrorNotice message={creating.error} className="mt-5" /> : null}
    </section>
  );
}
