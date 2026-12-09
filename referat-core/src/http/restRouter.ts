import express, { type Request, type Response, Router } from "express";
import { z } from "zod";

import type { IEventBus } from "../ports/clients.ts";
import { ProjectWorkspace } from "../core/projectWorkspace.ts";
import { ApiError } from "../errors.ts";
import {
  ALL_TOKEN_SCOPES,
  type MemoryCategory,
  type ProposalStatus,
  type SourceKind,
  type TokenScope,
  type VettingStatus,
  type WorkIntentStatus,
} from "../types/domain.ts";

function paramStr(req: Request, name: string): string {
  const val = req.params[name];
  if (typeof val === "string" && val.length > 0) return val;
  if (Array.isArray(val) && typeof val[0] === "string" && val[0].length > 0) return val[0];
  throw new ApiError(400, "INVALID_PARAM", `Missing route parameter '${name}'.`);
}

function queryStr(req: Request, name: string): string | undefined {
  const val = req.query[name];
  if (typeof val === "string" && val.length > 0) return val;
  return undefined;
}

function parseZod<T>(schema: z.ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "Invalid request payload.", {
      details: res.error.issues.map((i) => ({
        path: i.path.join("."),
        code: i.code,
        message: i.message,
      })),
    });
  }
  return res.data;
}

const CreateProjectSchema = z.object({
  title: z.string().min(1).max(400),
  paperType: z.enum(["referat", "coursework", "thesis", "report", "article"]).optional(),
  topic: z.string().max(1000).optional(),
  ownerId: z.string().min(1).optional(),
});

const UpdateBriefSchema = z.object({
  paperType: z.enum(["referat", "coursework", "thesis", "report", "article"]).optional(),
  topic: z.string().optional(),
  objectOfStudy: z.string().optional(),
  subjectOfStudy: z.string().optional(),
  aim: z.string().optional(),
  objectives: z.array(z.object({ id: z.string().min(1), text: z.string() })).optional(),
  findingsSummary: z.string().optional(),
  requirements: z
    .object({
      targetPages: z.number().int().positive().optional(),
      minSources: z.number().int().nonnegative().optional(),
      supervisorNotes: z.string().optional(),
      rubricCriteria: z.array(z.string()).optional(),
    })
    .optional(),
});

const CreateSourceJsonSchema = z.object({
  sourceKind: z.enum(["literature", "user_note"]).optional(),
  title: z.string().min(1),
  text: z.string().optional(),
  contentBase64: z.string().optional(),
  filename: z.string().optional(),
  mimeType: z.string().optional(),
  authors: z.string().optional(),
  year: z.string().optional(),
  url: z.string().optional(),
  userNote: z.string().optional(),
  vettingStatus: z.enum(["staged", "vetted", "excluded"]).optional(),
});

const UpdateSourceSchema = z.object({
  vettingStatus: z.enum(["staged", "vetted", "excluded"]).optional(),
  userNote: z.string().optional(),
});

const MemoryCategorySchema = z.enum([
  "glossary",
  "supervisor_feedback",
  "rejected_claim",
  "decision",
  "style_rule",
]);

const CreateMemorySchema = z.object({
  category: MemoryCategorySchema,
  content: z.string().min(1).max(4000),
  rationale: z.string().max(4000).optional(),
  pinned: z.boolean().optional(),
  reviewed: z.boolean().optional(),
});

const UpdateMemorySchema = z.object({
  category: MemoryCategorySchema.optional(),
  content: z.string().min(1).max(4000).optional(),
  rationale: z.string().max(4000).optional(),
  pinned: z.boolean().optional(),
  reviewed: z.boolean().optional(),
});

const ImportMemoriesSchema = z.object({
  memories: z.array(
    z.object({
      category: MemoryCategorySchema,
      content: z.string().min(1).max(4000),
      rationale: z.string().max(4000).optional(),
      pinned: z.boolean().optional(),
    }),
  ),
});

const UpsertWorkIntentSchema = z.object({
  id: z.string().optional(),
  objectiveId: z.string().nullable().optional(),
  targetSectionId: z.string().nullable().optional(),
  title: z.string().min(1),
  status: z.enum(["open", "in_progress", "drafted", "verified", "blocked"]),
  appendTriedQuery: z.string().optional(),
  lastProposalId: z.string().nullable().optional(),
  notes: z.string().optional(),
});

