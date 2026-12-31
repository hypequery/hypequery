import type { MCPToolExecutor } from "@hypequery/mcp";

import type { ConnectorScope } from "./tools";
import { publicOrigin } from "@/lib/config/public-origin";
import { HYPEQUERY_CLI_UNATTENDED_COMMAND } from "@/lib/code/cli";

type PromptList = Awaited<ReturnType<MCPToolExecutor["listPrompts"]>>;
type PromptResult = Awaited<ReturnType<MCPToolExecutor["getPrompt"]>>;

/**
 * The member connector's prompts. A client lists each as a command the user
 * picks (`/hypequery:ask` in Claude Code); the model never chooses one.
 *
 * Every argument is one optional token. Claude Code passes arguments by
 * position, split on whitespace, so free text such as a goal or a question
 * arrives as its first word. The prompt asks for those instead.
 */
const PROJECT_ARGUMENT = {
  name: "project",
  description: "A project slug; omit to pick one.",
  required: false,
} as const;

/** Offered to a grant that can read data: the everyday job. */
export const ASK_PROMPT: PromptList["prompts"][number] = {
  name: "ask",
  title: "Ask about your data",
  description:
    "Answer a question from your governed datasets, and say which dataset, measures, filters and time range each number came from.",
  arguments: [PROJECT_ARGUMENT],
};

/** Offered to a grant that can read data. */
export const EXPLAIN_PROMPT: PromptList["prompts"][number] = {
  name: "explain",
  title: "Explain the data model",
  description:
    "Describe what a project's datasets cover, what each can measure and how they relate, in plain words.",
  arguments: [PROJECT_ARGUMENT],
};

/**
 * The member connector's `onboard` prompt. It names the stages and
 * when to ask the user; how findings are detected and what they propose stay
 * inside the tools, because a prompt's text is visible to any client.
 *
 * It also carries the routing rule (decision 0020 §7): an agent working in a
 * repository writes dataset files and deploys with the CLI; otherwise it
 * builds in the app. The connector can't see a repository, but the agent can.
 */
export const ONBOARD_PROMPT: PromptList["prompts"][number] = {
  name: "onboard",
  title: "Set up hypequery",
  description:
    "Connect ClickHouse, build a governed data model with the user and publish it: in hypequery, or in your repository if you're working in one.",
  // No `goal`: it is free text, which a positional command can't carry. The
  // prompt asks for it; a client that still passes one is honoured.
  arguments: [
    {
      name: "project",
      description: "A project slug; omit to pick or create one.",
      required: false,
    },
  ],
};

type ConnectorPrompt = {
  readonly prompt: PromptList["prompts"][number];
  /** The scope a grant needs to be offered it. */
  readonly scope: ConnectorScope;
  readonly text: (args: Readonly<Record<string, string>>) => string;
};

/** In the order a client lists them: everyday first, setup last. */
const PROMPTS: readonly ConnectorPrompt[] = [
  { prompt: ASK_PROMPT, scope: "data:read", text: askText },
  { prompt: EXPLAIN_PROMPT, scope: "data:read", text: explainText },
  { prompt: ONBOARD_PROMPT, scope: "build", text: onboardText },
];

/** Only what the grant's scopes can carry out: `onboard` needs to edit drafts. */
export function connectorPrompts(scopes: readonly ConnectorScope[]): PromptList {
  return {
    prompts: PROMPTS.filter((entry) => scopes.includes(entry.scope)).map((entry) => entry.prompt),
  };
}

function projectLine(project: string | undefined): string {
  return project
    ? `Use the project \`${project}\`.`
    : "Start with projects_list. If I have one project, use it; if several, ask me which.";
}

function askText(args: Readonly<Record<string, string>>): string {
  return [
    "Answer a question about my data in hypequery.",
    "",
    projectLine(args.project?.trim()),
    "Ask me what I want to know, unless I have already said.",
    "",
    "1. Call list_datasets and pick the dataset that fits. If none does, say so and tell me " +
      "what the datasets cover; don't stretch one to fit.",
    "2. Call get_dataset_schema for it. Use only the dimensions, measures and operators it " +
      "returns; never guess a name.",
    "3. Run query_dataset. Aggregate and filter rather than pulling rows. For a trend, pass " +
      "a grain and a bounded time range.",
    "4. Give me the answer in plain words first. Then say where it came from: the dataset, " +
      "the measures, the filters and the time range. Pass on the caveats of any measure " +
      "below high confidence.",
    "",
    "A dataset scoped by customer covers every customer unless the query filters to one: " +
      "say so when you total, compare or rank customers.",
    "If the data ends before the period I asked about, tell me when it ends; don't report " +
      "the gap as zero.",
    "On an error, follow its hint, and retry once if it says to.",
  ].join("\n");
}

