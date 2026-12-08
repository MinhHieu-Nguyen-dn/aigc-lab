/**
 * Providers a registered model can belong to. Shared by every model type (image, video, Aidge
 * translation) and by both servers. A new provider needs a request adapter before it is listed here.
 */
import { HttpError } from "./http-utils.ts";

export const MODEL_PROVIDERS = [{ id: "model-studio", label: "Alibaba Cloud Model Studio" }] as const;

export type ModelProviderId = (typeof MODEL_PROVIDERS)[number]["id"];

export const DEFAULT_PROVIDER: ModelProviderId = "model-studio";

/** Catalog rows saved before providers existed have none, so an absent value means the default. */
export function parseProvider(value: unknown, field: string): ModelProviderId {
  if (value === undefined || value === null) return DEFAULT_PROVIDER;
  const found = MODEL_PROVIDERS.find((p) => p.id === value);
  if (!found) throw new HttpError(400, `${field} must be one of: ${MODEL_PROVIDERS.map((p) => p.id).join(", ")}`);
  return found.id;
}
