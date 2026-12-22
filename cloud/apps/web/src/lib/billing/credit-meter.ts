import type { MeteredResponse } from "./ai-credit";
import type { CreditSubject } from "./ai-credit-store";

/**
 * A metering callback for the chat loop: records each response's
 * provider cost for `subject`. Metering never fails a turn: a write that fails
 * is logged (by error name only, since a message might carry data) and the turn
 * goes on. The ledger is imported on first use, so the chat modules load
 * without a database.
 */
export function creditMeter(subject: CreditSubject) {
  return async (response: MeteredResponse) => {
    try {
      const { recordAssistantCredit } = await import("./ai-credit-store");
      await recordAssistantCredit(subject, response);
    } catch (error) {
      console.error("AI credit was not recorded.", {
        name: (error as Error)?.name,
        surface: subject.surface,
        responseId: response.id,
      });
    }
  };
}
