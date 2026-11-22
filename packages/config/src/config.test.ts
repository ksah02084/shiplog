import { availableParallelism } from 'node:os';
import { type AppError, isAppError } from '@shiplog/core';
import { describe, expect, test } from 'vitest';
import { LLM_DEFAULT_MODELS, loadWebConfig, loadWorkerConfig } from './index';

const webEnv = {
  DATABASE_URL: 'postgres://shiplog:shiplog@localhost:5432/shiplog',
  APP_BASE_URL: 'http://localhost:3000',
};

const workerEnv = {
  DATABASE_URL: 'postgres://shiplog:shiplog@localhost:5432/shiplog',
  REDIS_URL: 'redis://localhost:6379',
  GITHUB_TOKEN: 'token-value',
  EMAIL_HMAC_KEY: 'k'.repeat(32),
};

function invalidIssues(load: () => unknown): { name: string; message: string }[] {
  try {
    load();
  } catch (e) {
    expect(isAppError(e, 'CONFIG_INVALID')).toBe(true);
    return (e as AppError).details?.issues as { name: string; message: string }[];
  }
  throw new Error('expected CONFIG_INVALID');
}

describe('loadWebConfig', () => {
  test('applies defaults from ARCHITECTURE 12', () => {
    expect(loadWebConfig(webEnv)).toEqual({
      nodeEnv: 'development',
      logLevel: 'info',
      databaseUrl: webEnv.DATABASE_URL,
      appBaseUrl: webEnv.APP_BASE_URL,
      refreshCooldownMinutes: 60,
      maxActiveRuns: 20,
      trustedProxyHops: 0,
    });
  });

  test('reads overrides', () => {
    const config = loadWebConfig({
      ...webEnv,
      NODE_ENV: 'production',
      LOG_LEVEL: 'debug',
      REFRESH_COOLDOWN_MINUTES: '5',
      MAX_ACTIVE_RUNS: '3',
      TRUSTED_PROXY_HOPS: '2',
    });
    expect(config).toMatchObject({
      nodeEnv: 'production',
      logLevel: 'debug',
      refreshCooldownMinutes: 5,
      maxActiveRuns: 3,
      trustedProxyHops: 2,
    });
  });

  test('rejects a negative or absurd number of trusted proxy hops', () => {
    for (const value of ['-1', '11', 'two']) {
      const issues = invalidIssues(() => loadWebConfig({ ...webEnv, TRUSTED_PROXY_HOPS: value }));
      expect(issues.map((issue) => issue.name)).toEqual(['TRUSTED_PROXY_HOPS']);
    }
  });

  test('requires DATABASE_URL and APP_BASE_URL', () => {
    const names = invalidIssues(() => loadWebConfig({})).map((issue) => issue.name);
    expect(names).toEqual(['DATABASE_URL', 'APP_BASE_URL']);
  });

  test('rejects invalid URLs', () => {
    const issues = invalidIssues(() =>
      loadWebConfig({ DATABASE_URL: 'mysql://localhost/db', APP_BASE_URL: 'not a url' }),
    );
    expect(issues.map((issue) => issue.name)).toEqual(['DATABASE_URL', 'APP_BASE_URL']);
  });

  test('does not require worker-only variables', () => {
    expect(() => loadWebConfig(webEnv)).not.toThrow();
  });
});

