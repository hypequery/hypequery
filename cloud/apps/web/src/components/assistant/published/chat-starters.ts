/** What a new Production chat offers when the model has no questions of its own. */
export const STARTERS = [
  { label: "What can our data model answer?" },
  { label: "Show me a trend", fill: "Show me how " },
  { label: "How is each measure defined?" },
  { label: "Add a measure", fill: "Add a measure for " },
];

/** For members who don't see the model: questions only, no model changes. */
export const QUESTION_STARTERS = [
  { label: "What can I ask about?" },
  { label: "Show me a trend", fill: "Show me how " },
];

/** Beside a dashboard: what the chat offers to change there. */
export const DASHBOARD_STARTERS = [
  { label: "Add a KPI", fill: "Add a KPI for " },
  { label: "Show the top 10", fill: "Show the top 10 " },
  { label: "Filter to one region", fill: "Filter the dashboard to " },
];
