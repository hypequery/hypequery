/** The app origin the CLI is told to call, from `BETTER_AUTH_URL`. */
export function cliCloudOrigin() {
  const configured = process.env.BETTER_AUTH_URL;
  if (!configured && process.env.NODE_ENV === "production") {
    throw new Error("BETTER_AUTH_URL is required for CLI sign-in.");
  }
  return new URL(configured ?? "http://localhost:3000").origin;
}
