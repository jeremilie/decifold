# Decifold

**Git for human decisions, connected to the work they change.**

Decifold is an Atlassian Forge application for versioned organizational decisions, reviewed proposals, permission-aware impact analysis and Jira execution. This repository contains the application source and synthetic regression tests for the Codegeist 2026 project.

[Product overview](https://jeremilie.github.io/decifold-docs/) · [Try Decifold / judge setup](https://jeremilie.github.io/decifold-docs/setup.html) · [Privacy](https://jeremilie.github.io/decifold-docs/privacy.html) · [Evaluation terms](https://jeremilie.github.io/decifold-docs/terms.html) · [Support](https://jeremilie.github.io/decifold-docs/support.html)

## What it does

- Explore one organizational graph through nested Portal canvases, cross-Portal references and contextual inspectors.
- Preserve decision rationale, proposals, independent reviews, approvals and published version history.
- Distinguish dependency relationships from informational links and inspect authorized downstream impact.
- Connect actions to Jira work items; inspect the implementing decisions in Jira's Decision context panel.
- Ask the read-only Decifold Rovo agent to find decisions, explain rationale, inspect impact and connect Jira tasks to decision context.
- Start with an empty installation and create workspaces for your real team.

## Learn Decifold

Follow [the complete tutorial](TUTORIAL.md) for workspace setup, independent review, publication, Jira and Rovo. New installations start empty. Optionally download [northwind-outdoor.json](examples/northwind-outdoor.json) and import it through Import workspace JSON. This versioned template recreates fictional Northwind records. Full workspace-export imports are not supported.

## Try the installed application

Follow the [evaluation setup guide](https://jeremilie.github.io/decifold-docs/setup.html) for the approved agreement procedure and installation access. A Jira site administrator installs the app. Confluence is optional. Rovo features require existing Rovo availability and credits. The core interface runs inside Jira, not as a standalone website served from this repository.

## Build and test the source

Use Node.js 22 and npm with the checked-in lockfile:

```sh
npm ci
npm run typecheck
npm test
npm run build
```

The build produces the main Custom UI bundle and the Jira issue-context bundle. Dependencies and generated JavaScript are intentionally excluded from Git. These commands run source checks; they do not deploy or install the app on an Atlassian site.

Optional browser regression entry points are `test/browser-smoke.mjs`, `test/sample-smoke.mjs` and `test/issue-panel-smoke.mjs`. They require their documented local browser helper/toolchain and use synthetic Forge bridge fixtures. The constrained Docker regression setup is described in [test/isolation/README.md](test/isolation/README.md).

## Forge configuration

The manifest deliberately omits the original app registration ID and all tenant/install identifiers. To deploy a separate copy, configure your own Forge registration in your own clone and follow the [official Forge development workflow](https://developer.atlassian.com/platform/forge/getting-started/). Review scopes and obtain authorization for the site and any usage before deployment or installation. This source publication does not change or expose the existing Decifold registration.

Required runtime: Forge Node.js 22. The manifest declares Jira application/issue-context modules, the Rovo agent/actions, a scheduled maintenance worker and custom entity storage. It marks Confluence compatibility optional. No secret API key is required for a judge to use the installed application.

## Source map

| Area | Files |
|---|---|
| Interface and decision graph | `src/ui.ts`, `src/force-graph.ts`, `src/force-layout.ts`, `src/portal-map.ts`, `static/style.css` |
| Authorization and caller context | `src/access.ts`, `src/context.ts`, `src/member-access.ts` |
| Proposals, review and impact | `src/domain.ts`, `src/governance.ts`, `src/analysis.ts`, `src/decision-review.ts` |
| Forge storage and resolvers | `src/store.ts`, `src/resolver.ts`, `src/index.ts` |
| Jira, issue panel and Rovo | `src/jira.ts`, `src/issue-panel.ts`, `src/assistant.ts` |
| Privacy lifecycle and sample | `src/privacy.ts`, `src/preferences.ts`, `src/sample.ts` |
| Synthetic regressions | `test/` |

## Snapshot and verification scope

Package version: **0.4.1**. Runtime source reference: **aaf8eea**. This clean source snapshot was taken from canonical revision **aaf8eea**. [SOURCE-SNAPSHOT.json](SOURCE-SNAPSHOT.json) records file hashes and publication scope. The public repository starts with a clean history; private development history, internal agent knowledge, configurations, exports, recordings and raw hosted evidence are excluded.

This revision passed 127 regression tests, TypeScript checking, the build and three synthetic browser suites. Earlier isolated security execution and bounded hosted acceptance retain their original source and scope. These checks do not cover every tenant configuration. Fresh public-link installation and empty-workspace startup were verified on an authorized Jira-only sandbox. The personal sample's fictional-author walkthrough is not proof of review by two independent humans.

## Rights and third-party notices

No additional open-source license has been selected for Decifold's original application code. Public source availability is not a blanket license grant. Third-party components and bundled fonts retain their own licenses; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and the included font notices.

## Security and support

Use the [published support/private-reporting instructions](https://jeremilie.github.io/decifold-docs/support.html) for security or privacy concerns. Do not post credentials, private workspace data, account identifiers or unredacted exports in public issues. Repository access is separate from access to anyone's Jira site or workspace.
