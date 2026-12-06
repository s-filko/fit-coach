/**
 * Test helpers for the agent tool suites (claude-runtime-r1 T11a-T11c): uuids in a reply, and the word-match catalog
 * search. Calling a tool the way the MCP layer does is `tests/helpers/mcp-tools.ts`.
 */
import type { IEmbeddingService, IExerciseRepository } from '@domain/training/ports';

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** Every distinct uuid in a reply text. */
export function uuidsIn(text: string): string[] {
  return [...new Set(text.match(UUID_RE) ?? [])];
}

/**
 * Semantic search cannot run on the test database (the ONNX model does not load inside jest's vm context and the
 * seeded exercises carry no vectors; see the T5 suite). The vector step is replaced by a word match over the real
 * catalog rows: a row is a hit when its name contains every word of the text last passed to `embed`. Everything else
 * on the repository is the real one.
 */
export function catalogWithWordSearch(exerciseRepo: IExerciseRepository): {
  exerciseRepository: IExerciseRepository;
  embeddingService: IEmbeddingService;
} {
  let lastText = '';
  const words = (s: string): string[] => s.toLowerCase().match(/[a-z]+/g) ?? [];
  const embeddingService = {
    embed: async (text: string): Promise<number[]> => {
      lastText = text;
      return [0];
    },
    embedBatch: async (texts: string[]): Promise<number[][]> => {
      lastText = texts[texts.length - 1] ?? '';
      return texts.map(() => [0]);
    },
  } as unknown as IEmbeddingService;
  const exerciseRepository = Object.assign(Object.create(exerciseRepo) as IExerciseRepository, {
    searchByEmbedding: async (_vector: number[], opts?: { limit?: number }) => {
      const query = words(lastText);
      return (await exerciseRepo.findAllWithMuscles())
        .filter(e => query.length > 0 && query.every(w => words(e.name).includes(w)))
        .slice(0, opts?.limit ?? 10);
    },
  });
  return { exerciseRepository, embeddingService };
}