const MintTokenSchema = z.object({
  label: z.string().min(1).max(120),
  userId: z.string().optional(),
  scopes: z
    .array(
      z.enum([
        "brief:read",
        "doc:read",
        "doc:propose",
        "sources:read",
        "memory:read",
        "memory:write",
        "verify:run",
        "render:preview",
      ]),
    )
    .min(1),
  contextPack: z
    .object({
      allowedSourceIds: z.array(z.string()).nullable().optional(),
      allowedSectionIds: z.array(z.string()).nullable().optional(),
      allowedMemoryCategories: z.array(MemoryCategorySchema).nullable().optional(),
      writeMode: z.literal("propose_only").optional(),
    })
    .optional(),
  budget: z
    .object({
      maxToolCallsPerHour: z.number().int().positive().optional(),
      maxProposalsPerToken: z.number().int().positive().optional(),
      maxRenderChecksPerToken: z.number().int().positive().optional(),
      maxDiffRatio: z.number().positive().max(1).optional(),
      circuitBreakerThreshold: z.number().int().positive().optional(),
    })
    .optional(),
  ttlHours: z.number().positive().max(720).optional(),
});

const AcceptProposalSchema = z.object({
  selectedIndices: z.array(z.number().int().nonnegative()).optional(),
});

const RejectProposalSchema = z.object({
  reason: z.string().max(1000).optional(),
});

const LintRequestSchema = z.object({
  revision: z.number().int().nonnegative().optional(),
  targetNodeIds: z.array(z.string()).optional(),
  autofixTypography: z.boolean().optional(),
  katex: z.boolean().optional(),
  typograf: z.boolean().optional(),
  spell: z.boolean().optional(),
  grammar: z.boolean().optional(),
});

