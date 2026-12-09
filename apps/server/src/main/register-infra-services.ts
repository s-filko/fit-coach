import { Container } from '@infra/di/container';

// Global container instance
let globalContainer: Container | null = null;

export function getGlobalContainer(): Container {
  globalContainer ??= new Container();
  return globalContainer;
}

/**
 * Registers all infrastructure service implementations in the DI container
 * This function should be called from the bootstrap process
 */
export async function registerInfraServices(container: Container = getGlobalContainer()): Promise<Container> {
  /**
   * The app clock (INV-TRAINING-007, INV-CONV-010): the one `now` the training domain and the agent runtime, tools and
   * jobs share.
   */
  const now = (): Date => new Date();

  // Lazy load all dependencies to avoid circular imports and config loading issues
  const { DrizzleUserRepository } = await import('@infra/db/repositories/user.repository');
  const { UserService } = await import('@domain/user/services/user.service');
  const { USER_REPOSITORY_TOKEN, USER_SERVICE_TOKEN, USER_FACTS_SERVICE_TOKEN } = await import('@domain/user/ports');
  const { UserFactsRepository } = await import('@infra/db/repositories/user-facts.repository');

  // Training domain
  const { TrainingService } = await import('@domain/training/services/training.service');
  const { ExerciseRepository } = await import('@infra/db/repositories/exercise.repository');
  const { WorkoutPlanRepository } = await import('@infra/db/repositories/workout-plan.repository');
  const { WorkoutSessionRepository } = await import('@infra/db/repositories/workout-session.repository');
  const { SessionExerciseRepository } = await import('@infra/db/repositories/session-exercise.repository');
  const { SessionSetRepository } = await import('@infra/db/repositories/session-set.repository');
  const {
    EMBEDDING_SERVICE_TOKEN,
    EXERCISE_REPOSITORY_TOKEN,
    SESSION_EXERCISE_REPOSITORY_TOKEN,
    SESSION_SET_REPOSITORY_TOKEN,
    TRAINING_SERVICE_TOKEN,
    WORKOUT_PLAN_REPOSITORY_TOKEN,
    WORKOUT_SESSION_REPOSITORY_TOKEN,
  } = await import('@domain/training/ports');

  // Embedding service — loaded lazily, warm-up triggered below after all registrations
  const { EmbeddingService } = await import('@infra/ai/embedding.service');
  const embeddingService = new EmbeddingService();
  container.register(EMBEDDING_SERVICE_TOKEN, embeddingService);

  // Register infrastructure implementations
  container.register(USER_REPOSITORY_TOKEN, new DrizzleUserRepository());
  container.registerFactory(USER_SERVICE_TOKEN, c => new UserService(c.get(USER_REPOSITORY_TOKEN)));
  const userFacts = new UserFactsRepository();
  container.register(USER_FACTS_SERVICE_TOKEN, userFacts);

  // Training repositories
  container.register(EXERCISE_REPOSITORY_TOKEN, new ExerciseRepository());
  container.register(WORKOUT_PLAN_REPOSITORY_TOKEN, new WorkoutPlanRepository());
  container.register(WORKOUT_SESSION_REPOSITORY_TOKEN, new WorkoutSessionRepository());
  container.register(SESSION_EXERCISE_REPOSITORY_TOKEN, new SessionExerciseRepository());
  container.register(SESSION_SET_REPOSITORY_TOKEN, new SessionSetRepository());

  container.registerFactory(
    TRAINING_SERVICE_TOKEN,
    c =>
      new TrainingService(
        c.get(WORKOUT_PLAN_REPOSITORY_TOKEN),
        c.get(WORKOUT_SESSION_REPOSITORY_TOKEN),
        c.get(EXERCISE_REPOSITORY_TOKEN),
        c.get(SESSION_EXERCISE_REPOSITORY_TOKEN),
        c.get(SESSION_SET_REPOSITORY_TOKEN),
        c.get(USER_REPOSITORY_TOKEN),
        c.get(EMBEDDING_SERVICE_TOKEN),
        now,
      ),
  );

  const { loadConfig } = await import('@config/index');
  const config = loadConfig();

  // Speech-to-text (voice-transcription plan, D1/D2): registered even without a
  // key — the adapter reports disabled and the server still boots.
  const { GeminiTranscriber } = await import('@infra/ai/gemini-transcriber');
  const { SPEECH_TRANSCRIBER_TOKEN } = await import('@domain/speech/ports');
  container.register(
    SPEECH_TRANSCRIBER_TOKEN,
    new GeminiTranscriber({
      apiKey: config.AISTUDIO_API_KEY,
      model: config.STT_MODEL,
      apiUrl: config.STT_API_URL,
      timeoutMs: config.STT_TIMEOUT_MS,
      maxOutputTokens: config.STT_MAX_OUTPUT_TOKENS,
    }),
  );

  const { CONVERSATION_RUN_SERVICE_TOKEN, CONVERSATION_RUN_PORT_TOKEN, TRANSCRIPT_PORT_TOKEN } = await import(
    '@domain/conversation/ports'
  );
  const { DrizzleConversationRunService } = await import('@infra/conversation/drizzle-conversation-run.service');
  const { DrizzleTranscriptService } = await import('@infra/conversation/drizzle-transcript.service');
  container.register(CONVERSATION_RUN_SERVICE_TOKEN, new DrizzleConversationRunService());
  container.register(TRANSCRIPT_PORT_TOKEN, new DrizzleTranscriptService());

  // Coach turns run on the Claude Agent SDK (claude-runtime-r1 T8c, D12). The SDK's `getSessionInfo` reads the
  // config dir from this process's environment, so it is set here, before any session is looked up (T7c).
  process.env.CLAUDE_CONFIG_DIR = config.COACH_AGENT_CONFIG_DIR;
  const { query, getSessionInfo } = await import('@anthropic-ai/claude-agent-sdk');
  const { AgentSdkRuntime } = await import('@infra/agent/agent-sdk.runtime');
  const { AgentSessionService } = await import('@infra/agent/agent-session.service');
  const { CoachTurnService } = await import('@infra/agent/coach-turn.service');
  const { AgentSessionCloseJobs } = await import('@infra/agent/jobs/session-close-jobs');
  const { AgentSessionRepository } = await import('@infra/db/repositories/agent-session.repository');
  const { withRunMutex } = await import('@infra/conversation/with-run-mutex');
  const { createLogger } = await import('@shared/logger');

  const agentLogger = createLogger('agent');
  const runtime = new AgentSdkRuntime({
    query,
    getSessionInfo,
    env: { oauthToken: config.CLAUDE_CODE_OAUTH_TOKEN, configDir: config.COACH_AGENT_CONFIG_DIR },
    processEnv: process.env,
    now,
    logger: agentLogger,
  });
  const agentSessionRepo = new AgentSessionRepository();
  const closeJobs = new AgentSessionCloseJobs({
    jobs: runtime,
    sessions: agentSessionRepo,
    userFacts,
    model: config.COACH_AGENT_JOB_MODEL,
    now,
    logger: agentLogger,
  });
  const coachTurns = new CoachTurnService({
    runtime,
    sessions: new AgentSessionService({ repo: agentSessionRepo, runtime, closeJobs, logger: agentLogger }),
    agentSessions: agentSessionRepo,
    transcript: container.get(TRANSCRIPT_PORT_TOKEN),
    runs: container.get(CONVERSATION_RUN_SERVICE_TOKEN),
    userService: container.get(USER_SERVICE_TOKEN),
    trainingService: container.get(TRAINING_SERVICE_TOKEN),
    exerciseRepository: container.get(EXERCISE_REPOSITORY_TOKEN),
    workoutSessionRepo: container.get(WORKOUT_SESSION_REPOSITORY_TOKEN),
    workoutPlanRepository: container.get(WORKOUT_PLAN_REPOSITORY_TOKEN),
    embeddingService,
    userFactsService: userFacts,
    settings: {
      model: config.COACH_AGENT_MODEL,
      effort: config.COACH_AGENT_EFFORT,
      maxTurns: config.COACH_AGENT_MAX_TURNS,
    },
    now,
    logger: agentLogger,
  });
  container.register(
    CONVERSATION_RUN_PORT_TOKEN,
    // D-A, D-12: one conversation run per user at a time.
    withRunMutex(coachTurns, { waitMs: config.LLM_RUN_MUTEX_WAIT_MS }),
  );

  // Kick off model warm-up in background — do not await so server starts immediately
  void embeddingService.warmUp();

  return container;
}
