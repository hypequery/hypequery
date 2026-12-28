import { redirect } from "next/navigation";

/** The Inbox moved out of the chat route to a page of its own. */
export default function ChatInboxRedirect() {
  redirect("/inbox");
}
