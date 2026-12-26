## Summary

<!-- Briefly describe what this PR changes and why. -->

## Related Issue

<!-- e.g. Closes #12 -->

## Type of Change

- [ ] Bug fix
- [ ] New feature / action / script
- [ ] Software catalog / preset update
- [ ] UI / accessibility improvement
- [ ] Documentation / tests / CI

## Testing Performed

- **OS tested on:** <!-- e.g. Windows 11 23H2 x64 / Windows 10 22H2 x64 -->
- **Elevation tested:** <!-- Standard User / Elevated Admin / Both -->
- **Commands run:**
  - [ ] `npm run test:unit`
  - [ ] Affected integration tests (or `npm test`)
  - [ ] PowerShell 5.1 AST check (if `.ps1` files changed)

## Contributor Checklist

- [ ] No new runtime npm dependencies or frontend frameworks added.
- [ ] No local installers, logs, reports, configs, secrets, or personal files staged.
- [ ] LF line endings are preserved (verified with `git diff`).
- [ ] `npm run integrity` was run if any file under `scripts/` or `catalog/` changed.
- [ ] Any script that deletes files/folders calls `Test-ProtectedPath`.
- [ ] Sensitive inputs (passwords/tokens) are never placed in CLI args or logged.
- [ ] Documentation (`README.md`, `FEATURES.md`, `ARCHITECTURE.md`, `CHANGELOG.md`) updated if behavior changed.
- [ ] (Optional) Added myself to `CONTRIBUTORS.md` if this is my first contribution!
