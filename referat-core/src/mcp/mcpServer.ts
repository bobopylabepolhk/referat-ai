import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { z } from "zod";

import type {
  ClaimEvidence,
  DocNode,
  PatchOperation,
  TitleFieldKey,
} from "@referat-ai/document-model";

import { ApiError } from "../errors.ts";
import type { AppLogger } from "../logger.ts";
import { SkillsLoader } from "../core/skillsLoader.ts";
import { TokenGovernanceService } from "../core/tokenGovernance.ts";
import { McpToolExecutor, type ToolContext } from "../core/toolExecutor.ts";
import { compactJson } from "../core/untrustedBoundary.ts";

const DocNodeSchema: z.ZodType<DocNode> = z.lazy(() =>
  z.object({
    type: z.string().min(1),
    attrs: z.record(z.unknown()).optional(),
    content: z.array(DocNodeSchema).optional(),
    marks: z
      .array(
        z.object({
          type: z.string().min(1),
          attrs: z.record(z.unknown()).optional(),
        }),
      )
      .optional(),
    text: z.string().optional(),
  }),
);

const PatchOperationSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("replace_block"),
    targetNodeId: z.string().min(1),
    newNode: DocNodeSchema,
  }),
  z.object({
    op: z.literal("insert_after_block"),
    afterNodeId: z.string().min(1),
    newNodes: z.array(DocNodeSchema).min(1),
  }),
  z.object({
    op: z.literal("insert_section"),
    afterSectionNodeId: z.string().nullable(),
    heading: z.object({
      id: z.string().optional(),
      level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
      numbered: z.boolean(),
      text: z.string().min(1),
    }),
    blocks: z.array(DocNodeSchema),
  }),
  z.object({
    op: z.literal("delete_block"),
    targetNodeId: z.string().min(1),
  }),
  z.object({
    op: z.literal("delete_section"),
    headingNodeId: z.string().min(1),
  }),
  z.object({
    op: z.literal("update_title_field"),
    fieldKey: z.string().min(1),
    value: z.union([z.string(), z.boolean()]),
  }),
  z.object({
    op: z.literal("update_abstract"),
    patch: z.record(z.unknown()),
  }),
  z.object({
    op: z.literal("upsert_source"),
    source: z.object({
      id: z.string().min(1),
      type: z.enum(["book", "article", "web", "standard", "other"]),
      authors: z.string(),
      title: z.string(),
      year: z.string(),
      publisherOrJournal: z.string().optional(),
      city: z.string().optional(),
      pages: z.string().optional(),
      url: z.string().optional(),
      accessDate: z.string().optional(),
    }),
  }),
  z.object({
    op: z.literal("add_comment"),
    targetNodeId: z.string().min(1),
    severity: z.enum(["info", "suggestion", "warning"]),
    message: z.string().min(1),
  }),
]);

const ClaimEvidenceSchema = z.object({
  targetNodeId: z.string().min(1),
  sourceId: z.string().min(1),
  verificationId: z.string().optional(),
  excerptId: z.string().optional(),
  pageNumber: z.number().int().optional(),
  quoteSnippet: z.string().optional(),
  verificationStatus: z.enum([
    "verified_exact",
    "verified_paraphrase",
    "user_finding",
    "unverified",
  ]),
});

const MemoryCategorySchema = z.enum([
  "glossary",
  "supervisor_feedback",
  "rejected_claim",
  "decision",
  "style_rule",
]);

const WorkIntentStatusSchema = z.enum([
  "open",
  "in_progress",
  "drafted",
  "verified",
  "blocked",
]);

function toToolResult(fn: () => Promise<unknown>): Promise<CallToolResult> {
  return fn().then(
    (result) => ({
      content: [{ type: "text", text: compactJson(result) }],
    }),
    (err: unknown) => {
      const payload =
        err instanceof ApiError
          ? {
              error: {
                code: err.code,
                message: err.message,
                status: err.status,
                details: err.details,
              },
            }
          : {
              error: {
                code: "INTERNAL_ERROR",
                message: err instanceof Error ? err.message : String(err),
              },
            };
      return {
        isError: true,
        content: [{ type: "text", text: compactJson(payload) }],
      };
    },
  );
}

