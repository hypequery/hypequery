- **Breaking:** weeks start on Monday, as ISO 8601 does. `by="week"`, week-to-date windows and week shifts now bucket with
  `toMonday()`. Weekly `period` labels move, so clear stored or cached weekly results. For Sunday weeks, group by a dimension
  declared with `sql="toStartOfWeek(<column>)"`.
