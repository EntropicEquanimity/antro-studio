export type RenderState = {
  state: "idle" | "running" | "done" | "failed";
  quality?: "preview" | "final";
  fraction: number;
  startedAt?: number;
  error?: string;
  file?: string;
  pass?: boolean;
};

export class RenderJobs {
  private jobs = new Map<string, RenderState>();

  constructor(private run: (id: string, quality: "preview" | "final", onProgress: (f: number) => void) => Promise<{ file: string; report: { pass: boolean } }>) {
  }

  start(id: string, quality: "preview" | "final"): RenderState {
    if (this.jobs.get(id)?.state === "running") {
      const err = new Error("already rendering");
      (err as any).code = "busy";
      throw err;
    }

    const state: RenderState = {
      state: "running",
      quality,
      fraction: 0,
      startedAt: Date.now()
    };

    this.jobs.set(id, state);

    this.run(id, quality, (fraction) => {
      if (this.jobs.has(id)) {
        const currentState = this.jobs.get(id)!;
        if (currentState.state === "running") {
          currentState.fraction = Math.min(Math.max(0, fraction), 1);
          this.jobs.set(id, currentState);
        }
      }
    }).then(({ file, report }) => {
      if (this.jobs.has(id)) {
        const currentState = this.jobs.get(id)!;
        if (currentState.state === "running") {
          currentState.state = "done";
          currentState.fraction = 1;
          currentState.file = file;
          currentState.pass = report.pass;
          this.jobs.set(id, currentState);
        }
      }
    }).catch((error) => {
      if (this.jobs.has(id)) {
        const currentState = this.jobs.get(id)!;
        if (currentState.state === "running") {
          currentState.state = "failed";
          currentState.error = (error as Error).message;
          this.jobs.set(id, currentState);
        }
      }
    });

    return { ...state };
  }

  get(id: string): RenderState {
    const state = this.jobs.get(id)!;
    return state ? { ...state } : { state: "idle", fraction: 0 };
  }
}
