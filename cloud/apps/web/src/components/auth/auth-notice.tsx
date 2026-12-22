import { Card, CardContent } from "@/components/ui/card";
import { PageHeading } from "@/components/app/page-heading";

export function AuthNotice({ title, description }: { title: string; description: string }) {
  return (
    <Card className="mx-auto w-full max-w-[400px]">
      <CardContent className="p-6">
        <PageHeading title={title} description={description} />
      </CardContent>
    </Card>
  );
}
