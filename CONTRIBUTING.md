# Contributing

Thank you for contributing to **Guacamole React UI (Enterprise Bastion)**!

## Branching Model

- **`dev`**: Active integration branch. All feature, fix, and maintenance pull requests should target `dev`.
- **`main`**: Production release branch. Only release merges from `dev` land on `main` and receive stable SemVer tags (`v*.*.*`).

CI skips docs/Kubernetes/Compose-only commits. On pull requests it runs only checks for changed components (Docker builds never run on PRs — they only run on `dev` pushes, `v*.*.*` release tags, or manual `workflow_dispatch`). Pushing to `dev` builds and publishes `:dev` only for changed component(s); pushing to `main` runs fast verification only. Pushing a stable SemVer tag (`v*.*.*`) builds and publishes both images and updates `:latest` (pre-release `-rc` tags do not update `:latest`).

## Local Setup & Pre-PR Verification

Before opening a pull request, run the same checks enforced by [`.github/workflows/docker-publish.yml`](.github/workflows/docker-publish.yml):

### Frontend (`frontend/`)

```bash
cd frontend
npm ci
npm run lint
npm test
npm run build
npm audit --omit=dev --audit-level=high
```

### Backend (`backend/`)

```bash
cd backend
cargo clippy --all-targets -- -D warnings
cargo test
```

### Kubernetes Manifests (`k8s/`)

When changing Kustomize manifests or overlays:

```bash
kubectl kustomize k8s/overlays/dev >/dev/null
kubectl kustomize k8s/overlays/prod >/dev/null
kubectl kustomize k8s/overlays/ha >/dev/null
```

## Commit Style

Please follow [Conventional Commits](https://www.conventionalcommits.org/):

- `feat(...)`: new feature or user-facing capability
- `fix(...)`: bug fix
- `security(...)` / `feat(security)`: security hardening or vulnerability fix
- `docs(...)`: documentation changes
- `refactor(...)`: code restructuring without behavior change
- `test(...)`: test additions or updates
- `chore(...)` / `ci(...)`: tooling, dependencies, CI, or release chores

## Security Issues

If you discover a security vulnerability, please follow [SECURITY.md](SECURITY.md) instead of opening a public issue or pull request.

## Licensing

By submitting a contribution to this repository, you agree that your contribution will be licensed under the [Apache License, Version 2.0](LICENSE) (see Section 5, *Submission of Contributions*).
