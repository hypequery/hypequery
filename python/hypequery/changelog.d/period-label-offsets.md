- **Breaking:** `minute` and `hour` period labels are ISO 8601 text with the query timezone's offset
  (`2026-10-25T02:00:00+02:00`), and `day` labels are dates (`2026-10-25`). Both used to be local times without an offset, so
  the hour repeated when clocks go back had the same label twice. Clear results stored under the old labels.
