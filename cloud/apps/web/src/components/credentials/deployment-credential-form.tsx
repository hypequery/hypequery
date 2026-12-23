import { RiKey2Line as KeyRound } from "@remixicon/react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";

export function DeploymentCredentialForm({
  onCreate,
}: {
  onCreate: (values: { label: string }) => Promise<boolean>;
}) {
  const form = useForm({ defaultValues: { label: "" } });
  return (
    <Form {...form}>
      <form
        onSubmit={form.handleSubmit(async (values) => {
          if (await onCreate(values)) form.reset();
        })}
        className="mt-5 flex items-end gap-2"
      >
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
                  disabled={form.formState.isSubmitting}
                  {...field}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <Button
          size="default"
          type="submit"
          loading={form.formState.isSubmitting}
          loadingText="Creating…"
        >
          <KeyRound />
          Create key
        </Button>
      </form>
    </Form>
  );
}
