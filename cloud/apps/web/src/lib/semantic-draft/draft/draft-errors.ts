// No database here: the chat loop shows a ChatToolError's message without loading a store.
import { ChatToolError } from "@/lib/chat/tools";

/** The draft cannot change: the project is code-managed or the draft was archived. */
export class SemanticDraftReadOnlyError extends ChatToolError {
  constructor() {
    super("This project is managed by code. The AI draft is read-only.");
    this.name = "SemanticDraftReadOnlyError";
  }
}

export class SemanticDraftNotFoundError extends ChatToolError {
  constructor(message = "Draft not found for this project.") {
    super(message);
  }
}

export class SemanticDraftConflictError extends ChatToolError {
  constructor() {
    super("This draft changed. Reload it before editing again.");
  }
}

export class SemanticDraftConnectionError extends Error {
  constructor() {
    super("Connect ClickHouse before building a data model.");
    this.name = "SemanticDraftConnectionError";
  }
}
