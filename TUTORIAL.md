# Decifold tutorial

Decifold keeps decisions, their rationale, proposed changes, independent reviews and the work affected by publication together. New installations start empty. Choose a workspace explicitly to enter it.

## 1. Install and open

A Jira site administrator installs Decifold using the installation link supplied by the operator. Follow the [setup and access instructions](https://jeremilie.github.io/decifold-docs/setup.html), including the evaluation terms procedure. Open Decifold from Jira's Apps navigation. Rovo is optional and requires availability on your site. Confluence is optional.

The workspace chooser lists only workspaces you can access. It stays open until you select one. A fresh installation has no Northwind Outdoor workspace. You can optionally import the tutorial template below. If the list is empty, ask the workspace administrator to add you, or create a workspace if Jira grants you administration permission.

## Optional Northwind walkthrough

Download [northwind-outdoor.json](examples/northwind-outdoor.json) using GitHub's Download raw file control. In the workspace chooser, find Import workspace JSON, choose the downloaded file, then select Import workspace.

The small JSON file identifies a built-in, versioned tutorial template. The app generates a complete fictional Northwind Outdoor workspace with Portals, decisions, published versions, a proposal for your independent review, actions, dependencies and Decision Checks. It creates fresh record IDs and uses your authenticated identity as the only real member. It does not copy the operator's saved workspace, accounts or Jira links.

Import is optional and requires a deliberate file selection. Installing the app alone creates no sample. Reimporting reopens your existing personal Northwind tutorial workspace, preserving your work. If you already have the original Northwind sample, import reopens it as well.

After import, open Administration → Records and use the guided tour. Open the assigned launch proposal, inspect its changes and impact, independently approve it, then apply the approved change. Inspect version history and the affected action's reassessment. Proposals you author yourself still require an independent reviewer. Fictional people never act on your behalf. To remove the tutorial later, use its guarded Delete sample controls, which queue permanent erasure.

Only the Northwind tutorial JSON format is supported. A full workspace export is not an importable backup. The importer rejects unknown templates, versions, extra fields and malformed files. For your own team, follow the normal workspace steps below with real colleagues.

## 2. Create a workspace and add colleagues

Choose Create workspace, enter an organization name and submit. The new workspace starts empty. In Administration → Members, choose Add people. Find a colleague by name or account ID and confirm the correct directory result. They must already have access to the Jira site. Decifold does not send invitations or create Atlassian accounts.

Set each person's role and review their effective access. Viewers read, reviewers review eligible proposals, and contributors or editors work within their assigned capabilities. Administrators manage workspace configuration. A role is a ceiling for capabilities. Portal restrictions can narrow access further. Avoid granting broader access simply to complete this tutorial.

For the publication walkthrough, use two real people. A proposal's author cannot approve their own proposal. A single person can draft and explore, but must wait for an eligible independent reviewer to publish.

## 3. Set up the decision map

Create an initiative representing a concrete project, such as a product launch. Add decisions, actions and milestones using the controls available to your role. Add to map contains additional creation and reference controls. If a command is unavailable, check your workspace and Portal access with an administrator.

Create Portals to organize related work. Open a Portal to view its canvas. A record has a home location, while references can show it on another canvas without duplicating its business content. Portal owners or administrators can manage names, ownership and access within their permissions. A reference does not grant access to restricted content.

Drag records to arrange the map. Positions are saved for your browser and workspace. Use Pin position to keep a record fixed, Reset positions to regenerate the layout, and Display to control visible connections. Filters let you narrow record types, statuses and relationship types or save a view.

## 4. Write an initial decision

Create a decision with a clear title, responsible owner and rationale. Include a target date, budget, dependencies or supporting evidence where relevant. For example, explain why a launch date supports a particular business goal and what assumptions it depends on.

A draft is not a published commitment. Open the decision and propose its initial publication. Select independent reviewers who can access it. Inspect the proposed content and impact report, then submit it for review.

## 5. Review and publish

The reviewer opens the assigned proposal from Inbox, Proposals or the decision's context. They read the changes, rationale, impact and Decision Checks. They can approve, request changes or reject, supplying the required explanation.

If changes are requested, the author revises and resubmits. Approval is bound to the proposal revision, review round and impact. Editing content or changing relevant access can require fresh review. An old approval does not approve a revised proposal.

After the required independent approvals, a person with publication permission applies the proposal. Acknowledge any advisory findings when asked. Blocking findings must be resolved before publication. The published version and history remain attached to the decision.

## 6. Propose a later change

Open a published decision and choose Propose a change. Describe the new intent and why it is needed. Review the field differences and affected work before submission. Follow the same independent review and publication process.

Publication creates a new version. Previous versions remain readable to authorized people. Other active alternatives can require rebasing and fresh review. To restore prior content, start a restoration proposal from version history and take it through review. Restoration does not overwrite history.

## 7. Connect actions and track impact

Create an action for work that implements a decision. Set its owner, dates and execution state. Connect it to the relevant decision using the Implements relationship. Use dependency relationships only when the direction represents a real dependency. Informational links provide context without driving deterministic impact.

When the decision changes, affected actions may require reassessment. Open each flagged action, read the new decision version and record whether the work remains appropriate or needs changes. Resolving reassessment records a disposition. It is separate from approving a proposal.

Use milestones and dependencies to inspect downstream consequences. Impact calculations are bounded and based on authorized relationships. Resolve warnings about incomplete analysis before treating an impact report as authoritative.

## 8. Connect Jira work

Open an action's Jira execution controls. Link an existing issue or load the Jira projects and issue types available to you to create one. Use your normal Jira permissions. Assign only a real, eligible Jira user. If a creation request becomes uncertain, locate the issue in Jira before retrying to avoid duplicates.

Refresh Jira status to retrieve current execution information. Unavailable or stale status is not proof that an issue is complete. In Jira, open the issue's Decision context panel to inspect the decisions and published versions behind linked actions. Open in decifold returns you to the relevant record. An inaccessible or unlinked issue does not reveal hidden workspace content.

## 9. Search, Inbox and Rovo

Use Search or Command/Ctrl+K to find authorized records or jump to a section. Use registers and View options to filter or sort decisions, proposals and actions. Missing sort values remain last.

Inbox collects reviews, returned proposals, decisions to revalidate, action reassessments and overdue work. Read notification history for previous events and use Refresh when needed.

If your site supports Rovo, Ask Decifold can explain decisions, find relevant records and describe authorized impact or governance work. It is read-only. Verify generated explanations against the underlying records. Creation, approval and publication happen through Decifold's normal controls.

## 10. Customize your view

Settings holds personal preferences, including light, dark or system theme, text size, density, motion and map display. Your preferences do not change other people's settings or shared decision content. A default Portal must remain accessible to you.

Administration holds shared membership, roles, Portal access, governance, records, audit history and privacy controls. Configure independent-review requirements and Decision Checks to fit your workspace. Policy changes can reset active reviews.

## 11. Retain or remove data carefully

Archive eligible records to remove them from active views while retaining history. A Portal must meet the app's empty/child restrictions before archival.

Administrators can export workspace data under Administration → Privacy and data. Handle the downloaded JSON according to your organization's policy. Whole-workspace erasure is permanent and asynchronous. Confirm the exact workspace name only when you intend to erase all its stored content. Jira issues, conversations and downloaded files have separate retention requirements.

The operator's pre-existing Northwind Outdoor workspace remains available only through its existing membership. It is fictional material retained for the owner. Its controls under Administration → Records do not appear in fresh installations and it is not required for this tutorial.

## Troubleshooting

- An empty chooser means you have no listed workspace membership. Ask an administrator to add you or create one if authorized.
- Missing controls usually reflect your role, capabilities, record state or Portal scope. Confirm these before changing permissions.
- A missing approval control can mean you authored the proposal or are not an eligible reviewer.
- A publication refusal can mean missing approvals, blocking checks, a stale proposal or changed access. Refresh, inspect the current report and obtain fresh review where required.
- A Jira failure should be checked against your Jira project permissions and the issue's visibility.
- If an operation fails or its outcome is uncertain, refresh and inspect the current record before repeating a write.

Use the [support page](https://jeremilie.github.io/decifold-docs/support.html) for unresolved issues. Do not post credentials, private workspace exports or confidential records in public issues.
