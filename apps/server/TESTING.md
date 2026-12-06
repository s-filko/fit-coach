# Testing Rules Checklist (Fastify / FitCoach)

**Purpose:** Strict, unambiguous rules. Easy to read, easy to follow, easy to verify. No ambiguity. This file is the single source of truth for humans and AI.  

---

## 0) Quick AI Self-Check Before Any Test
- [ ] Test type defined: Unit / Integration / E2E.
- [ ] File path matches test type.
- [ ] File name matches required pattern.
- [ ] No hardcoded secrets, ports, paths, or credentials.
- [ ] **No duplicate test cases or logic** (check existing tests first).
- [ ] **Middleware logic tested in dedicated middleware tests only**.
- [ ] **Same operation not tested in both unit and integration**.
- [ ] Test is isolated, data is unique, state is cleaned.
- [ ] Assertions cover status/headers (for API) and body.
- [ ] Time/randomness stabilized if it affects results.
- [ ] Logs are silent in tests.
- [ ] Coverage and time budgets respected.
- [ ] Follows examples in section 16 (Reference Examples).  

---

## 1) Test Types and Location
**Unit (next to code):**
- Path: `src/**/__tests__/*.unit.test.ts`  
- MUST NOT access DB, network, FS, queues.  
- MUST mock all external dependencies.  

**Integration (separate):**
- Path: `tests/integration/**/*.integration.test.ts`  
- ALLOWED: real test DB, repositories, routes.  
- MUST rollback state after each test (transaction rollback or explicit cleanup).  

**E2E (separate):**
- Path: `tests/e2e/**/*.e2e.test.ts`  
- ALLOWED: whole application. Prefer `fastify.inject`, no real port binding.  

---

## 2) Naming and Structure
- File names: `*.unit.test.ts`, `*.integration.test.ts`, `*.e2e.test.ts`.  
- Test descriptions must be behavioral and explicit:  
  ```ts
  it('should return 400 when userId is missing', async () => { /* ... */ });
  ```
- Use AAA pattern: Arrange → Act → Assert. One Act per test.  

```ts
// Example: AAA pattern
type Repo = { updateProfileData: jest.Mock };
describe('UserService', () => {
  it('should update profile data', async () => {
    // Arrange
    const repo: Repo = { updateProfileData: jest.fn() };
    const service = new UserService(repo as unknown as UserRepository);
    // Act
    await service.updateProfileData('123', { name: 'Alice' });
    // Assert
    expect(repo.updateProfileData).toHaveBeenCalledWith('123', { name: 'Alice' });
  });
});
```

---

## 3) Environment and Configs
- Only allowed env files: `.env.test`, `.env.test.integration`, `.env.test.e2e`.  
- NEVER use dev/prod env in tests.  
- Unit: server MUST NOT be started.  
- Integration: start via `buildServer()` and `fastify.inject`.  
- E2E: run full app, preferably via `inject`.  
- Aliases in Jest supported: `@app/*`, `@domain/*`, `@infra/*`, `@shared/*`, `@config/*`, `@main/*` (see `apps/server/jest.config.cjs`).  
- Unit coverage is off by default; use the `test:coverage*` scripts for reports.  

---

## 4) Database and Data
- Integration/E2E:  
  - One container/connection per suite.  
  - Transaction per test with rollback OR full table cleanup in `afterEach`.  
  - Data only via factories. Values MUST be unique (`Date.now()` + `Math.random()` if needed).  
  - Tests MUST NOT depend on each other. No “created in A → used in B”.  

Example transaction rollback (pseudo-code):  
```ts
// All comments in code are in English
let tx: any;
// tx is a transactional context; all operations must use tx
beforeEach(async () => { tx = await db.begin(); });
afterEach(async () => { await tx.rollback(); });
```

```ts
// Example: Integration test with transaction rollback
describe('UserRepository – integration', () => {
  let tx: any;
  // tx is a transactional context; all operations must use tx
  beforeEach(async () => { tx = await db.begin(); });
  afterEach(async () => { await tx.rollback(); });

  it('should create user inside transaction', async () => {
    const user = await tx.userRepository.create({ provider: 'tg', providerUserId: 'u1' });
    expect(user.id).toBeDefined();
  });
});
```

```ts
// Example: Test data factory
const createTestUser = (overrides: Partial<User> = {}): User => ({
  id: `user_${Date.now()}_${Math.random()}`,
  provider: 'telegram',
  providerUserId: `test_${Date.now()}`,
  profileStatus: 'incomplete' as const,
  ...overrides,
});
```

