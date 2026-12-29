# Repository Workflow Rules

- **Git push policy:** For direct or small asks, always commit and push directly to `main` once checks pass—do not ask for confirmation first. Only ask before pushing for large features.
- **Verification before push:** Ensure `npm run lint -- --max-warnings 0`, relevant `node --test` suites, and `npm run build` pass.
