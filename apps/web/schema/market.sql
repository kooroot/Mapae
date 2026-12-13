-- Only the marketplace Worker uses these tables. All timestamps are Unix milliseconds.
CREATE INDEX IF NOT EXISTS market_session_owner ON arcade_sessions(origin, owner);
CREATE TABLE IF NOT EXISTS market_passkeys (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    origin TEXT NOT NULL,
    public_key TEXT NOT NULL,
    handle TEXT NOT NULL,
    counter INTEGER NOT NULL,
    created INTEGER NOT NULL,
    last_used INTEGER
);
CREATE INDEX IF NOT EXISTS market_passkeys_owner ON market_passkeys(origin, owner);

-- A seller can only expose typed query fields on an existing, fixed GET path.
CREATE TABLE IF NOT EXISTS market_inputs (
    slug TEXT NOT NULL,
    item TEXT NOT NULL,
    url TEXT NOT NULL,
    fields TEXT NOT NULL,
    PRIMARY KEY(slug, item)
);

-- One distinct signed attempt. No query, wallet signature, ticket or API response.
CREATE TABLE IF NOT EXISTS market_sales (
    leaf TEXT PRIMARY KEY,
    slug TEXT NOT NULL,
    item TEXT NOT NULL,
    price INTEGER NOT NULL CHECK(price > 0),
    pay_to TEXT NOT NULL,
    payer TEXT NOT NULL,
    created INTEGER NOT NULL,
    delivered INTEGER NOT NULL DEFAULT 0,
    tx TEXT UNIQUE,
    confirmed INTEGER
);
CREATE INDEX IF NOT EXISTS market_sales_shop ON market_sales(slug, created DESC);
CREATE INDEX IF NOT EXISTS market_sales_expiry ON market_sales(created);

-- Each task is a bounded, signed plan. One encrypted, one-use permission per slot.
-- due and claimed_until are indexed so an idle minute does not scan past jobs.
CREATE TABLE IF NOT EXISTS market_tasks (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    payer TEXT NOT NULL,
    plan TEXT NOT NULL,
    created INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    budget INTEGER NOT NULL CHECK (budget > 0),
    state TEXT NOT NULL CHECK (state IN ('active','paused','cancelled','done')),
    next_at INTEGER,
    lease TEXT,
    claimed_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS market_tasks_due ON market_tasks(state, next_at, claimed_until);
CREATE INDEX IF NOT EXISTS market_tasks_queue ON market_tasks(owner, next_at, created, id) WHERE state = 'active';
CREATE INDEX IF NOT EXISTS market_tasks_wallet ON market_tasks(owner, created DESC);
CREATE INDEX IF NOT EXISTS market_tasks_retention ON market_tasks(expires);
CREATE TABLE IF NOT EXISTS market_steps (
    task TEXT NOT NULL REFERENCES market_tasks(id) ON DELETE CASCADE,
    pos INTEGER NOT NULL,
    agent TEXT NOT NULL,
    leaf TEXT NOT NULL UNIQUE,
    pay_to TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price > 0),
    due INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    permit TEXT,
    state TEXT NOT NULL CHECK (state IN ('ready','sent','paid','skipped','failed','cancelled')),
    reason TEXT,
    started INTEGER,
    block_start TEXT,
    checked INTEGER,
    tx TEXT UNIQUE,
    result TEXT,
    PRIMARY KEY(task, pos),
    CHECK ((state = 'ready') = (permit IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS market_steps_pending ON market_steps(state, checked);
CREATE INDEX IF NOT EXISTS market_steps_sent ON market_steps(task) WHERE state = 'sent';
CREATE INDEX IF NOT EXISTS market_steps_due ON market_steps(state, expires);

-- Update a single heartbeat. No per-minute event log or wallet details.
CREATE TABLE IF NOT EXISTS market_scheduler (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    last_success INTEGER NOT NULL
);
