import { DeploymentInstructionStep } from "@/components/deployments/deployment-instruction-step";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import type { deploymentCliInstructions } from "@/lib/deployments/cli-instructions";
import {
  PYTHON_CLOUD_PUBLICATION,
  TYPESCRIPT_CLOUD_PUBLICATION,
  type PublicationLanguage,
} from "@/lib/deployments/cloud-publication-source";

type Commands = ReturnType<typeof deploymentCliInstructions>;
type Step = { title: string; description: string; command: string };

const signIn = (commands: Commands): Step => ({
  title: "Sign in to hypequery",
  description: "The CLI opens a browser so you can securely select this project.",
  command: commands.login,
});

/** The file each language adds to a repository, and the commands that deploy it. */
const PUBLICATIONS: Record<
  PublicationLanguage,
  {
    section: string;
    intro: string;
    file: string;
    code: string;
    note: string;
    steps: (commands: Commands) => Step[];
  }
> = {
  typescript: {
    section: "Publish existing datasets",
    intro: "Add a hypequery publication entrypoint alongside your dataset definitions.",
    file: "analytics/cloud.ts",
    code: TYPESCRIPT_CLOUD_PUBLICATION,
    note: "Use your existing dataset export and review its access policy. Empty roles and scopes still require authentication. hypequery uses the ClickHouse connection configured in this project; your local Serve API and its middleware are not deployed.",
    steps: (commands) => [
      signIn(commands),
      {
        title: "Deploy the data model",
        description: "Build, verify, and upload the model. This page will update when it is live.",
        command: commands.deploy,
      },
    ],
  },
  python: {
    section: "Publish existing Python datasets",
    intro: "Add a script alongside your dataset definitions that writes the deployment bundle.",
    file: "analytics/cloud.py",
    code: PYTHON_CLOUD_PUBLICATION,
    note: "Import your existing datasets and review the access policy. Empty roles and scopes still require authentication. The hypequery CLI signs in and uploads the bundle, so these steps also need Node.js. hypequery uses the ClickHouse connection configured in this project; your local server is not deployed.",
    steps: (commands) => [
      signIn(commands),
      {
        title: "Build the deployment bundle",
        description:
          "Run from your project root. The script validates every dataset and rewrites the bundle each time.",
        command: commands.python.build,
      },
      {
        title: "Bind the bundle to this project",
        description: "Writes a release file beside the bundle.",
        command: commands.python.release,
      },
      {
        title: "Deploy the data model",
        description: "Verify and upload the bundle. This page will update when it is live.",
        command: commands.python.submit,
      },
    ],
  },
};

/** How to publish a data model kept in a repository, in one language. */
export function CliPublicationSteps({
  language,
  commands,
}: {
  language: PublicationLanguage;
  commands: Commands;
}) {
  const { section, intro, file, code, note, steps } = PUBLICATIONS[language];
  return (
    <>
      <section className="mt-5 space-y-3" aria-label={section}>
        <p className="text-base">{intro}</p>
        <CopyableCodeBlock label={file} code={code} />
        <p className="text-base text-muted-foreground">{note}</p>
      </section>
      <div className="mt-4 space-y-6">
        {steps(commands).map((step, index) => (
          <DeploymentInstructionStep key={step.title} number={index + 1} {...step} />
        ))}
      </div>
    </>
  );
}
