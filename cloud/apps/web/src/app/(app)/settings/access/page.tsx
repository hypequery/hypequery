import { redirect } from "next/navigation";

/** Customer access was renamed Customers; old links and bookmarks still land there. */
export default function CustomerAccessRedirect() {
  redirect("/settings/customers/setup");
}
