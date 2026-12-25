---
name: add-agent-tool
description: Add a new tool to the Northstar agent engine (apps/worker) - defineTool with Zod input/output schemas, allowed roles, approval rules, tenant-scoped data access, registry entry, tests in registry.test.ts, and an engine-reviewer pass. Use whenever the agent needs a new capability.
---

# Add an agent tool

The model can only call tools that are in the registry, and everything that matters for safety (scope, roles, approval) comes from the tool definition and the run record, never from model output. Follow these steps in order.

## 1. Read the contract

- `apps/worker/src/tools/types.ts`: `ToolDefinition`, `ToolContext`, `defineTool`, `ToolInputError`, `ApprovalRequest`.
- One similar existing tool: `calculate.ts` (pure, no data), `search-documents.ts` (reads tenant data, respects `documentScope`, returns evidence), `analyze-csv.ts` (data references), `save-report.ts` (side effect, requires approval, idempotent).
- `queue/tool-data.ts` for tenant-scoped data access.

## 2. Write the tool in `apps/worker/src/tools/<name>.ts`

```ts
import { z } from "zod";
import { defineTool, ToolInputError } from "./types.js";

export const myToolInputSchema = z.object({ /* .describe() each field for the model */ });
export const myToolOutputSchema = z.object({ /* ... */ });

export const myTool = defineTool({
  name: "my_tool",                 // snake_case, unique
  title: "My tool",                // short, user-visible step title
  description: "What it does and when the model should use it.",
  stepType: "tool",                // or "retrieval" for document search
  inputSchema: myToolInputSchema,
  outputSchema: myToolOutputSchema,
  allowedRoles: ["admin", "member"], // never "viewer"
  requiresApproval: false,
  async execute(input, context) { /* ... */ },
  summarize(output) { return "short summary, never raw document text"; },
});
```

Rules:

- **Validation.** Bound every input (`min`, `max`, `trim`, array limits). Outputs are validated too; `defineTool` re-parses stored inputs before execution.
- **Errors.** Throw `ToolInputError` only for mistakes the model can fix (unknown column, bad expression). Any other error fails the step.
- **Scope.** Take organization, workspace and creator from `context.run`; take the document scope from `context.documentScope` (null means the whole workspace) and enforce it. Every query in `queue/tool-data.ts` must filter by `run.organization_id` and `run.workspace_id`. Never accept ids for tenants, workspaces or users from the model without checking them against the run.
- **Roles.** The engine re-reads the creator's role before each execution (`context.actorRole`) and checks `allowedRoles`; do not cache roles.
- **Approval.** Set `requiresApproval: true` for anything with side effects visible to users or outside the run. Such a tool must define `describeApproval` (`defineTool` throws otherwise), and its preview must show what will happen. Approved steps are re-validated and moved to running once by the engine.
- **Idempotency.** Side effects must be safe to repeat after a crash: use a unique key tied to the step (as `artifacts.source_step_id` does for `save_report`). Adding such a key needs a migration; use the `new-migration` skill.
- **Abort.** Pass `context.signal` to any network or long-running call.
- **Evidence.** If the output supports citations, implement `evidenceFrom` / `dataReferencesFrom`; citations are only kept when they point at chunks retrieved in the same run and quote them verbatim.
- **Logging.** Log correlation ids and counts, never prompt or document content.

## 3. Register it

- Add the tool to the list in `getToolRegistry()` in `apps/worker/src/tools/registry.ts`.
- If the model should know when to use it, update the system instructions in `providers/openai.ts` and, for deterministic e2e flows, the scripted plan in `providers/demo.ts`.
- If the web app shows tool-specific UI, add an icon in `toolIcons` (`apps/web/src/components/agents/run-detail.tsx`) and any view-model handling in `apps/web/src/features/agent-runs/view-model.ts`.

## 4. Tests

- `apps/worker/src/tools/registry.test.ts`: update "registers exactly the ... agent tools" and, if it needs approval, "requires approval only for ..."; add a case for the new tool's input validation (valid input with defaults, invalid input rejected with a useful message).
- Unit tests next to any pure logic (`tools/<area>/*.test.ts`).
- If the tool changes the engine flow (approval, evidence), add a case to `agent/execute-run.test.ts` with fakes, not real providers.
- If it reads tenant data, add or extend `integration/worker.integration.test.ts` to prove it cannot see another workspace's rows.

You can delegate the tests to the `test-writer` subagent.

## 5. Verify

```bash
pnpm --filter @ai-agent/worker test
pnpm typecheck
pnpm lint
pnpm test:integration   # when the tool reads or writes the database
```

## 6. Review

Run the `engine-reviewer` subagent on the new tool, the registry change and the tests. Confirm each finding in the code yourself, fix the real ones and rerun step 5. If the tool needed a migration, also run `rls-reviewer` on it.
