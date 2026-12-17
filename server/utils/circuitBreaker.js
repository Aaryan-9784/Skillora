const ApiError = require("./ApiError");
const logger = require("./logger");

class CircuitBreaker {
  /**
   * @param {Object} options
   * @param {string} [options.name="default"]
   * @param {number} [options.failureThreshold=3]
   * @param {number} [options.resetTimeoutMs=30000]
   * @param {number} [options.timeoutMs=20000]
   */
  constructor({
    name = "default",
    failureThreshold = 3,
    resetTimeoutMs = 30000,
    timeoutMs = 20000,
  } = {}) {
    this.name = name;
    this.failureThreshold = failureThreshold;
    this.resetTimeoutMs = resetTimeoutMs;
    this.timeoutMs = timeoutMs;

    this.state = "CLOSED";
    this.failureCount = 0;
    this.lastFailureAt = null;
    this.nextAttemptAt = 0;
  }

  async exec(fn) {
    const now = Date.now();

    if (this.state === "OPEN") {
      if (now < this.nextAttemptAt) {
        throw new ApiError(
          503,
          `${this.name} service is temporarily unavailable (circuit open). Please retry shortly.`
        );
      }
      this.state = "HALF_OPEN";
    }

    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(fn),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new ApiError(504, `${this.name} request timed out after ${this.timeoutMs}ms`));
          }, this.timeoutMs);
        }),
      ]);

      this.onSuccess();
      return result;
    } catch (err) {
      this.onFailure(err);
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  onSuccess() {
    if (this.state !== "CLOSED") {
      logger.info(`[CircuitBreaker:${this.name}] Recovered -> CLOSED`);
    }
    this.state = "CLOSED";
    this.failureCount = 0;
    this.nextAttemptAt = 0;
  }

  onFailure(err) {
    this.failureCount += 1;
    this.lastFailureAt = Date.now();

    if (this.state === "HALF_OPEN" || this.failureCount >= this.failureThreshold) {
      this.state = "OPEN";
      this.nextAttemptAt = Date.now() + this.resetTimeoutMs;
      logger.warn(
        `[CircuitBreaker:${this.name}] Opened after ${this.failureCount} failures (${err?.message || "error"})`
      );
    }
  }

  getState() {
    return {
      name: this.name,
      state: this.state,
      failureCount: this.failureCount,
      lastFailureAt: this.lastFailureAt,
      nextAttemptAt: this.nextAttemptAt,
    };
  }
}

module.exports = CircuitBreaker;
