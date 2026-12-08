/** Compile preview response mapper (same shape as the Bun task-compile-service). */
import type { CompiledTask } from "../../../src/server/task-compile-service.ts";
import type { UpstreamBody } from "../../../src/server/upstream-payload-builder.ts";

export interface CompileResponse {
  text: string;
  refOrder: string[];
  perModel: Record<string, { apiModel: string; ok: boolean; error?: string; omittedParams: string[]; payload: UpstreamBody }>;
}

export function toCompileResponse(compiled: CompiledTask): CompileResponse {
  const perModel: CompileResponse["perModel"] = {};
  for (const m of compiled.models) {
    const plan = compiled.plans.get(m.key)!;
    perModel[m.key] = { apiModel: m.apiModel, ok: plan.ok, ...(plan.error ? { error: plan.error } : {}), omittedParams: plan.omittedParams, payload: plan.payload };
  }
  return { text: compiled.text, refOrder: compiled.refOrder, perModel };
}
