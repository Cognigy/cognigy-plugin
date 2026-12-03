Write a pull request description for the current branch by filling in `.github/pull_request_template.md` from the commits and diff since the branch left `main` (`git log main..HEAD`, `git diff main...HEAD`).

Keep every section of the template. Fill each one from what actually changed, write "None" where nothing applies, and tick only the checklist items the change actually satisfies.

Output the description inside one fenced code block (` ```md ... ``` `) so it can be pasted into GitHub, then suggest a PR title under 70 characters on its own line, following the repository's Conventional Commits style.
