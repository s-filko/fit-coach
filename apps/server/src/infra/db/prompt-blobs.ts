/**
 * `prompt_blobs` hash → content resolution, shared by every reader of a stored request (DRY,
 * cache-accounting plan Task 1 follow-up, R2): `observability/transcript-reader.ts` (print-transcript)
 * and `ai/llm-call-recorder.ts` (the previous-call lookup for cache attribution) both need the same
 * "given these hashes, what did the blob contain, or did BR-LLM-011 already prune it" query.
 */
import { createHash } from 'node:crypto';

import { inArray } from 'drizzle-orm';

import { db } from './drizzle';
import { promptBlobs } from './schema';

/**
 * A missing key (not in the returned map) means the hash was never stored at all — should not
 * happen; a present key with a `null` value means the row exists but BR-LLM-011's prune already
 * dropped its content.
 */
export async function resolveBlobContents(hashes: readonly string[]): Promise<Map<string, string | null>> {
  if (hashes.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({ hash: promptBlobs.hash, content: promptBlobs.content })
    .from(promptBlobs)
    .where(inArray(promptBlobs.hash, hashes));
  return new Map(rows.map(r => [r.hash, r.content]));
}

/**
 * Stores a system prompt once per distinct text and returns its hash (INV-LLM-008 dedup). An upsert, not an
 * insert-if-absent: BR-LLM-011's blob prune can null a blob's `content` once no unpruned row references it, and
 * identical text hashing to the same key later must restore it. The one implementation behind both the graph's
 * recorder and the agent audit importer.
 */
export async function storePromptBlob(text: string): Promise<string> {
  const hash = createHash('sha256').update(text).digest('hex');
  await db
    .insert(promptBlobs)
    .values({ hash, content: text })
    .onConflictDoUpdate({ target: promptBlobs.hash, set: { content: text } });
  return hash;
}
