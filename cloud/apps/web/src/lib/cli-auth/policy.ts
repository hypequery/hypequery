/**
 * Old CLIs pass `hypequery login --environment`. The app has projects only
 * (decision 0014 §8), so the flag is refused rather than ignored.
 */
export const CLI_ENVIRONMENT_UNSUPPORTED =
  "hypequery has no environments: each project is one deployment target. Run `hypequery login` again without --environment and choose the project to deploy to.";
