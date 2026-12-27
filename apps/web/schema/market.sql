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

-- A seller's required JSON fields apply only to the fixed endpoint and future quotes.
CREATE TABLE IF NOT EXISTS market_outputs (
    slug TEXT NOT NULL,
    item TEXT NOT NULL,
    url TEXT NOT NULL,
    terms TEXT NOT NULL,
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
CREATE INDEX IF NOT EXISTS market_sales_payer ON market_sales(payer, created)
    WHERE tx IS NOT NULL AND confirmed IS NOT NULL;
CREATE INDEX IF NOT EXISTS market_sales_pending ON market_sales(payer, created)
    WHERE tx IS NULL;

-- Bound to one signed attempt. Keep the order-time contract, never the payment header,
-- query parameters or account secrets. Result envelopes use distinct authenticated labels.
CREATE TABLE IF NOT EXISTS market_deliveries (
    leaf TEXT PRIMARY KEY REFERENCES market_sales(leaf) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK(source IN ('checkout','task')),
    shop_name TEXT,
    item_name TEXT,
    endpoint TEXT,
    terms TEXT NOT NULL,
    http_status INTEGER,
    http_at INTEGER,
    reported_tx TEXT,
    checked_at INTEGER,
    revision INTEGER NOT NULL DEFAULT 0,
    original TEXT,
    requested INTEGER,
    reply TEXT,
    replied INTEGER,
    received INTEGER,
    CHECK (requested IS NULL OR received IS NULL),
    CHECK ((reply IS NULL) = (replied IS NULL))
);
CREATE INDEX IF NOT EXISTS market_deliveries_requested ON market_deliveries(requested) WHERE requested IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS market_http_success AFTER UPDATE OF http_status ON market_deliveries
WHEN OLD.http_status IS NULL AND NEW.http_status BETWEEN 200 AND 299
BEGIN
    UPDATE market_sales SET delivered=1 WHERE leaf=NEW.leaf;
END;

-- A versioned action trail. No message, buyer identity or copy of a response.
CREATE TABLE IF NOT EXISTS market_delivery_events (
    leaf TEXT NOT NULL REFERENCES market_deliveries(leaf) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK(revision > 0),
    action TEXT NOT NULL CHECK(action IN ('request','reply','restore','receive')),
    at INTEGER NOT NULL,
    reason TEXT NOT NULL,
    PRIMARY KEY(leaf,revision)
);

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
CREATE INDEX IF NOT EXISTS market_steps_paid ON market_steps(task) WHERE state = 'paid' AND tx IS NOT NULL;
CREATE INDEX IF NOT EXISTS market_steps_due ON market_steps(state, expires);

-- Update a single heartbeat. No per-minute event log or wallet details.
CREATE TABLE IF NOT EXISTS market_scheduler (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    last_success INTEGER NOT NULL
);
-- Private briefing preferences share the market session, never a payment permission.
-- Coins and bands are indexed under a random profile ID. Contact details stay sealed.
CREATE TABLE IF NOT EXISTS market_brief_profiles (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL UNIQUE,
    rev TEXT NOT NULL,
    preferences TEXT NOT NULL,
    updated INTEGER NOT NULL,
    next_daily INTEGER,
    last_day TEXT,
    seen INTEGER NOT NULL DEFAULT 0,
    device TEXT UNIQUE,
    subscription TEXT,
    CHECK ((device IS NULL) = (subscription IS NULL))
);
CREATE INDEX IF NOT EXISTS market_brief_due ON market_brief_profiles(next_daily) WHERE next_daily IS NOT NULL;
CREATE TABLE IF NOT EXISTS market_brief_rules (
    profile TEXT NOT NULL REFERENCES market_brief_profiles(id) ON DELETE CASCADE,
    coin TEXT NOT NULL,
    period TEXT NOT NULL CHECK (period IN ('hour','day')),
    threshold REAL NOT NULL CHECK (threshold BETWEEN 0.1 AND 100),
    PRIMARY KEY(profile, coin)
);
CREATE INDEX IF NOT EXISTS market_brief_threshold ON market_brief_rules(coin,period,threshold,profile);

-- Shared feed observations. next_at is the writer lease while a sample is in flight.
CREATE TABLE IF NOT EXISTS market_brief_sources (
    metric TEXT PRIMARY KEY CHECK (metric IN ('quotes','mood','week','upbit','upbitBTC','upbitETH')),
    checked INTEGER NOT NULL,
    next_at INTEGER NOT NULL,
    retries INTEGER NOT NULL,
    sample TEXT
);

-- One replaceable comparison per venue, shared across page views. Never an alert baseline.
CREATE TABLE IF NOT EXISTS market_brief_venues (
    metric TEXT PRIMARY KEY CHECK (metric IN ('coinmarketcap','coingecko','bitstamp','binance','kraken','hyperliquid')),
    checked INTEGER NOT NULL,
    next_at INTEGER NOT NULL,
    retries INTEGER NOT NULL,
    sample TEXT
);

-- Fixed OP block observations. Only the rolling windows and daily BTC/ETH samples are retained.
CREATE TABLE IF NOT EXISTS market_brief_points (
    at INTEGER PRIMARY KEY,
    sample TEXT NOT NULL
);

-- MAPAE publishes derived values only. Each series has its own refresh lease.
CREATE TABLE IF NOT EXISTS market_brief_index (
    metric TEXT PRIMARY KEY CHECK (metric IN ('reference','history','fx')),
    checked INTEGER NOT NULL,
    next_at INTEGER NOT NULL,
    retries INTEGER NOT NULL,
    sample TEXT
);

-- Each publisher advances its own baseline inside the shared row.
CREATE TABLE IF NOT EXISTS market_brief_baseline (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    source_at INTEGER NOT NULL,
    quotes TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS market_brief_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile TEXT NOT NULL REFERENCES market_brief_profiles(id) ON DELETE CASCADE,
    event TEXT NOT NULL,
    created INTEGER NOT NULL,
    content TEXT NOT NULL,
    device TEXT,
    push_at INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    UNIQUE(profile, event)
);
CREATE INDEX IF NOT EXISTS market_brief_inbox ON market_brief_messages(profile,id DESC);
CREATE INDEX IF NOT EXISTS market_brief_expiry ON market_brief_messages(created);
CREATE INDEX IF NOT EXISTS market_brief_delivery ON market_brief_messages(push_at) WHERE push_at IS NOT NULL;

-- Generated only after the first explicit Web Push setup. Encrypted by MARKET_TASK_KEY.
CREATE TABLE IF NOT EXISTS market_brief_vapid (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    sealed TEXT NOT NULL
);

-- Private, read-only agents. Only scheduling, ownership and delivery state are indexed.
-- The plan, previous observations and report bodies are authenticated ciphertext.
CREATE TABLE IF NOT EXISTS market_tool_agents (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    revision TEXT NOT NULL,
    config TEXT NOT NULL,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    next_at INTEGER,
    paused INTEGER NOT NULL DEFAULT 0,
    lease TEXT,
    claimed_until INTEGER NOT NULL DEFAULT 0,
    observed TEXT,
    last_at INTEGER,
    issue TEXT,
    CHECK (paused = 0 OR next_at IS NULL)
);
CREATE INDEX IF NOT EXISTS market_tool_owner ON market_tool_agents(owner,updated DESC);
CREATE INDEX IF NOT EXISTS market_tool_due ON market_tool_agents(next_at,claimed_until) WHERE next_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS market_tool_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent TEXT NOT NULL REFERENCES market_tool_agents(id) ON DELETE CASCADE,
    owner TEXT NOT NULL,
    event TEXT NOT NULL UNIQUE,
    created INTEGER NOT NULL,
    changed INTEGER NOT NULL,
    unread INTEGER NOT NULL,
    failure TEXT,
    report TEXT,
    CHECK ((failure IS NULL) = (report IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS market_tool_history ON market_tool_runs(owner,id DESC);
CREATE INDEX IF NOT EXISTS market_tool_by_agent ON market_tool_runs(agent);
CREATE INDEX IF NOT EXISTS market_tool_retention ON market_tool_runs(created);