---

## 5) Mocks and Stubs
- Unit: mock all external boundaries (DB, HTTP, FS, queues).  
  - Type-safe: `jest.Mocked<T>`.  
  - `as any` is FORBIDDEN.  

```ts
// Example: Unit test with type-safe mock
const mockRepo = {
  create: jest.fn(),
  findByProvider: jest.fn(),
} as unknown as jest.Mocked<UserRepository>;
```

it('should call repository with correct args', async () => {
  const service = new UserService(mockRepo);
  await service.upsertUser({ provider: 'tg', providerUserId: 'u1' });
  expect(mockRepo.findByProvider).toHaveBeenCalledWith('tg', 'u1');
});
```

- Integration/E2E: infra mocks are FORBIDDEN.  
  - Only allowed: stubs of external **out-of-process** services when sandbox is impossible (e.g. `nock` with fixed fixtures).  

---

## 6) API Contracts and Schemas
- Use `fastify-type-provider-zod`. Validate BOTH requests and responses.  
- Error format is unified: `{ error: { message: string } }`.  
- For public API: minimal OpenAPI snapshot is allowed (must be consciously updated).  

---

## 7) Assertions and Errors
- For HTTP: MUST assert status code, `content-type`, JSON shape, required fields.  
- MUST NOT test private methods. Only public behavior.  
- For errors: MUST assert both code and body format.  

```ts
// Example: API error handling test
it('should return unified error format', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/bot/chat', payload: {} });
  expect(res.statusCode).toBe(400);
  const json = res.json();
  expect(json).toEqual({ error: { message: expect.any(String) } });
});
```

---

## 8) Time, UUID, Randomness
- Stabilize time/random if it affects assertions:
  ```ts
  jest.useFakeTimers().setSystemTime(new Date('2024-01-01T00:00:00Z'));
  jest.spyOn(Math, 'random').mockReturnValue(0.42);
  ```
- Use deterministic UUID generators or stub functions.  

---

## 9) Snapshots
- ALLOWED only for large stable structures (OpenAPI JSON, big objects).  
- FORBIDDEN for small primitives or dynamic values.  
- Any snapshot update MUST include explanation in PR.  

---

## 10) Coverage and Budgets
- Unit: ≥ 80%, each test < 100 ms.  
- Integration: ≥ 70%, each test < 2 s.  
- E2E: cover key flows, each test < 30 s.  
- Coverage thresholds enforced in CI. Violations block merge.  

---

## 11) Run Scripts
From `apps/server` (full list in `package.json`):

| Script | What it runs |
|---|---|
| `npm run test:unit` | Unit suites (`**/__tests__/**/*.unit.test.ts`, `tests/unit/**`), no database |
| `npm run test:scenarios` | DB-backed scenarios (`tests/integration/scenarios/**`, incl. the agent runtime under `scenarios/agent/`) |
| `npm run test:integration` | Every DB-backed integration suite (`tests/integration/**`, scenarios included) |
| `npm run test:e2e` | E2E suites (`RUN_E2E=1`) |
| `npm run test:coverage*` | The same with coverage |

### Integration DB Setup
- Integration tests need a running Postgres:
  - `docker compose up -d db` (from the repo root)
  - `npm run test:integration` (sets `RUN_DB_TESTS=1`; `DB_NAME` in `.env.test` must end in `_test`)
- The shared test setup resets the schema and applies every `drizzle/*.sql` migration only with `RUN_DB_TESTS=1`
  (see `src/app/test/setup.ts`); with `RUN_DB_TESTS=1` the same file closes each test file's
  `@infra/db/drizzle` pool in `afterAll` (the pool lives in that file's module registry, so there is no global teardown).
- A suite that needs a database of its own (a migration or a cross-database copy) creates and drops a throwaway
  database whose name ends in `_test` (e.g. `tests/integration/database/runtime-cleanup-migration.integration.test.ts`).

### The agent runtime in tests
- No suite talks to a model. Jest maps `@anthropic-ai/claude-agent-sdk` to `tests/helpers/claude-agent-sdk.stub.ts`
  (the real package is ESM-only); it provides only the MCP builders (`tool`, `createSdkMcpServer`).
- Coach turns are driven through the real `CoachTurnService` with a scripted `query` (an async generator of SDK
  messages) — see `tests/integration/scenarios/agent/coach-turn-harness.ts` and `scripted-query.integration.test.ts`.
  Assertions are on the DB end state and the reply, never on internals.
- Runs with the real model (local server, test DB, the personal subscription token) are the live harness of
  claude-runtime-r1 T10a/T10b, not part of these suites.

---

## 12) Lint and Test Quality
- ESLint + `eslint-plugin-jest`.  
- `.only` / `.skip` FORBIDDEN in CI.  
- `console.log` FORBIDDEN in tests.  
- Avoid `as any`.  

---

## 13) CI/CD
- Unit — ALWAYS run.  
- Integration/E2E — separate jobs, enabled via flags.  
- Any flaky test → quarantine + ticket with deadline.  

---

## 14) PR Policy
- Any new public API → integration test.  
- Critical business logic → unit test.  
- Refactor with no behavior change → tests MUST NOT change. If changed, reason MUST be explained.  

---

## 15) Anti-Patterns (FORBIDDEN)
- Mixing unit and integration in one file.
- Placing integration/E2E next to source code.
- Duplicate test cases at same level.
- **Testing middleware logic in every API endpoint** (create dedicated middleware tests).
- **Testing repository operations in both unit and integration** without clear purpose separation.
- **Copy-pasting test code across multiple files**.
- Hardcoding secrets, URLs, ports, creds.
- Testing private methods.
- Leaving DB state after test.  

---

## 15.1) Test Level Responsibilities (CRITICAL)

### Unit Tests (MUST test):
- **Pure business logic** (no external dependencies)
- **Algorithm correctness**
- **Data transformation**
- **Validation rules**
- **Error handling** (with mocked dependencies)

### Unit Tests (MUST NOT test):
- **Middleware logic** (create dedicated middleware tests)
- **Database operations** (only with mocks)
- **HTTP responses** (except error codes from business logic)
- **External service integrations**

### Integration Tests (MUST test):
- **API endpoints** with real server (Fastify routes)
- **Database operations** with real DB (transactions)
- **Service interactions** with real dependencies
- **Middleware behavior** (dedicated middleware tests)
- **End-to-end flows** within application

### Integration Tests (MUST NOT test):
- **Pure business logic** (belongs to unit tests)
- **External API calls** (use mocks/stubs)
- **Complex algorithms** (unit test with mocks)

### Special Case: Contract Unit Tests
**ALLOWED Exception:** Repository interaction unit tests with mocks
- **Purpose:** Fast feedback during development
- **Naming:** `*.contract.unit.test.ts`
- **Must include:** Clear explanation of why they exist alongside integration tests
- **Example:** `user.service.contract.unit.test.ts` complements `user.service.integration.test.ts`

---

## 15.2) Common Duplication Patterns to Avoid

### ❌ WRONG: Testing middleware in every API endpoint
```ts
// AVOID: This pattern creates 10+ duplicate tests
describe('POST /api/bot/users', () => {
  it('should return 401 when x-api-key missing', ...)  // DUPLICATE
  it('should return 403 when x-api-key invalid', ...)  // DUPLICATE
  it('should create user when valid', ...)
})

describe('POST /api/bot/chat', () => {
  it('should return 401 when x-api-key missing', ...)  // DUPLICATE
  it('should return 403 when x-api-key invalid', ...)  // DUPLICATE
  it('should process message when valid', ...)
})
```

### ✅ CORRECT: Dedicated middleware tests + endpoint tests
```ts
// Dedicated middleware test
describe('API Key Middleware – integration', () => {
  it('should return 401 when x-api-key missing', ...)
  it('should return 403 when x-api-key invalid', ...)
  it('should allow request when x-api-key valid', ...)
})

// API endpoint tests (only business logic)
describe('POST /api/bot/users – integration', () => {
  it('should create user with valid data', ...)
  it('should handle duplicate user creation', ...)
})

describe('POST /api/bot/chat – integration', () => {
  it('should process message with valid user', ...)
  it('should handle invalid message format', ...)
})
```

### ❌ WRONG: Testing same operation in unit + integration
```ts
// Unit test
describe('UserService.updateProfileData – unit', () => {
  it('should handle empty profile data', ...)  // DUPLICATE LOGIC
})

// Integration test
describe('UserService.updateProfileData – integration', () => {
  it('should handle empty profile data', ...)  // DUPLICATE LOGIC
})
```

### ✅ CORRECT: Different purposes, different tests
```ts
// Unit test: Pure logic with mocks
describe('UserService.updateProfileData – unit', () => {
  it('should validate input data format', ...)
  it('should handle null/undefined values', ...)
  it('should call repository with correct parameters', ...)
})

// Integration test: Real database behavior
describe('UserService.updateProfileData – integration', () => {
  it('should persist data to database', ...)
  it('should handle database connection errors', ...)
  it('should rollback on transaction failure', ...)
})
```

---

## 15.3) Test Organization Strategy

### By Responsibility (Recommended):
```
tests/
├── unit/                          # Pure logic, no external deps
│   ├── business-logic/           # Domain rules, algorithms
│   ├── data-validation/          # Input/output validation
│   └── utilities/                # Helper functions
├── integration/                   # Real components, isolated
│   ├── api/                      # HTTP endpoints
│   ├── middleware/               # Cross-cutting concerns
│   ├── services/                 # Service interactions
│   └── database/                 # Data persistence
└── e2e/                          # Full application flows
    ├── user-journeys/           # Complete user scenarios
    └── admin-journeys/          # Administrative workflows
```

### By Component Type:
```
tests/
├── middleware/                   # Shared middleware logic
│   ├── auth.integration.test.ts
│   ├── cors.integration.test.ts
│   └── validation.integration.test.ts
├── api/                         # API endpoints (no middleware dups)
│   ├── users.integration.test.ts
│   ├── chat.integration.test.ts
│   └── admin.integration.test.ts
├── services/                    # Service layer
│   ├── user.service.unit.test.ts
│   ├── user.service.integration.test.ts
│   └── registration.service.integration.test.ts
└── repositories/                # Data layer
    ├── user.repository.unit.test.ts
    └── user.repository.integration.test.ts
```

---

## 16.1) Unit Test Example with Mocks
```ts
// All comments in code are in English
import { UserService } from '../user.service';

const mockRepository = {
  updateProfileData: jest.fn(),
  getById: jest.fn(),
} as jest.Mocked<any>;

describe('UserService.isRegistrationComplete - unit', () => {
  let service: UserService;

  beforeEach(() => {
    service = new UserService(mockRepository);
  });

  it('should return true for complete status', () => {
    const result = service.isRegistrationComplete({
      id: '123',
      profileStatus: 'complete'
    });
    expect(result).toBe(true);
  });
});
```

---

## 16.2) Test Data Factory Pattern
```ts
// All comments in code are in English
const createTestUser = (overrides: Partial<User> = {}): User => ({
  id: `user_${Date.now()}_${Math.random()}`,
  profileStatus: 'incomplete' as const,
  age: 25,
  gender: 'female' as const,
  ...overrides
});

// Usage
describe('UserService', () => {
  it('should handle complete profile', () => {
    const user = createTestUser({ profileStatus: 'complete' });
    expect(service.isRegistrationComplete(user)).toBe(true);
  });
});
```

---

## 16.3) Error Handling Patterns (Unit/Integration)
```ts
// All comments in code are in English

// Unit test: Mock error handling
describe('UserService.updateProfileData - unit error handling', () => {
  it('should throw when repository fails', async () => {
    mockRepository.updateProfileData.mockRejectedValue(
      new Error('Database connection failed')
    );

    await expect(
      service.updateProfileData('user-123', { age: 25 })
    ).rejects.toThrow('Database connection failed');
  });
});

// Integration test: Real error handling
describe('UserService.updateProfileData - integration error handling', () => {
  it('should handle database connection errors', async () => {
    // Simulate real DB failure (network issue, timeout, etc.)
    // Test with actual repository and test database
    await expect(
      service.updateProfileData('user-123', { age: 25 })
    ).rejects.toThrow();
  });
});
```

---

## 16.4) API Integration Test Example (Fastify)
```ts
// All comments in code are in English
import { buildServer } from '@/app/server';

describe('POST /api/bot/chat – integration', () => {
  let app: ReturnType<typeof buildServer>;
  beforeAll(async () => {
    app = buildServer();
    await app.ready();
  });
  afterAll(async () => { await app.close(); });

  it('should return 400 when body is invalid', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/bot/chat', payload: {} });
    expect(res.statusCode).toBe(400);
    expect(res.headers['content-type']).toContain('application/json');
    const json = res.json();
    expect(json).toEqual(expect.objectContaining({ error: expect.any(Object) }));
  });
});
```

---

## 16.5) E2E Test Example (User Journey)
```ts
// All comments in code are in English
describe('User Registration Journey - E2E', () => {
  let app: ReturnType<typeof buildServer>;

  beforeAll(async () => {
    app = buildServer();
    await app.ready();
    // Optionally: Seed initial data if needed
  });

  afterAll(async () => {
    await app.close();
    // Clean up any created data
  });

  it('should allow user to complete full registration flow', async () => {
    // Step 1: User provides basic info
    const basicInfo = {
      provider: 'telegram',
      providerUserId: `e2e_${Date.now()}`
    };

    let res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: basicInfo
    });
    expect(res.statusCode).toBe(200);
    const user = res.json();

    // Step 2: User updates profile
    res = await app.inject({
      method: 'PUT',
      url: `/api/bot/users/${user.id}/profile`,
      payload: {
        age: 25,
        gender: 'female',
        height: 165,
        weight: 60,
        fitnessLevel: 'intermediate',
        fitnessGoal: 'lose weight'
      }
    });
    expect(res.statusCode).toBe(200);

    // Step 3: Verify profile is complete
    res = await app.inject({
      method: 'GET',
      url: `/api/bot/users/${user.id}/profile`
    });
    expect(res.statusCode).toBe(200);
    const profile = res.json();
    expect(profile.profileStatus).toBe('complete');

    // Step 4: User can now use chat feature
    res = await app.inject({
      method: 'POST',
      url: '/api/bot/chat',
      payload: {
        userId: user.id,
        message: 'Hello, I want to start my fitness journey!'
      }
    });
    expect(res.statusCode).toBe(200);
  });

  it('should handle incomplete profile gracefully', async () => {
    // Similar test but with incomplete profile
    const basicInfo = {
      provider: 'telegram',
      providerUserId: `e2e_incomplete_${Date.now()}`
    };

    let res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: basicInfo
    });
    expect(res.statusCode).toBe(200);
    const user = res.json();

    // Try to chat without complete profile
    res = await app.inject({
      method: 'POST',
      url: '/api/bot/chat',
      payload: {
        userId: user.id,
        message: 'Hello!'
      }
    });
    expect(res.statusCode).toBe(200);
    const response = res.json();
    // Should guide user to complete profile
    expect(response.message).toContain('profile');
  });
});
```

---

## 17) Common AI Mistakes to Avoid
```ts
// ❌ WRONG: Testing private methods
expect(service['privateMethod']).toHaveBeenCalled();

// ✅ CORRECT: Testing public behavior
expect(service.getUser(userId)).toEqual(expectedUser);

// ❌ WRONG: Hardcoded values in integration tests
const user = { id: '123', name: 'John' };

// ✅ CORRECT: Unique values for each test
const user = { id: `user_${Date.now()}`, name: 'John' };

// ❌ WRONG: Not cleaning up state
describe('Integration Test', () => {
  it('creates user', async () => {
    await createUser(); // State persists!
  });
});

// ✅ CORRECT: Transaction rollback
let tx: any;
beforeEach(async () => { tx = await db.begin(); });
afterEach(async () => { await tx.rollback(); });
```

---

## 18) Lessons Learned - Duplication Analysis (CURRENT PROJECT)

### 🎯 **Mistakes Made During Recent Refactoring:**

#### 1. **Middleware Logic Duplication**
**Problem:** API key authentication tested in every endpoint (4 duplicates)
```ts
// FOUND: 4 identical tests across different API endpoints
it('should return 401 when x-api-key header is missing', ...)
```

**Root Cause:** Documentation didn't specify "middleware logic belongs to dedicated tests"
**Impact:** 6+ duplicate tests, maintenance overhead

#### 2. **Repository Operation Duplication**
**Problem:** Same operations tested in unit + integration
```ts
// FOUND: Same logic tested twice
describe('UserService.updateProfileData – unit', () => {
  it('should handle empty profile data', ...)  // DUPLICATE
})
describe('UserService.updateProfileData – integration', () => {
  it('should handle empty profile data', ...)  // DUPLICATE
})
```

**Root Cause:** Unclear separation of concerns between unit/integration
**Impact:** Redundant test coverage, confusion about test purposes

#### 3. **User Creation Duplication**
**Problem:** User creation tested in multiple contexts
```ts
// FOUND: 5 variations of user creation tests
it('should create user with minimal required data', ...)
it('should create user with different providers independently', ...)
it('should create user inside transaction', ...)
```

**Root Cause:** No guidelines on test granularity vs duplication
**Impact:** Overlapping coverage, inconsistent test naming

### 📋 **Immediate Action Plan:**

#### Phase 1: Middleware Consolidation (High Priority)
```bash
# Create dedicated middleware tests
tests/integration/middleware/
├── auth.integration.test.ts      # API key logic
├── cors.integration.test.ts      # CORS handling
└── validation.integration.test.ts # Input validation
```

#### Phase 2: Repository Test Cleanup (Medium Priority)
```bash
# Unit tests: Pure logic with mocks
src/**/__tests__/*.unit.test.ts

# Integration tests: Real DB operations
tests/integration/database/*.integration.test.ts
```

#### Phase 3: API Endpoint Refactoring (Low Priority)
```bash
# Remove auth tests from endpoints
tests/integration/api/*.integration.test.ts  # Only business logic
```

### 🔧 **New Rules Added to Prevent Future Issues:**

1. **Middleware Logic Rule:** "Middleware logic tested in dedicated middleware tests only"
2. **Cross-Level Rule:** "Same operation not tested in both unit and integration"
3. **Purpose Separation:** Clear distinction between testing WHAT vs testing HOW

### 📊 **Expected Results After Cleanup:**
- **Before:** 126 tests with significant duplication
- **After:** ~80-90 tests with clear separation of concerns
- **Coverage:** Maintained or improved
- **Maintenance:** Significantly reduced

---

## 19) Manual Smoke Testing (curl)

Use these commands to verify the running dev server after code changes.
The server must already be running (`lsof -i :3000` to check).

### Prerequisites
- Dev server running on port 3000
- API key: value of `BOT_API_KEY` from `apps/server/.env` (default: `dev-key`)
- A Telegram id registered in `user_accounts` (`provider_user_id`); the bot routes name the sender by `telegramId`

### 19.1) Health Check (no auth required)
```bash
curl -s http://localhost:3000/health
# Expected: {"status":"ok", ...}
```

### 19.2) Chat — Basic Greeting (complete profile user)
```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: dev-key" \
  -d '{"telegramId": <TELEGRAM_ID>, "message": "hi"}'
# Expected 200: {"data":{"content":"...", "timestamp":"..."}}
# Verify: response is a greeting, not a stale answer from previous context.
```

### 19.3) Chat — Follow-up Message (context continuity)
```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: dev-key" \
  -d '{"telegramId": <TELEGRAM_ID>, "message": "how are you?"}'
# Expected 200: response references the previous greeting and maintains context.
```

### 19.4) Registration Flow (registration-status user)
```bash
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: dev-key" \
  -d '{"telegramId": <REG_TELEGRAM_ID>, "message": "hi"}'
# Expected 200: bot starts collecting profile data (asks for age, gender, etc.)
```

### 19.5) Bot Auth Validation
```bash
# Missing key — expect 401
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" \
  -d '{"telegramId": 1, "message": "test"}'

# Wrong key — expect 403
curl -s -X POST http://localhost:3000/api/bot/chat \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: wrong-key" \
  -d '{"telegramId": 1, "message": "test"}'
```

### 19.6) Mini App — Profile (initData auth)
```bash
# In dev mode HMAC is skipped, only user JSON is parsed
curl -s http://localhost:3000/api/app/profile \
  -H 'X-Init-Data: user=%7B%22id%22%3A1%2C%22first_name%22%3A%22Dev%22%2C%22username%22%3A%22devuser%22%7D&auth_date=1234567890&hash=mock'
# Expected 200: {"data":{"id":"...","username":"devuser",...}}

# Missing header — expect 401
curl -s http://localhost:3000/api/app/profile
# Expected 401: {"error":{"message":"Missing X-Init-Data"}}
```

### 19.7) Verify Logs (after any manual test)
```bash
# One-shot read, NEVER use tail -f
tail -n 50 logs/server.log | cat
# Check for: no ERROR/WARN entries, correct status codes, reasonable response times.
```

### What to Watch For
- **Stale context**: the coach answers an old question instead of the current message. Check the turn with
  `npm run print-transcript` (the run's rows in stream order, its `llm_calls` rows and the run header with mode and
  cost).
- **Wrong mode**: the run header's `mode` does not match the user's state (a workout in progress must be `workout`).
- **Slow responses**: a turn with several tool calls can take tens of seconds; the run row's `latency_ms` and
  `num_turns` show where it went.

---

**Maintenance:** This document MUST be updated with every process change. Any exception MUST be explicitly documented here.  
