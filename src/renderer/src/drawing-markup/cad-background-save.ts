export class CadBackgroundSave<Project = never> {
  private jobs: {
    save: () => Promise<void>;
    replaceable: boolean;
    key?: unknown;
    projects: readonly Project[];
  }[] = [];
  private running: Promise<void> | null = null;
  private error: Error | null = null;
  constructor(
    private changed: (pending: boolean) => void,
    private failed: (error: Error) => void,
  ) {}
  get pending() {
    return this.jobs.length > 0;
  }
  *retainedProjects(): Iterable<Project> {
    for (const job of this.jobs) yield* job.projects;
  }
  enqueue(save: () => Promise<void>, projects: readonly Project[] = []) {
    this.jobs.push({ save, replaceable: false, projects });
    this.changed(true);
    this.start();
  }
  /** Only for complete document snapshots, never independent asset operations. */
  enqueueLatest(save: () => Promise<void>, key?: unknown, projects: readonly Project[] = []) {
    const tail = this.jobs.at(-1);
    const job = { save, replaceable: true, key, projects };
    if (this.jobs.length > 1 && tail?.replaceable && tail.key === key)
      this.jobs[this.jobs.length - 1] = job;
    else this.jobs.push(job);
    if (this.error && this.supersedeOversizedHead(this.error)) this.error = null;
    this.changed(true);
    this.start();
  }
  private supersedeOversizedHead(error: Error) {
    const [head, next] = this.jobs;
    // This error is raised while preparing assets, before publishing a snapshot.
    // Never step over another context or a separate document operation.
    if (
      !("code" in error) ||
      error.code !== "CAD_OUTPUT_TOO_LARGE" ||
      !head?.replaceable ||
      !next?.replaceable ||
      head.key === undefined ||
      head.key !== next.key
    )
      return false;
    this.jobs.shift();
    return true;
  }
  private start() {
    if (this.running || this.error || !this.pending) return;
    this.running = Promise.resolve()
      .then(async () => {
        while (this.jobs.length) {
          try {
            await this.jobs[0]!.save();
            this.jobs.shift();
          } catch (error) {
            if (!(error instanceof Error) || !this.supersedeOversizedHead(error)) throw error;
          }
        }
      })
      .catch((error: unknown) => {
        this.error = error instanceof Error ? error : new Error(String(error));
        this.failed(this.error);
      })
      .finally(() => {
        this.running = null;
        this.changed(this.pending);
        this.start();
      });
  }
  async flush() {
    this.error = null;
    this.start();
    while (this.running) {
      await this.running;
      if (this.error) return false;
      this.start();
    }
    return !this.pending;
  }
}
