/**
 * Temporary hosting for translation inputs in a private Cloudflare R2 bucket (S3 API): upload a
 * file, then hand out a signed GET link that Aidge can download for 72 hours. Credentials come
 * from `<images>/r2-credentials.json` = `{endpoint, bucket, accessKeyId, secretAccessKey}`.
 * Expired objects are removed by the bucket's own lifecycle rule on `assets/`, not by the app.
 * Nothing here logs credentials or signed links.
 */
import { chmodSync, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { HttpError, isRecord } from "./http-utils.ts";

export const R2_CREDENTIALS_FILE = "r2-credentials.json";
export const SIGNED_LINK_SECONDS = 72 * 3600;
const FIELDS = ["endpoint", "bucket", "accessKeyId", "secretAccessKey"] as const;
/**
 * Bun adds these to every signed S3 request even when explicit keys are given, and neither an
 * option nor deleting them at runtime stops it. A link built that way would carry the shell's
 * AWS token to Aidge, so uploading is refused instead.
 */
const SESSION_TOKEN_VARS = ["AWS_SESSION_TOKEN", "S3_SESSION_TOKEN"];

type R2Credentials = Record<(typeof FIELDS)[number], string>;

export const r2Configured = (imagesDir: string): boolean => existsSync(join(imagesDir, R2_CREDENTIALS_FILE));

function loadR2Credentials(imagesDir: string): R2Credentials {
  const path = join(imagesDir, R2_CREDENTIALS_FILE);
  if (!existsSync(path)) throw new HttpError(400, `File upload is not set up (${R2_CREDENTIALS_FILE} is missing); paste a URL instead`);
  let raw: unknown;
  try {
    // A hand-made file may be group/world readable; tighten it on first load.
    if ((statSync(path).mode & 0o077) !== 0) chmodSync(path, 0o600);
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // The parser's message can quote the file's contents, so it is not passed on.
    throw new HttpError(500, `${R2_CREDENTIALS_FILE} is unreadable or not valid JSON`);
  }
  const missing = FIELDS.filter((f) => !isRecord(raw) || typeof raw[f] !== "string" || !(raw[f] as string).trim());
  if (missing.length) throw new HttpError(500, `${R2_CREDENTIALS_FILE} is missing: ${missing.join(", ")}`);
  const creds = Object.fromEntries(FIELDS.map((f) => [f, (raw as R2Credentials)[f].trim()])) as R2Credentials;
  if (!/^https?:\/\/[^/]/i.test(creds.endpoint)) throw new HttpError(500, `'endpoint' in ${R2_CREDENTIALS_FILE} must be an http(s) URL`);
  return creds;
}

export interface HostedFile {
  url: string;
  expiresAt: string;
}

export async function hostTemporarily(imagesDir: string, key: string, body: Blob, contentType: string): Promise<HostedFile> {
  const creds = loadR2Credentials(imagesDir);
  const tokenVar = SESSION_TOKEN_VARS.find((name) => process.env[name]);
  if (tokenVar) {
    throw new HttpError(409, `File upload is off because ${tokenVar} is set where the server was started; unset it and restart, or paste a URL instead`);
  }
  const s3 = new Bun.S3Client({ ...creds, region: "auto" });
  try {
    await s3.write(key, body, { type: contentType });
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    throw new HttpError(502, `Upload to Cloudflare R2 failed${typeof code === "string" ? ` (${code})` : ""}; check ${R2_CREDENTIALS_FILE}`);
  }
  const expiresAt = new Date(Date.now() + SIGNED_LINK_SECONDS * 1000).toISOString();
  return { url: s3.presign(key, { expiresIn: SIGNED_LINK_SECONDS }), expiresAt };
}
