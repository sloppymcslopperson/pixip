---
grilled: true
---

Change the questionnaire's A2UI footer action label from "Submit" to "Submit all". Update the questionnaire surface builder, the A2UI questionnaire fixture and any surface tests that assert the label. Scope is the questionnaire only; other surface submit buttons are unchanged.

### Decisions

- The label changes only on the questionnaire A2UI footer (`submit_btn` / `submit_label`); the generic A2UI panel fixtures and the browser-check click stay "Submit".
- The TUI dialog/fallback wording ("Submit answers", the Submit tab) is out of scope.
- The questionnaire README and the feature inventory are updated to match the new label.
