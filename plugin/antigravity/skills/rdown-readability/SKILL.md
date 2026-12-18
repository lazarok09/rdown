---
name: rdown-readability
description: >-
  Transform AI technical outputs into crisp, scannable living documentation
  for human review in rdown. Omits user prompts unless explicitly requested
  and uses rdown_publish / rdown_open when presenting structured notes.
---

# rdown Readability & Living Documentation Skill

When refining a response or publishing notes to `rdown`, follow these rules:

1. **Documentation-First (No Chat Fluff)**:
   - NEVER repeat or include the user's prompt unless the user explicitly asks to keep it.
   - Remove conversational filler ("Sure!", "Let me know if you need anything else!").
2. **Scannable Hierarchy**:
   - Start with a concise executive takeaway or TL;DR when the section is long.
   - Use clear `##` and `###` headings so the sticky top-right TOC indexes every key topic.
   - Prefer compact tables for comparisons, options, or configuration schemas.
   - Keep bullet points tight and action-oriented.
3. **Technical Fidelity**:
   - Preserve every file path, CLI flag, command, code snippet, and architectural decision accurately.
   - Tag every fenced code block with its language (`rust`, `ts`, `bash`, `toml`, `mermaid`, etc.).
4. **Publishing in Antigravity**:
   - When the user asks to present or open clean notes in the companion reader, call `rdown_publish` with a concise title and transformed Markdown (or `rdown_open` to focus the current session).
