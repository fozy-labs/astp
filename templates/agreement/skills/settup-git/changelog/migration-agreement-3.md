# Migration from agreement 3.x

agreement 4.0.0 removed the `tracker` skill, `/git guard` and the `Project overrides` block of `/git`. `/git` now takes project facts from the project's own instructions, and `/settup-git` writes them there.

## What astp leaves behind

- `skills/tracker/`: `astp update` removes it when unchanged; once its blocks were filled, astp leaves it in place, no longer managed.
- `skills/git/SKILL.md` with a filled `<project_overrides>` section: `astp update` skips it as locally changed, so the old `/git` stays installed.
- A guard installed by `/git guard` keeps working; a hook script from it only names `/git guard` in its prompt.

## Move

1. Read the filled sections as findings for [Propose](../SKILL.md#propose): tracker's posting rules, project settings, methodology, labels and PR/MR rules; git's project overrides. A section still holding `<FILL_INSTRUCTION>` was never filled and carries nothing.
2. Drop what the defaults or the project already cover; propose the rest like any other finding.
3. Once the approved content is written and verified, offer to clean up, each step with the user's OK:
   - delete `skills/tracker/`;
   - restore the current `/git`, discarding the old project overrides: `astp install agreement --skill skills/git --force --platform claude-code --target <target>`.
