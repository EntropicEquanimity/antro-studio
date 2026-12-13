import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compose } from "../src/app/compose.js";
import { StudioApi } from "../src/api/api.js";
import { loadConfig } from "../src/config/config.js";

test("person can cancel, restore, and permanently delete a video; agents cannot", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "antro-cancel-"));
  try {
    const cfg = loadConfig(path.resolve("studio.yaml"));
    const s = compose({ ...cfg, home: tmp, projectsDir: path.join(tmp, "projects"), ideasDir: path.join(tmp, "ideas"), indexFile: path.join(tmp, "index.db") });
    await s.ready();

    const person = new StudioApi(s, "person");
    const agent = new StudioApi(s, "agent:claude");

    const created = await person.projectNew({ title: "Throwaway Video", brand: "EMG", format: "short" });
    const id = created.project.id;

    // Agents cannot cancel or delete
    await assert.rejects(() => agent.projectCancel(id), /person/i);
    await assert.rejects(() => agent.projectDelete(id), /person/i);

    // Person cancels -> hidden from default projectList, still present when includeCancelled=true
    await person.projectCancel(id, "changed my mind");
    assert.equal((await person.projectList()).some((v) => v.project.id === id), false);
    assert.equal((await person.projectList({ includeCancelled: true })).some((v) => v.project.id === id), true);

    // Agent is blocked from advancing a cancelled project
    await assert.rejects(() => agent.advance(id), /cancelled/i);

    // Person restores -> back on the active list
    await person.projectRestore(id);
    assert.equal((await person.projectList()).some((v) => v.project.id === id), true);

    // Person permanently deletes -> folder removed from disk
    await person.projectDelete(id);
    assert.equal((await person.projectList({ includeCancelled: true })).some((v) => v.project.id === id), false);

    s.close();
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
