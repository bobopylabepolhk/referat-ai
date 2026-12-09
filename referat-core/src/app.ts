import { existsSync } from "node:fs";
import express, { type Express, type NextFunction, type Request, type Response } from "express";

import type { CoreConfig } from "./config.ts";
import type { AppLogger } from "./logger.ts";
import type {
  IArtifactStore,
  IDocumentServiceClient,
  IEventBus,
  IIngestQueue,
  ILanguageToolClient,
  ISourceIngestClient,
} from "./ports/clients.ts";
import type { IReferatRepository } from "./model/repository.ts";
import { ApiError } from "./errors.ts";
import { ProjectWorkspace } from "./core/projectWorkspace.ts";
import { SkillsLoader } from "./core/skillsLoader.ts";
import { TokenGovernanceService } from "./core/tokenGovernance.ts";
import { McpToolExecutor } from "./core/toolExecutor.ts";
import { createMcpExpressHandler } from "./mcp/mcpServer.ts";
import { createRestRouter } from "./http/restRouter.ts";

export interface ReferatCoreAppDeps {
  config: CoreConfig;
  logger: AppLogger;
  repo: IReferatRepository;
  documentService: IDocumentServiceClient;
  sourceIngest: ISourceIngestClient;
  languageTool?: ILanguageToolClient;
  eventBus: IEventBus;
  ingestQueue: IIngestQueue;
  artifactStore: IArtifactStore;
}

export interface ReferatCoreRuntime {
  app: Express;
  workspace: ProjectWorkspace;
  governance: TokenGovernanceService;
  executor: McpToolExecutor;
  startBackground(): Promise<void>;
  stopBackground(): Promise<void>;
}

export function createReferatCoreApp(deps: ReferatCoreAppDeps): ReferatCoreRuntime {
  const { config, logger, repo, documentService, sourceIngest, languageTool, eventBus, ingestQueue, artifactStore } =
    deps;

  const skillsLoader = new SkillsLoader(config.skillsDir);
  const governance = new TokenGovernanceService(repo, config.secretHmacKey);
  const workspace = new ProjectWorkspace({
    repo,
    documentService,
    sourceIngest,
    languageTool,
    eventBus,
    ingestQueue,
    artifactStore,
    secretHmacKey: config.secretHmacKey,
    logger,
  });
  const executor = new McpToolExecutor({
    repo,
    workspace,
    documentService,
    sourceIngest,
    eventBus,
    governance,
    skillsLoader,
    renderPollTimeoutMs: config.renderPollTimeoutMs,
  });

  const app = express();
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    res.setHeader("access-control-allow-origin", config.corsOrigin);
    res.setHeader("access-control-allow-methods", "GET,POST,PATCH,DELETE,OPTIONS");
    res.setHeader(
      "access-control-allow-headers",
      "content-type,authorization,x-filename,x-job-secret,mcp-session-id",
    );
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: config.maxJsonBodyBytes }));

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      service: "referat-core",
      skills: skillsLoader.listSkillNames(),
    });
  });

  app.post(
    "/mcp",
    createMcpExpressHandler({
      governance,
      executor,
      skillsLoader,
      logger,
    }),
  );

  app.use(
    "/api",
    createRestRouter({
      workspace,
      eventBus,
      maxSourceUploadBytes: config.maxSourceUploadBytes,
    }),
  );

  if (config.webHostDistDir && existsSync(config.webHostDistDir)) {
    app.use(express.static(config.webHostDistDir));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ApiError) {
      res.status(err.status).json(err.toResponseBody());
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err: message }, "Unhandled referat-core error");
    res.status(500).json({
      error: {
        code: "INTERNAL_ERROR",
        message,
      },
    });
  });

  return {
    app,
    workspace,
    governance,
    executor,
    async startBackground() {
      await eventBus.start();
      await ingestQueue.start(
        (payload) => workspace.handleIngestJob(payload),
        async () => {
          await repo.pruneExpiredSessions();
        },
      );
    },
    async stopBackground() {
      await ingestQueue.stop();
      await eventBus.stop();
    },
  };
}