export function createConfiguredMcpServer(
  executor: McpToolExecutor,
  skillsLoader: SkillsLoader,
  ctx: ToolContext,
): McpServer {
  const server = new McpServer({
    name: "referat-core-mcp",
    version: "0.1.0",
  });

  const projectId = ctx.auth.projectId;

  // -------------------------------------------------------------------------
  // Toolset 1: referat-brief (6 tools)
  // -------------------------------------------------------------------------

  server.registerTool(
    "brief_get",
    {
      description: "Read compact paper brief (topic, object, subject, aim, objectives, requirements).",
      annotations: { readOnlyHint: true },
    },
    () => toToolResult(() => executor.briefGet(ctx)),
  );

  server.registerTool(
    "brief_list_requirements",
    {
      description: "Read formatting profile rules (GOST 7.32) and project rubric/page/source requirements.",
      annotations: { readOnlyHint: true },
    },
    () => toToolResult(() => executor.briefListRequirements(ctx)),
  );

  server.registerTool(
    "brief_list_memories",
    {
      description: "List project memories (glossary, supervisor_feedback, rejected_claim, decision, style_rule).",
      inputSchema: {
        category: MemoryCategorySchema.optional(),
        pinnedOnly: z.boolean().optional(),
        query: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => toToolResult(() => executor.briefListMemories(ctx, args)),
  );

  server.registerTool(
    "brief_save_memory",
    {
      description: "Save a durable project decision, glossary term, or style note for human review.",
      inputSchema: {
        category: MemoryCategorySchema,
        content: z.string().min(1).max(2000),
        rationale: z.string().max(2000).optional(),
        pinned: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false },
    },
    (args) => toToolResult(() => executor.briefSaveMemory(ctx, args)),
  );

  server.registerTool(
    "brief_list_work_intents",
    {
      description: "List current work intents per objective/section to resume progress without duplicate queries.",
      inputSchema: {
        status: WorkIntentStatusSchema.optional(),
        objectiveId: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => toToolResult(() => executor.briefListWorkIntents(ctx, args)),
  );

  server.registerTool(
    "brief_upsert_work_intent",
    {
      description: "Create or update a section work intent, status, or tried search queries.",
      inputSchema: {
        id: z.string().optional(),
        objectiveId: z.string().nullable().optional(),
        targetSectionId: z.string().nullable().optional(),
        title: z.string().min(1),
        status: WorkIntentStatusSchema,
        appendTriedQuery: z.string().optional(),
        lastProposalId: z.string().nullable().optional(),
        notes: z.string().optional(),
      },
      annotations: { readOnlyHint: false },
    },
    (args) => toToolResult(() => executor.briefUpsertWorkIntent(ctx, args)),
  );

  // -------------------------------------------------------------------------
  // Toolset 2: referat-doc (5 tools)
  // -------------------------------------------------------------------------

  server.registerTool(
    "doc_get_outline",
    {
      description: "Read lightweight section outline with word counts, diagnostic counts, and current revision.",
      inputSchema: {
        revision: z.number().int().nonnegative().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => toToolResult(() => executor.docGetOutline(ctx, args)),
  );

  server.registerTool(
    "doc_get_section",
    {
      description: "Read nodes, block IDs, and diagnostics of a single section by sectionId.",
      inputSchema: {
        sectionId: z.string().min(1),
        revision: z.number().int().nonnegative().optional(),
        includeNeighbors: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => toToolResult(() => executor.docGetSection(ctx, args)),
  );

  server.registerTool(
    "doc_get_snapshot",
    {
      description: "Read the full document snapshot. Prefer doc_get_outline + doc_get_section unless full structure is required.",
      inputSchema: {
        revision: z.number().int().nonnegative().optional(),
        includeDiagnostics: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => toToolResult(() => executor.docGetSnapshot(ctx, args)),
  );

  server.registerTool(
    "doc_propose_patch",
    {
      description: "Propose typed AST patch operations for human review with optional verified ClaimEvidence.",
      inputSchema: {
        baseRevision: z.number().int().nonnegative(),
        idempotencyKey: z.string().min(1).optional(),
        summary: z.string().min(1).max(500),
        rationale: z.string().max(2000).optional(),
        operations: z.array(PatchOperationSchema).min(1),
        evidence: z.array(ClaimEvidenceSchema).optional(),
      },
      annotations: { readOnlyHint: false },
    },
    (args) =>
      toToolResult(() =>
        executor.docProposePatch(ctx, {
          baseRevision: args.baseRevision,
          idempotencyKey: args.idempotencyKey,
          summary: args.summary,
          rationale: args.rationale,
          operations: args.operations.map((op) =>
            op.op === "update_title_field"
              ? { ...op, fieldKey: op.fieldKey as TitleFieldKey }
              : (op as PatchOperation),
          ),
          evidence: args.evidence as ClaimEvidence[] | undefined,
        }),
      ),
  );

  server.registerTool(
    "doc_list_proposals",
    {
      description: "List pending, accepted, stale, or rejected proposals for this project.",
      inputSchema: {
        status: z
          .enum(["pending", "stale", "partially_accepted", "accepted", "rejected"])
          .optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => toToolResult(() => executor.docListProposals(ctx, args)),
  );

  // -------------------------------------------------------------------------
  // Toolset 3: referat-sources (4 tools)
  // -------------------------------------------------------------------------

  server.registerTool(
    "sources_list_vetted",
    {
      description: "List human-vetted literature and user-note sources available to cite.",
      annotations: { readOnlyHint: true },
    },
    () => toToolResult(() => executor.sourcesListVetted(ctx)),
  );

  server.registerTool(
    "sources_search",
    {
      description: "Hybrid Russian FTS + semantic search strictly across human-vetted source excerpts.",
      inputSchema: {
        query: z.string().min(1),
        sourceIds: z.array(z.string()).optional(),
        mode: z.enum(["hybrid", "lexical", "semantic"]).optional(),
        limit: z.number().int().min(1).max(20).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => toToolResult(() => executor.sourcesSearch(ctx, args)),
  );

  server.registerTool(
    "sources_read_passage",
    {
      description: "Read verbatim vetted source excerpts for a given page (with optional +/-1 page window).",
      inputSchema: {
        sourceId: z.string().min(1),
        page: z.number().int().positive(),
        window: z.union([z.literal(0), z.literal(1)]).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => toToolResult(() => executor.sourcesReadPassage(ctx, args)),
  );

  server.registerTool(
    "sources_verify_quote",
    {
      description: "Verify a quote against source document and obtain a server-issued verificationId required for source_claim evidence.",
      inputSchema: {
        sourceId: z.string().min(1),
        quoteText: z.string().min(3),
        claimedPage: z.number().int().positive().optional(),
        pageWindow: z.number().int().min(0).max(5).optional(),
      },
      annotations: { readOnlyHint: false },
    },
    (args) => toToolResult(() => executor.sourcesVerifyQuote(ctx, args)),
  );

  // -------------------------------------------------------------------------
  // Toolset 4: referat-verify (3 tools)
  // -------------------------------------------------------------------------

  server.registerTool(
    "verify_gost_compliance",
    {
      description: "Run deterministic GOST structural and formatting validation on the current draft.",
      inputSchema: {
        revision: z.number().int().nonnegative().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => toToolResult(() => executor.verifyGostCompliance(ctx, args)),
  );

  server.registerTool(
    "verify_lint",
    {
      description: "Run deterministic KaTeX, Typograf, glossary, Russian spellcheck, and optional grammar checks.",
      inputSchema: {
        revision: z.number().int().nonnegative().optional(),
        targetNodeIds: z.array(z.string()).optional(),
        katex: z.boolean().optional(),
        typograf: z.boolean().optional(),
        spell: z.boolean().optional(),
        grammar: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => toToolResult(() => executor.verifyLint(ctx, args)),
  );

  server.registerTool(
    "verify_render_check",
    {
      description: "Compile PDF via XeLaTeX in document-service and return pass/fail telemetry + byte metadata.",
      inputSchema: {
        revision: z.number().int().nonnegative().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => toToolResult(() => executor.verifyRenderCheck(ctx, args)),
  );

  // -------------------------------------------------------------------------
  // MCP Resources (4 resources / templates)
  // -------------------------------------------------------------------------

  server.registerResource(
    "project-instructions",
    `referat://projects/${projectId}/instructions`,
    {
      title: "Referat AI BYO Agent Protocol",
      description: "System rules and progressive-disclosure skill index for this project.",
      mimeType: "text/markdown",
    },
    async (uri) => {
      const text = await executor.readInstructionsResource(ctx);
      return { contents: [{ uri: uri.href, mimeType: "text/markdown", text }] };
    },
  );

  server.registerResource(
    "project-brief",
    `referat://projects/${projectId}/brief`,
    {
      title: "Project Paper Brief",
      description: "Compact UTF-8 JSON paper brief.",
      mimeType: "application/json",
    },
    async (uri) => {
      const brief = await executor.readBriefResource(ctx);
      return {
        contents: [{ uri: uri.href, mimeType: "application/json", text: compactJson(brief) }],
      };
    },
  );

  server.registerResource(
    "project-outline",
    `referat://projects/${projectId}/outline`,
    {
      title: "Project Document Outline",
      description: "Lightweight live section outline and revision metadata.",
      mimeType: "application/json",
    },
    async (uri) => {
      const outline = await executor.readOutlineResource(ctx);
      return {
        contents: [{ uri: uri.href, mimeType: "application/json", text: compactJson(outline) }],
      };
    },
  );

  server.registerResource(
    "referat-skills",
    new ResourceTemplate("referat://skills/{name}", {
      list: () => ({
        resources: skillsLoader.listSkills().map((s) => ({
          uri: s.uri,
          name: s.name,
          description: s.description,
          mimeType: "text/markdown",
        })),
      }),
    }),
    {
      title: "Referat AI Domain Skill",
      description: "On-demand domain instructions (GOST, Russian academic style, citation grounding, math/tables).",
      mimeType: "text/markdown",
    },
    (uri, variables) => {
      const rawName = variables.name;
      const skillName = Array.isArray(rawName) ? (rawName[0] ?? "") : (rawName ?? "");
      const content = executor.readSkillResource(skillName);
      return {
        contents: [{ uri: uri.href, mimeType: "text/markdown", text: content }],
      };
    },
  );

  // -------------------------------------------------------------------------
  // MCP Prompts (4 workflow prompts)
  // -------------------------------------------------------------------------

  const registerWorkflowPrompt = (
    name: "referat-plan" | "referat-draft-section" | "referat-audit-gost" | "referat-review-citations",
    description: string,
    hasSectionArg: boolean,
  ) => {
    server.registerPrompt(
      name,
      hasSectionArg
        ? {
            description,
            argsSchema: {
              sectionId: z.string().optional(),
            },
          }
        : { description },
      async (args) => {
        const sectionId =
          args && "sectionId" in args && typeof args.sectionId === "string"
            ? args.sectionId
            : undefined;
        const msgs = await executor.buildPrompt(ctx, name, { sectionId });
        return {
          messages: msgs.map((m) => ({
            role: m.role,
            content: { type: "text", text: m.text },
          })),
        };
      },
    );
  };

  registerWorkflowPrompt("referat-plan", "Plan sections and work intents for the academic paper.", false);
  registerWorkflowPrompt("referat-draft-section", "Draft a grounded section using verified sources and Russian academic style.", true);
  registerWorkflowPrompt("referat-audit-gost", "Audit GOST 7.32 compliance, deterministic lint, and PDF compilation.", false);
  registerWorkflowPrompt("referat-review-citations", "Verify every claim citation against source documents.", false);

  return server;
}

export function createMcpExpressHandler(params: {
  governance: TokenGovernanceService;
  executor: McpToolExecutor;
  skillsLoader: SkillsLoader;
  logger: AppLogger;
}): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { auth, token } = await params.governance.authenticateBearer(
        req.header("authorization"),
      );
      const server = createConfiguredMcpServer(params.executor, params.skillsLoader, {
        auth,
        token,
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });

      res.on("close", () => {
        void transport.close();
        void server.close();
      });

      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (err instanceof ApiError) {
        res.status(err.status).json(err.toResponseBody());
        return;
      }
      next(err);
    }
  };
}
