/**
 * Redis Connection Configuration for BullMQ Job Queues & Distributed Leases
 */
export interface RedisConfig {
  host: string;
  port: number;
  password?: string;
  tls?: boolean;
  maxRetriesPerRequest: number | null;
}

export function getRedisConfig(): RedisConfig {
  const url = process.env.REDIS_URL || 'redis://localhost:6379';
  const parsed = new URL(url);

  return {
    host: parsed.hostname || 'localhost',
    port: parseInt(parsed.port || '6379', 10),
    password: parsed.password || undefined,
    maxRetriesPerRequest: null, // Required by BullMQ
  };
}

export interface QueueJob<T = any> {
  id: string;
  name: string;
  data: T;
  runAt: number; // UTC timestamp ms when job becomes eligible for execution
  processed: boolean;
  failed: boolean;
  attempts: number;
  error?: string;
}

export class InMemoryJobQueue {
  private queue: Map<string, QueueJob> = new Map();

  async add<T = any>(
    name: string,
    data: T,
    opts?: { delay?: number }
  ): Promise<QueueJob<T>> {
    const id = `job_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const delay = opts?.delay || 0;
    const runAt = Date.now() + delay;

    const job: QueueJob<T> = {
      id,
      name,
      data,
      runAt,
      processed: false,
      failed: false,
      attempts: 0,
    };

    this.queue.set(id, job);
    return job;
  }

  async getJobs(): Promise<QueueJob[]> {
    return Array.from(this.queue.values());
  }

  async getDueJobs(currentTimeMs?: number): Promise<QueueJob[]> {
    const now = currentTimeMs !== undefined ? currentTimeMs : Date.now();
    return Array.from(this.queue.values()).filter(
      (job) => !job.processed && !job.failed && job.runAt <= now
    );
  }

  async markCompleted(jobId: string): Promise<void> {
    const job = this.queue.get(jobId);
    if (job) {
      job.processed = true;
      job.attempts += 1;
    }
  }

  async markFailed(jobId: string, error: string): Promise<void> {
    const job = this.queue.get(jobId);
    if (job) {
      job.failed = true;
      job.error = error;
      job.attempts += 1;
    }
  }

  async remove(jobId: string): Promise<boolean> {
    return this.queue.delete(jobId);
  }

  clear(): void {
    this.queue.clear();
  }
}
