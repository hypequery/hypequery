---
'@hypequery/datasets': patch
---

A month, quarter or year shift at minute or hour grain keeps the real width of an hour bucket that a fractional time-zone offset change shortens (on ClickHouse 26.12's wall-clock hour grid, for example `Australia/Lord_Howe`). It no longer compares a full prior hour and counts events from the extra half hour.
