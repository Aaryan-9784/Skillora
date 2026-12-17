const crypto = require("crypto");
const logger = require("./logger");

class JobQueue {
  constructor() {
    this.queue = [];
    this.deadLetterQueue = [];
    this.activeCount = 0;
    this.completedCount = 0;
    this.processing = false;
  }

  enqueue(name, taskFn, { maxAttempts = 3, baseDelayMs = 500 } = {}) {
    const job = {
      id: crypto.randomUUID(),
      name,
      taskFn,
      maxAttempts,
      baseDelayMs,
      attempts: 0,
      createdAt: Date.now(),
    };
    this.queue.push(job);
    this._scheduleProcess();
    return job.id;
  }

  _scheduleProcess() {
    if (this.processing) return;
    this.processing = true;
    setImmediate(() => this._processNext());
  }

  async _processNext() {
    if (this.queue.length === 0) {
      this.processing = false;
      return;
    }

    const job = this.queue.shift();
    this.activeCount += 1;
    job.attempts += 1;

    try {
      await job.taskFn();
      this.completedCount += 1;
    } catch (err) {
      if (job.attempts < job.maxAttempts) {
        const delay = job.baseDelayMs * Math.pow(2, job.attempts - 1);
        logger.warn(
          `[JobQueue] Job "${job.name}" (${job.id}) failed attempt ${job.attempts}/${job.maxAttempts}: ${err.message}. Retrying in ${delay}ms`
        );
        const timer = setTimeout(() => {
          this.queue.push(job);
          this._scheduleProcess();
        }, delay);
        if (typeof timer.unref === "function") timer.unref();
      } else {
        logger.error(
          `[JobQueue] Job "${job.name}" (${job.id}) exhausted ${job.maxAttempts} attempts -> DLQ: ${err.message}`
        );
        this.deadLetterQueue.push({
          id: job.id,
          name: job.name,
          attempts: job.attempts,
          error: err.message,
          failedAt: new Date().toISOString(),
        });
      }
    } finally {
      this.activeCount -= 1;
      setImmediate(() => this._processNext());
    }
  }

  getStats() {
    return {
      queued: this.queue.length,
      active: this.activeCount,
      completed: this.completedCount,
      deadLetterCount: this.deadLetterQueue.length,
    };
  }

  getDeadLetterJobs() {
    return [...this.deadLetterQueue];
  }

  reset() {
    this.queue = [];
    this.deadLetterQueue = [];
    this.activeCount = 0;
    this.completedCount = 0;
    this.processing = false;
  }
}

module.exports = new JobQueue();
module.exports.JobQueue = JobQueue;