function explainText(args: Readonly<Record<string, string>>): string {
  return [
    "Explain my hypequery data model to me in plain words.",
    "",
    projectLine(args.project?.trim()),
    "",
    "1. Call list_datasets. If it returns nothing, tell me the project has no published " +
      "model yet and stop.",
    "2. Call get_dataset_schema for each dataset. If there are more than eight, describe " +
      "the list first and ask which ones to go into.",
    "3. For each dataset tell me: what one row is, what each measure counts or adds up " +
      "(with any caveat it carries), the main fields I can split or filter by, and the time " +
      "field.",
    "4. Tell me how the datasets relate, and which are scoped by customer.",
    "",
    "Don't run queries unless I ask for numbers. Finish with three questions this model " +
      "could answer for me.",
  ].join("\n");
}

function onboardText(args: Readonly<Record<string, string>>): string {
  const project = args.project?.trim();
  const goal = args.goal?.trim();
  // Without it the CLI signs in to hypequery Cloud, which may not be this instance.
  const origin = publicOrigin();
  return [
    "Set up hypequery with me, step by step. Ask before every change and wait for my answer.",
    "",
    "First, where are you working? If you can read and write files in a code repository " +
      "(for example in Claude Code, Cursor or Codex), build the model there instead of with " +
      `these tools: run \`${HYPEQUERY_CLI_UNATTENDED_COMMAND} skill install\`, follow the hypequery skill ` +
      "to write `dataset()` files, sign in with " +
      `\`${HYPEQUERY_CLI_UNATTENDED_COMMAND} login${origin ? ` --cloud-url ${origin}` : ""}\`, and deploy ` +
      `with \`${HYPEQUERY_CLI_UNATTENDED_COMMAND} deploy\`. Plain \`npx hypequery\` works only where the CLI is installed. ` +
      "Otherwise, build it in " +
      "hypequery with the steps below.",
    "",
    project
      ? `Use the project \`${project}\`.`
      : "Start with projects_list. If I have none, ask me for a name and create one with projects_create.",
    goal ? `What I want to answer: ${goal}` : "Ask me what I want to answer first.",
    "",
    "1. Connection. Call connections_get. If none is saved, call connections_link and give " +
      "me its link to open: I enter the ClickHouse details there (a read-only user is best). " +
      "Never ask for or accept a database password in chat; if I paste one, tell me to change " +
      "it. When I say I'm done, check it with connections_test.",
    "2. Setup. Call drafts_open. If it says the project is managed in code, its model lives in " +
      "a repository: don't change it here. Answer my questions, and turn any change I want " +
      "into a prompt or pull-request description for my coding agent. Otherwise ask what the " +
      "data is for, who it serves, which of the listed tables to model, my priority metrics, " +
      "and one number I already trust (with its period and where it comes from). Save my " +
      "answers with drafts_setup. If drafts_open already returns setupAnswers, confirm them " +
      "with me and continue from there.",
    "3. Checks. Start the background checks with drafts_run, then poll drafts_run_status every " +
      "few seconds until it completes; tell me how far it got. If it pauses, resume it.",
    "4. Findings. Read drafts_findings. Ask me each question in plain words, one or two at a " +
      "time, with the proposed default and what it changes. Record exactly what I chose with " +
      "drafts_answer. Never answer for me; 'later' is a valid answer.",
    "5. Customers. If the data serves customers, ask which column identifies a customer in " +
      "each table. Never assume one. Tell me about any dataset with customers' rows and no " +
      "tenant key: any API key can read every customer's rows in it.",
    "6. Model. Use get_draft, suggest_fields and the draft tools to propose datasets, " +
      "measures and dimensions for my goal. Show me each proposal before applying it.",
    "7. Review. Call check_gates and diff_production, and tell me what blocks publishing " +
      "and what will change. When I agree, save the release with drafts_save.",
    "8. Publish. Tell me what goes live and who it affects; publish with drafts_promote, " +
      "passing the releaseIdentity drafts_save returned, with confirm: true only after I say " +
      "yes. Then answer one of my questions with query_dataset to show it works.",
    "9. Afterwards. Tell me the model lives in hypequery, where I can keep editing it " +
      "with you, and that I can export it to code in a repository whenever I want.",
    "",
    "On an error, follow its hint. Stop and ask me whenever you're unsure.",
  ].join("\n");
}

export function getConnectorPrompt(
  scopes: readonly ConnectorScope[],
  name: string,
  args: Readonly<Record<string, string>> = {},
): PromptResult {
  // A prompt the grant isn't offered is unknown to it, not forbidden: the
  // same answer `prompts/list` gave.
  const entry = PROMPTS.find(
    (candidate) => candidate.prompt.name === name && scopes.includes(candidate.scope),
  );
  if (!entry) throw new Error(`Unknown prompt: ${name}`);
  return {
    description: entry.prompt.description,
    messages: [{ role: "user", content: { type: "text", text: entry.text(args) } }],
  };
}
