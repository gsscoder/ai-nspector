import type { Report } from "@/types";

// A saved report with one analyzed module; tests override what they check.
export function makeReport(overrides: Partial<Report> & Pick<Report, "id">): Report {
  return {
    projectId: "app",
    kind: "modules",
    analysis: "slop",
    model: "test-model",
    createdAt: "2026-12-18T10:00:00Z",
    cancelled: false,
    durationSecs: 1,
    requested: 1,
    cacheKey: "abc123",
    modules: [{ moduleId: "core", moduleName: "Core", status: "done", text: "finding", error: null, paths: [] }],
    agentPrompt: null,
    agentPromptEdited: false,
    outdated: false,
    saveError: null,
    ...overrides,
  };
}
