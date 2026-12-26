---
grilled: true
---

Tool calls should show the entire call, one way or another. Currently they are cut off and there's no way to see what the entire call was. This is most egregious with Bash calls

### Decisions

- The expanded tool card shows the complete call: bash arguments render the raw command text preserving whitespace/newlines; all other tools render YAML of the arguments (owner follow-up switched this from JSON to YAML).
- Arguments appear in a labeled call section in the card body above the output. Output gets its own labeled section; both are complete and independently readable/scrollable in the drawer. Keep the existing max-height scroll behavior per section rather than expanding to unbounded page height.
- Never truncate the arguments: no 96-char cap or cut-off in the card body. The collapsed header keeps its compact one-line summary hint.
- Scope is the activity drawer tool cards (live and snapshot). Keep a reusable seam/parameter on `toolBlock` so main-chat tool cards (e.g. `show_image_to_user`) can opt in later; implement drawer only for now.
- Tests cover pure render output for bash raw command and YAML args, escaping, and that the complete values are present.
