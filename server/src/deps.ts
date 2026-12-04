import type { Config } from './config';
import type { DB } from './db/open';
import type { Logger } from './log';
import type { RateLimiter, TurnstileVerifier } from './security';

export interface AppDeps {
  db: DB;
  config: Config;
  now: () => number;
  /** Server secret (hex) used for HMACs (IP hashing). Stored in DATA_DIR/secret. */
  secret: string;
  turnstile: TurnstileVerifier | null;
  limiter: RateLimiter;
  log: Logger;
  /** Directory holding uploaded files (DATA_DIR/files). */
  filesDir: string;
}
