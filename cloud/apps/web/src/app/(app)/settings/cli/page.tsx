import { redirect } from "next/navigation";

/** CLI sign-ins are in the account menu now; old links land on the workspace. */
export default function CliSignInsPage() {
  redirect("/");
}
