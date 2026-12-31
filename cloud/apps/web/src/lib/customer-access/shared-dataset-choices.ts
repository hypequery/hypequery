/**
 * Members used to confirm that a dataset was shared with every customer. Nothing
 * reads or writes these any more; the type describes the column old rows still have.
 */
export type SharedDatasetChoices = Readonly<
  Record<string, { readonly column: string; readonly by: string; readonly at: string }>
>;
