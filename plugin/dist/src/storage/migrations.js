/** Forward-only migrations. Never edit a shipped entry; append a new one. */
export const migrations = [
    {
        version: 1,
        sql: `
      CREATE TABLE tasks (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        title              TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
        context_summary    TEXT,
        project_name       TEXT,
        repo_path          TEXT,
        git_branch         TEXT,
        git_commit         TEXT,
        file_refs          TEXT NOT NULL DEFAULT '[]',
        due_at             TEXT,
        status             TEXT NOT NULL DEFAULT 'open'
                           CHECK (status IN ('open', 'done', 'cancelled')),
        notify_state       TEXT NOT NULL DEFAULT 'none'
                           CHECK (notify_state IN ('none', 'pending', 'sending', 'sent', 'failed')),
        notify_attempts    INTEGER NOT NULL DEFAULT 0,
        last_notify_error  TEXT,
        notify_claim_token TEXT,
        notify_claimed_at  TEXT,
        last_notified_at   TEXT,
        snoozed_until      TEXT,
        created_at         TEXT NOT NULL,
        updated_at         TEXT NOT NULL,
        completed_at       TEXT
      );
      CREATE INDEX idx_tasks_fire ON tasks (status, notify_state, coalesce(snoozed_until, due_at));
      CREATE INDEX idx_tasks_project ON tasks (project_name);
      CREATE INDEX idx_tasks_repo ON tasks (repo_path);
      CREATE TABLE locks (
        name       TEXT PRIMARY KEY,
        owner      TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE meta (
        key   TEXT PRIMARY KEY,
        value TEXT
      );
    `,
    },
    {
        // Which assistant conversation created the task, so "Resume" can reopen it.
        version: 2,
        sql: `
      ALTER TABLE tasks ADD COLUMN assistant TEXT CHECK (assistant IN ('claude', 'codex'));
      ALTER TABLE tasks ADD COLUMN session_id TEXT;
    `,
    },
    {
        // The terminal multiplexer the conversation ran in (herdr), so Resume can reopen it there.
        version: 3,
        sql: `
      ALTER TABLE tasks ADD COLUMN multiplexer TEXT;
      ALTER TABLE tasks ADD COLUMN multiplexer_ref TEXT;
    `,
    },
    {
        // More assistants than the two the version-2 CHECK allowed (Amp). SQLite cannot change a
        // CHECK, so the column is replaced by one without it; the program validates the value.
        version: 4,
        sql: `
      ALTER TABLE tasks RENAME COLUMN assistant TO assistant_v2;
      ALTER TABLE tasks ADD COLUMN assistant TEXT;
      UPDATE tasks SET assistant = assistant_v2;
      ALTER TABLE tasks DROP COLUMN assistant_v2;
    `,
    },
];
