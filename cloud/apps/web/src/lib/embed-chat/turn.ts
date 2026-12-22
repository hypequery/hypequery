import { superviseTurn, type TurnControl } from "@/lib/chat/turn-run";
import { runEmbedChatTurn, type EmbedChatEvent } from "./loop";
import type * as Store from "./store";
import type { ThreadOwner } from "./thread-access";

/** What an embedded chat turn sends the end user: the loop's events, then how it was stored. */
export type EmbedTurnEvent =
  | Exclude<EmbedChatEvent, { readonly type: "checkpoint" | "done" | "end" }>
  | { readonly type: "done" };

const CHANGED_ELSEWHERE = "This conversation changed elsewhere. Reload it and ask again.";
const NOT_SAVED = "The reply couldn't be saved. Try again.";

/**
 * One end-user turn on a thread the caller has claimed (`claimTurn`, which
 * returned `baseCount`), as `runThreadTurn` is for the app's chats: runs the
 * model and stores the turn as it goes, the end user's message first, each
 * write appending only what is new, under the claim. A checkpoint that finds
 * the claim gone (Stop, or another turn) stops the turn. Whatever happens the
 * end user hears `done` or an error, then `end` exactly once; a turn that
 * doesn't finish keeps what its checkpoints stored and frees the claim. The
 * message it reserved is never given back.
 */
export function runEmbedThreadTurn(input: {
  readonly store: Pick<typeof Store, "appendTurn" | "releaseTurn" | "holdsClaim">;
  readonly threads: ThreadOwner;
  readonly threadId: string;
  /** The claim the caller took; every write is made under it. */
  readonly claim: Date;
  /** The thread's message count when claimed. */
  readonly baseCount: number;
  readonly deadline: AbortSignal;
  /** The loop's input, but its signal: Stop and the deadline together. */
  readonly chat: Omit<Parameters<typeof runEmbedChatTurn>[0], "signal">;
}) {
  const { store, threads, threadId, claim, baseCount } = input;
  const { recorder } = input.chat;
  recorder?.begin({ embedThreadId: threadId, turnIndex: baseCount }, { question: input.chat.text });
  /** How many of this turn's messages are stored; each write adds only what's new. */
  let persisted = 0;
  const save = async (turns: readonly Store.StoredTurn[], finish: boolean) => {
    const fresh = turns.slice(persisted);
    if (fresh.length === 0) {
      if (finish) await store.releaseTurn(threads, threadId, claim);
      return true;
    }
    const saved = await store.appendTurn(threads, threadId, baseCount + persisted, fresh, {
      claim,
      release: finish,
    });
    if (saved) persisted = turns.length;
    return saved;
  };

  async function* turn({ signal, stop, finish }: TurnControl): AsyncGenerator<EmbedTurnEvent> {
    try {
      // Stop and the deadline end the turn alike; `end` says which.
      for await (const event of runEmbedChatTurn({ ...input.chat, signal })) {
        if (event.type === "checkpoint") {
          // Stopped or taken over: nothing more is stored, so stop working.
          if (!(await save(event.turns, false))) stop();
          else void recorder?.flush();
          continue;
        }
        // The run says how the turn ended itself, below: storing it may still fail.
        if (event.type === "end") continue;
        if (event.type !== "done") {
          yield event;
          continue;
        }
        const saved = await save(event.turns, true);
        if (saved) finish();
        else {
          input.chat.trace?.fail("thread-conflict");
          recorder?.fail("thread-conflict");
        }
        await recorder?.end({ replyText: replyText(event.turns) });
        yield saved ? { type: "done" } : { type: "error", message: CHANGED_ELSEWHERE };
      }
    } catch (error) {
      console.error("Embedded chat turn failed.", error);
      input.chat.trace?.fail("turn-save-failed");
      recorder?.fail("turn-save-failed");
      yield { type: "error", message: NOT_SAVED };
    }
  }

  return superviseTurn({
    holdsClaim: () => store.holdsClaim(threads, threadId, claim),
    deadline: input.deadline,
    run: turn,
    // What the checkpoints stored stays; the claim is freed for the next message.
    endEarly: async (stopped) => {
      await recorder?.end(stopped ? { reason: "stopped" } : { reason: "failed" });
      await store.releaseTurn(threads, threadId, claim).catch(() => undefined);
    },
  });
}

/** The assistant's words in the turn's stored messages, for the record's claims. */
function replyText(turns: readonly Store.StoredTurn[]) {
  return turns
    .filter((turn) => turn.role === "assistant")
    .flatMap((turn) =>
      typeof turn.content === "string"
        ? [turn.content]
        : (turn.content as readonly { type?: string; text?: string }[]).flatMap((block) =>
            block.type === "text" && block.text ? [block.text] : [],
          ),
    )
    .join("\n\n");
}
