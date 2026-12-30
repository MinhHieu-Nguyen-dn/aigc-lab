/**
 * Estimated USD cost of one image generation request (pure; shared by the Bun runner and the
 * Cloudflare Worker): output images at the 1K or 2K price, plus reference images billed once per
 * request whatever the number of outputs.
 */
import type { CatalogModel } from "./catalog-store.ts";
import { isHighRes } from "./generation-params-validation.ts";

/** 2K output uses the model's 2K price when it has one. */
function outputPrice(model: CatalogModel, size: string): number {
  return isHighRes(size) && model.pricePerImage2k !== undefined ? model.pricePerImage2k : model.pricePerImage;
}

export function estimateImageCost(model: CatalogModel, request: { size: string; outputImages: number; refImages: number }): number {
  const cost = outputPrice(model, request.size) * request.outputImages + (model.inputPricePerImage ?? 0) * request.refImages;
  return Math.round(cost * 1e6) / 1e6;
}
