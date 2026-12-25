import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Job } from "./schedule.ts";

export interface State {
  /** the one Telegram chat that may give orders */
  chatId?: number;
  /** the conversation a next message goes on with */
  sessionId?: string;
  /** the version that ran last, to say when it changed */
  version?: string;
  jobs: Job[];
  nextJob: number;
}

export class Store {
  readonly data: State;
  private readonly file: string;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = join(dir, "state.json");
    let read: Partial<State> = {};
    try {
      read = JSON.parse(readFileSync(this.file, "utf8"));
    } catch (e) {
      // a damaged file must not silently forget who the owner is: anybody could pair then
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`cannot read ${this.file}: ${(e as Error).message}`);
    }
    this.data = { jobs: [], nextJob: 1, ...read };
  }

  save(): void {
    writeFileSync(`${this.file}.new`, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(`${this.file}.new`, this.file);
  }
}
