import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import { reportIdOf } from "../../../problemReports/problemReportLogs.ts";
import * as ProblemReportService from "../../../problemReports/ProblemReportService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ProblemReportToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ProblemReportToolkit, {
  t3_report_problem: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { thread } = yield* McpInvocationContext.McpInvocationContext;
      const reports = yield* ProblemReportService.ProblemReportService;
      return yield* reports
        .submit({
          reportId: reportIdOf([thread?.threadId ?? "", input.about, input.note]),
          note: input.note,
          detected: null,
          ...(input.about === "tandem" ? { area: "tandem" as const } : {}),
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
          ),
        );
    }),
  ),
});