export function createRestRouter(params: {
  workspace: ProjectWorkspace;
  eventBus: IEventBus;
  maxSourceUploadBytes: number;
}): Router {
  const { workspace, eventBus, maxSourceUploadBytes } = params;
  const router = Router();

  router.get("/projects", async (req, res) => {
    const ownerId = queryStr(req, "ownerId");
    const projects = await workspace.listProjects(ownerId);
    res.json({ projects });
  });

  router.post("/projects", async (req, res) => {
    const body = parseZod(CreateProjectSchema, req.body);
    const created = await workspace.createProject(body);
    res.status(201).json(created);
  });

  router.get("/projects/:id", async (req, res) => {
    const id = paramStr(req, "id");
    const project = await workspace.requireProject(id);
    const brief = await workspace.getBrief(id);
    res.json({ project, brief });
  });

  router.get("/projects/:id/brief", async (req, res) => {
    const id = paramStr(req, "id");
    const brief = await workspace.getBrief(id);
    res.json(brief);
  });

  router.patch("/projects/:id/brief", async (req, res) => {
    const id = paramStr(req, "id");
    const patch = parseZod(UpdateBriefSchema, req.body);
    const brief = await workspace.updateBrief(id, patch);
    res.json(brief);
  });

  router.get("/projects/:id/outline", async (req, res) => {
    const id = paramStr(req, "id");
    const revStr = queryStr(req, "revision");
    const revision = revStr !== undefined ? Number(revStr) : undefined;
    const outline = await workspace.getDocumentOutline(id, revision);
    res.json(outline);
  });

  router.get("/projects/:id/snapshot", async (req, res) => {
    const id = paramStr(req, "id");
    const revStr = queryStr(req, "revision");
    const revision = revStr !== undefined ? Number(revStr) : undefined;
    const snap = await workspace.getDocumentSnapshot(id, revision, true);
    res.json(snap);
  });

  router.get("/projects/:id/sources", async (req, res) => {
    const id = paramStr(req, "id");
    const vettingStatus = queryStr(req, "vettingStatus") as VettingStatus | undefined;
    const kind = queryStr(req, "kind") as SourceKind | undefined;
    const sources = await workspace.listSources(id, { vettingStatus, kind });
    res.json({ sources });
  });

  router.post(
    "/projects/:id/sources",
    express.raw({
      type: [
        "application/pdf",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/octet-stream",
      ],
      limit: maxSourceUploadBytes,
    }),
    async (req, res) => {
      const id = paramStr(req, "id");
      if (Buffer.isBuffer(req.body)) {
        const filename =
          queryStr(req, "filename") ?? req.header("x-filename") ?? "uploaded-source.pdf";
        const mimeType = req.header("content-type")?.split(";")[0] ?? "application/pdf";
        const sourceKind = (queryStr(req, "sourceKind") ?? "literature") as SourceKind;
        const vettingStatus = (queryStr(req, "vettingStatus") ?? "staged") as VettingStatus;
        const staged = await workspace.stageUploadedSource({
          projectId: id,
          sourceKind,
          filename,
          mimeType,
          bytes: new Uint8Array(req.body),
          userNote: queryStr(req, "userNote"),
          vettingStatus,
        });
        res.status(202).json(staged);
        return;
      }

      const body = parseZod(CreateSourceJsonSchema, req.body);
      if (body.contentBase64) {
        const bytes = Buffer.from(body.contentBase64, "base64");
        const staged = await workspace.stageUploadedSource({
          projectId: id,
          sourceKind: body.sourceKind,
          filename: body.filename ?? `${body.title}.pdf`,
          mimeType: body.mimeType ?? "application/pdf",
          bytes: new Uint8Array(bytes),
          title: body.title,
          authors: body.authors,
          year: body.year,
          userNote: body.userNote,
          vettingStatus: body.vettingStatus,
        });
        res.status(202).json(staged);
        return;
      }

      if (!body.text) {
        throw new ApiError(
          400,
          "SOURCE_PAYLOAD_REQUIRED",
          "Provide raw PDF/DOCX body, contentBase64, or inline text.",
        );
      }

      const created = await workspace.createInlineSource({
        projectId: id,
        sourceKind: body.sourceKind,
        title: body.title,
        text: body.text,
        authors: body.authors,
        year: body.year,
        url: body.url,
        userNote: body.userNote,
        vettingStatus: body.vettingStatus,
      });
      res.status(201).json(created);
    },
  );

  router.patch("/projects/:id/sources/:sourceId", async (req, res) => {
    const id = paramStr(req, "id");
    const sourceId = paramStr(req, "sourceId");
    const patch = parseZod(UpdateSourceSchema, req.body);
    const updated = await workspace.updateSource(id, sourceId, patch);
    res.json(updated);
  });

  router.delete("/projects/:id/sources/:sourceId", async (req, res) => {
    const id = paramStr(req, "id");
    const sourceId = paramStr(req, "sourceId");
    await workspace.deleteSource(id, sourceId);
    res.status(204).end();
  });

  router.get("/projects/:id/memories", async (req, res) => {
    const id = paramStr(req, "id");
    const category = queryStr(req, "category") as MemoryCategory | undefined;
    const pinnedOnly = queryStr(req, "pinnedOnly") === "true";
    const query = queryStr(req, "query");
    const memories = await workspace.listMemories(id, { category, pinnedOnly, query });
    res.json({ memories });
  });

  router.post("/projects/:id/memories", async (req, res) => {
    const id = paramStr(req, "id");
    const body = parseZod(CreateMemorySchema, req.body);
    const created = await workspace.createMemory({ projectId: id, ...body });
    res.status(201).json(created);
  });

  router.patch("/projects/:id/memories/:memoryId", async (req, res) => {
    const id = paramStr(req, "id");
    const memoryId = paramStr(req, "memoryId");
    const patch = parseZod(UpdateMemorySchema, req.body);
    const updated = await workspace.updateMemory(id, memoryId, patch);
    res.json(updated);
  });

  router.delete("/projects/:id/memories/:memoryId", async (req, res) => {
    const id = paramStr(req, "id");
    const memoryId = paramStr(req, "memoryId");
    await workspace.deleteMemory(id, memoryId);
    res.status(204).end();
  });

  router.get("/projects/:id/memories/export", async (req, res) => {
    const id = paramStr(req, "id");
    const exported = await workspace.exportMemories(id);
    res.json(exported);
  });

  router.post("/projects/:id/memories/import", async (req, res) => {
    const id = paramStr(req, "id");
    const body = parseZod(ImportMemoriesSchema, req.body);
    const created = await workspace.importMemories(id, body.memories);
    res.status(201).json({ importedCount: created.length, memories: created });
  });

  router.get("/projects/:id/work-intents", async (req, res) => {
    const id = paramStr(req, "id");
    const status = queryStr(req, "status") as WorkIntentStatus | undefined;
    const objectiveId = queryStr(req, "objectiveId");
    const intents = await workspace.listWorkIntents(id, { status, objectiveId });
    res.json({ workIntents: intents });
  });

  router.post("/projects/:id/work-intents", async (req, res) => {
    const id = paramStr(req, "id");
    const body = parseZod(UpsertWorkIntentSchema, req.body);
    const record = await workspace.upsertWorkIntent({ projectId: id, ...body });
    res.status(201).json(record);
  });

  router.get("/projects/:id/tokens", async (req, res) => {
    const id = paramStr(req, "id");
    const tokens = await workspace.listTokens(id);
    res.json({ tokens, availableScopes: ALL_TOKEN_SCOPES });
  });

  router.post("/projects/:id/tokens", async (req, res) => {
    const id = paramStr(req, "id");
    const body = parseZod(MintTokenSchema, req.body);
    const minted = await workspace.mintToken({
      projectId: id,
      userId: body.userId,
      label: body.label,
      scopes: body.scopes as TokenScope[],
      contextPack: body.contextPack,
      budget: body.budget,
      ttlHours: body.ttlHours,
    });
    res.status(201).json(minted);
  });

  router.delete("/projects/:id/tokens/:tokenId", async (req, res) => {
    const id = paramStr(req, "id");
    const tokenId = paramStr(req, "tokenId");
    await workspace.revokeToken(id, tokenId);
    res.status(204).end();
  });

  router.get("/projects/:id/proposals", async (req, res) => {
    const id = paramStr(req, "id");
    const status = queryStr(req, "status") as ProposalStatus | undefined;
    const proposals = await workspace.listProposals(id, { status });
    res.json({ proposals });
  });

  router.post("/projects/:id/proposals/:proposalId/accept", async (req, res) => {
    const id = paramStr(req, "id");
    const proposalId = paramStr(req, "proposalId");
    const body = parseZod(AcceptProposalSchema, req.body ?? {});
    const result = await workspace.acceptProposal(id, proposalId, body.selectedIndices);
    if (result.conflict) {
      res.status(409).json(result);
      return;
    }
    res.json(result);
  });

  router.post("/projects/:id/proposals/:proposalId/reject", async (req, res) => {
    const id = paramStr(req, "id");
    const proposalId = paramStr(req, "proposalId");
    const body = parseZod(RejectProposalSchema, req.body ?? {});
    const proposal = await workspace.rejectProposal(id, proposalId, body.reason);
    res.json({ proposal });
  });

  router.post("/projects/:id/lint", async (req, res) => {
    const id = paramStr(req, "id");
    const body = parseZod(LintRequestSchema, req.body ?? {});
    const lint = await workspace.runProjectLint(id, body);
    res.json(lint);
  });

  router.post("/projects/:id/render", async (req, res) => {
    const id = paramStr(req, "id");
    const revStr = queryStr(req, "revision");
    const revision = revStr !== undefined ? Number(revStr) : undefined;
    const submitted = await workspace.renderPreviewSubmit(id, revision);
    res.status(202).json(submitted);
  });

  router.get("/render/:jobId/status", async (req, res) => {
    const jobId = paramStr(req, "jobId");
    const jobSecret = req.header("x-job-secret") ?? queryStr(req, "jobSecret");
    const status = await workspace.getRenderStatus(jobId, jobSecret);
    res.json(status);
  });

  router.get("/render/:jobId/result", async (req, res) => {
    const jobId = paramStr(req, "jobId");
    const jobSecret = req.header("x-job-secret") ?? queryStr(req, "jobSecret");
    const pdf = await workspace.getRenderPdf(jobId, jobSecret);
    res.setHeader("content-type", "application/pdf");
    res.send(Buffer.from(pdf));
  });

  router.get("/projects/:id/events", async (req: Request, res: Response) => {
    const id = paramStr(req, "id");
    await workspace.requireProject(id);

    res.setHeader("content-type", "text/event-stream; charset=utf-8");
    res.setHeader("cache-control", "no-cache, no-transform");
    res.setHeader("connection", "keep-alive");
    res.flushHeaders();
    res.write(`event: connected\ndata: ${JSON.stringify({ projectId: id })}\n\n`);

    const unsubscribe = eventBus.subscribe(id, (ev) => {
      res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
    });
    const heartbeat = setInterval(() => {
      res.write(": keepalive\n\n");
    }, 15_000);

    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  return router;
}