describe('loadWorkerConfig', () => {
  test('defaults match ARCHITECTURE 12 and the guardrails in 11', () => {
    expect(loadWorkerConfig(workerEnv)).toEqual({
      nodeEnv: 'development',
      logLevel: 'info',
      databaseUrl: workerEnv.DATABASE_URL,
      redisUrl: workerEnv.REDIS_URL,
      githubToken: 'token-value',
      emailHmacKey: workerEnv.EMAIL_HMAC_KEY,
      dataDir: '.data',
      workerConcurrency: 2,
      allowPrivateRepos: false,
      maxRepoSizeMb: 2048,
      maxCommits: 300_000,
      maxPrs: 20_000,
      blameMaxFiles: 20_000,
      blameMaxLines: 3_000_000,
      blameConcurrency: Math.max(1, Math.min(8, availableParallelism() - 1)),
      blameFileTimeoutMs: 30_000,
      blameStageBudgetMs: 2_700_000,
      cloneTimeoutMs: 1_800_000,
      githubRateReserve: 250,
      runRetention: 2,
      refreshIntervalHours: 0,
      refreshCooldownMinutes: 60,
      maxActiveRuns: 20,
      llm: {
        provider: null,
        concurrency: 4,
        maxPrSummariesPerRun: 2000,
        narrativeMinPrs: 3,
        maxNarrativesPerRun: 200,
        rateLimitBudgetMs: 1_800_000,
      },
    });
  });

  test('reports a missing DATABASE_URL and an invalid MAX_COMMITS in one CONFIG_INVALID', () => {
    const { DATABASE_URL: _omitted, ...rest } = workerEnv;
    const issues = invalidIssues(() => loadWorkerConfig({ ...rest, MAX_COMMITS: 'abc' }));
    expect(issues.map((issue) => issue.name).sort()).toEqual(['DATABASE_URL', 'MAX_COMMITS']);
  });

  test('RUN_RETENTION keeps at least the current and the previous run', () => {
    expect(loadWorkerConfig({ ...workerEnv, RUN_RETENTION: '2' }).runRetention).toBe(2);
    const issues = invalidIssues(() => loadWorkerConfig({ ...workerEnv, RUN_RETENTION: '1' }));
    expect(issues.map((issue) => issue.name)).toEqual(['RUN_RETENTION']);
  });

  test('error message lists every issue and never echoes values', () => {
    try {
      loadWorkerConfig({ ...workerEnv, GITHUB_TOKEN: '', EMAIL_HMAC_KEY: 'short-secret-value' });
    } catch (e) {
      const message = (e as AppError).message;
      expect(message).toContain('GITHUB_TOKEN: is required');
      expect(message).toContain('EMAIL_HMAC_KEY: must be at least 32 characters');
      expect(message).not.toContain('short-secret-value');
      return;
    }
    throw new Error('expected CONFIG_INVALID');
  });

  test('treats empty strings as unset, as written in .env.example', () => {
    const config = loadWorkerConfig({
      ...workerEnv,
      NODE_ENV: '',
      DATA_DIR: '',
      WORKER_CONCURRENCY: '',
      ALLOW_PRIVATE_REPOS: '',
      LLM_PROVIDER: '',
      ANTHROPIC_API_KEY: '',
      LLM_FAST_MODEL: '',
    });
    expect(config.nodeEnv).toBe('development');
    expect(config.dataDir).toBe('.data');
    expect(config.workerConcurrency).toBe(2);
    expect(config.allowPrivateRepos).toBe(false);
    expect(config.llm.provider).toBeNull();
  });

  test('an empty required variable is reported as missing', () => {
    const issues = invalidIssues(() => loadWorkerConfig({ ...workerEnv, REDIS_URL: '' }));
    expect(issues).toEqual([{ name: 'REDIS_URL', message: 'is required' }]);
  });

  test('booleans accept only true and false', () => {
    expect(loadWorkerConfig({ ...workerEnv, ALLOW_PRIVATE_REPOS: 'true' }).allowPrivateRepos).toBe(
      true,
    );
    expect(loadWorkerConfig({ ...workerEnv, ALLOW_PRIVATE_REPOS: 'false' }).allowPrivateRepos).toBe(
      false,
    );
    for (const bad of ['1', '0', 'yes', 'TRUE', 'True', 'on']) {
      const issues = invalidIssues(() =>
        loadWorkerConfig({ ...workerEnv, ALLOW_PRIVATE_REPOS: bad }),
      );
      expect(issues.map((issue) => issue.name)).toEqual(['ALLOW_PRIVATE_REPOS']);
    }
  });

  test('numbers are coerced from strings and range-checked', () => {
    expect(loadWorkerConfig({ ...workerEnv, MAX_PRS: '500' }).maxPrs).toBe(500);
    for (const bad of ['0', '-1', '1.5', '1e3', ' ', 'NaN', '99999999999999999999']) {
      const issues = invalidIssues(() =>
        loadWorkerConfig({ ...workerEnv, WORKER_CONCURRENCY: bad, MAX_PRS: bad }),
      );
      expect(issues.map((issue) => issue.name)).toContain('WORKER_CONCURRENCY');
    }
    expect(
      loadWorkerConfig({ ...workerEnv, REFRESH_INTERVAL_HOURS: '0' }).refreshIntervalHours,
    ).toBe(0);
  });

  test('the scheduled refresh reads the same cooldown and capacity variables as the web app', () => {
    const config = loadWorkerConfig({
      ...workerEnv,
      REFRESH_INTERVAL_HOURS: '12',
      REFRESH_COOLDOWN_MINUTES: '0',
      MAX_ACTIVE_RUNS: '3',
    });
    expect(config).toMatchObject({
      refreshIntervalHours: 12,
      refreshCooldownMinutes: 0,
      maxActiveRuns: 3,
    });
    const names = invalidIssues(() =>
      loadWorkerConfig({ ...workerEnv, REFRESH_INTERVAL_HOURS: '-1', MAX_ACTIVE_RUNS: '0' }),
    ).map((issue) => issue.name);
    expect(names).toEqual(['REFRESH_INTERVAL_HOURS', 'MAX_ACTIVE_RUNS']);
  });

  test('requires every worker secret and URL', () => {
    const names = invalidIssues(() => loadWorkerConfig({})).map((issue) => issue.name);
    expect(names).toEqual(['DATABASE_URL', 'REDIS_URL', 'GITHUB_TOKEN', 'EMAIL_HMAC_KEY']);
  });

  test('parses LLM variables and budgets', () => {
    const config = loadWorkerConfig({
      ...workerEnv,
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'g-key',
      LLM_FAST_MODEL: 'fast-x',
      LLM_SMART_MODEL: 'smart-y',
      LLM_CONCURRENCY: '8',
      LLM_MAX_PR_SUMMARIES_PER_RUN: '10',
      LLM_NARRATIVE_MIN_PRS: '5',
      LLM_MAX_NARRATIVES_PER_RUN: '7',
      LLM_RATE_LIMIT_BUDGET_MS: '60000',
    });
    expect(config.llm).toEqual({
      provider: 'gemini',
      apiKey: 'g-key',
      fastModel: 'fast-x',
      smartModel: 'smart-y',
      concurrency: 8,
      maxPrSummariesPerRun: 10,
      narrativeMinPrs: 5,
      maxNarrativesPerRun: 7,
      rateLimitBudgetMs: 60_000,
    });
  });

  test('rejects an unknown LLM provider', () => {
    const issues = invalidIssues(() => loadWorkerConfig({ ...workerEnv, LLM_PROVIDER: 'openai' }));
    expect(issues.map((issue) => issue.name)).toEqual(['LLM_PROVIDER']);
  });

  test('output is deep-frozen', () => {
    const config = loadWorkerConfig(workerEnv);
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.llm)).toBe(true);
    expect(() => {
      (config as { maxPrs: number }).maxPrs = 1;
    }).toThrow(TypeError);
  });

  describe('LLM provider selection (ARCHITECTURE 8.1)', () => {
    const llm = (extra: Record<string, string>) => loadWorkerConfig({ ...workerEnv, ...extra }).llm;

    test('no provider and no key: disabled', () => {
      expect(llm({}).provider).toBeNull();
    });

    test('an Anthropic key alone selects Anthropic with its default models', () => {
      expect(llm({ ANTHROPIC_API_KEY: 'a' })).toMatchObject({
        provider: 'anthropic',
        apiKey: 'a',
        fastModel: 'claude-haiku-5-5',
        smartModel: 'claude-sonnet-5-5',
      });
    });

    test('a Gemini key alone selects Gemini with its verified default models', () => {
      expect(llm({ GEMINI_API_KEY: 'g' })).toMatchObject({
        provider: 'gemini',
        apiKey: 'g',
        fastModel: LLM_DEFAULT_MODELS.gemini.fast,
        smartModel: LLM_DEFAULT_MODELS.gemini.smart,
      });
      expect(LLM_DEFAULT_MODELS.gemini).toEqual({
        fast: 'gemini-4-hydrogen',
        smart: 'gemini-4-neon',
      });
    });

    test('both keys without LLM_PROVIDER prefer Anthropic', () => {
      expect(llm({ ANTHROPIC_API_KEY: 'a', GEMINI_API_KEY: 'g' })).toMatchObject({
        provider: 'anthropic',
        apiKey: 'a',
      });
    });

    test('an explicit provider wins over key order and uses its own key', () => {
      expect(
        llm({ LLM_PROVIDER: 'gemini', ANTHROPIC_API_KEY: 'a', GEMINI_API_KEY: 'g' }),
      ).toMatchObject({ provider: 'gemini', apiKey: 'g' });
      expect(llm({ LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'a' }).provider).toBe('anthropic');
    });

    test('an explicit provider with its key missing is CONFIG_INVALID', () => {
      expect(
        invalidIssues(() => loadWorkerConfig({ ...workerEnv, LLM_PROVIDER: 'anthropic' })),
      ).toEqual([
        { name: 'ANTHROPIC_API_KEY', message: 'is required when LLM_PROVIDER is "anthropic"' },
      ]);
      // The other provider's key does not count.
      expect(
        invalidIssues(() =>
          loadWorkerConfig({ ...workerEnv, LLM_PROVIDER: 'gemini', ANTHROPIC_API_KEY: 'a' }),
        ).map((issue) => issue.name),
      ).toEqual(['GEMINI_API_KEY']);
    });

    test('model overrides replace the defaults per tier; an empty key counts as unset', () => {
      expect(llm({ ANTHROPIC_API_KEY: 'a', LLM_FAST_MODEL: 'my-fast' })).toMatchObject({
        fastModel: 'my-fast',
        smartModel: 'claude-sonnet-5-5',
      });
      expect(llm({ ANTHROPIC_API_KEY: '', GEMINI_API_KEY: 'g' }).provider).toBe('gemini');
    });
  });
});
