/** A member's confirmation that a dataset is the same for every customer. */
export type SharedDatasetChoices = Readonly<
  Record<string, { readonly column: string; readonly by: string; readonly at: string }>
>;
