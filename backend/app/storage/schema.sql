-- Схема SQLite Pilot (ARCHITECTURE §11), версия 2.
-- Идентификаторы расчётов, сценариев и симуляций — UUID4 строкой; заявок и планов — целые числа.
-- Служебное время — ISO 8601 UTC; моменты заявок и планов — ISO 8601 со смещением +09:00.
-- Создаётся при каждом старте через CREATE ... IF NOT EXISTS; миграций нет: при другой версии
-- схемы сервер не стартует и просит удалить файл БД (db.py).

CREATE TABLE IF NOT EXISTS orders (
    id          TEXT PRIMARY KEY,
    seed_key    TEXT UNIQUE,
    title       TEXT,
    status      TEXT,
    created_at  TEXT,
    updated_at  TEXT
);

CREATE TABLE IF NOT EXISTS scenarios (
    id               TEXT PRIMARY KEY,
    order_id         TEXT REFERENCES orders ON DELETE CASCADE,
    kind             TEXT,
    name             TEXT,
    inputs_json      TEXT,
    result_json      TEXT,
    result_inputs_json TEXT,  -- CalcInputs, по которым посчитан result_json (result.resolved их не содержит)
    formula_version  TEXT,
    calculated_at    TEXT,
    updated_at       TEXT,
    UNIQUE(order_id, kind)
);

CREATE TABLE IF NOT EXISTS requests (
    id                         INTEGER PRIMARY KEY AUTOINCREMENT,
    seed_key                   TEXT UNIQUE,
    version                    INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    origin_id                  TEXT NOT NULL,
    destination_id             TEXT NOT NULL,
    recipient_unit             TEXT,
    cargo_name                 TEXT NOT NULL,
    cargo_kind                 TEXT NOT NULL CHECK (cargo_kind IN ('part', 'consumable', 'sample', 'other')),
    units                      INTEGER NOT NULL CHECK (units >= 1),
    weight_kg                  REAL NOT NULL CHECK (weight_kg > 0),
    divisible                  INTEGER NOT NULL,
    created_at                 TEXT NOT NULL,
    ready_at                   TEXT NOT NULL,
    deadline_at                TEXT NOT NULL,
    priority                   TEXT NOT NULL CHECK (priority IN ('emergency', 'urgent', 'routine')),
    reason                     TEXT,
    causes_downtime            INTEGER NOT NULL,
    downtime_rate_rub_per_min  REAL,
    state                      TEXT NOT NULL CHECK (state IN ('open', 'assigned', 'in_transit', 'delivered', 'cancelled')),
    linked_forward_request_id  INTEGER REFERENCES requests,
    source_order_id            TEXT,
    source_direction           TEXT,
    provenance_kind            TEXT NOT NULL,
    updated_at                 TEXT NOT NULL,
    CHECK (origin_id <> destination_id),
    CHECK (causes_downtime = 1 OR downtime_rate_rub_per_min IS NULL),
    UNIQUE (source_order_id, source_direction)
);

CREATE TABLE IF NOT EXISTS plans (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    status             TEXT NOT NULL CHECK (status IN ('confirmed', 'in_progress', 'completed', 'cancelled')),
    mode               TEXT NOT NULL,
    vehicle_id         TEXT NOT NULL,
    start_at           TEXT NOT NULL,
    chosen             TEXT NOT NULL CHECK (chosen IN ('empty', 'with_return')),
    lateness_accepted  INTEGER NOT NULL DEFAULT 0,
    idempotency_key    TEXT UNIQUE,
    request_hash       TEXT,
    fingerprint        TEXT,
    snapshot_json      TEXT,
    formula_version    TEXT,
    created_at         TEXT,
    updated_at         TEXT,
    cancelled_at       TEXT
);

CREATE TABLE IF NOT EXISTS plan_requests (
    plan_id     INTEGER NOT NULL REFERENCES plans ON DELETE CASCADE,
    request_id  INTEGER NOT NULL REFERENCES requests,
    direction   TEXT NOT NULL CHECK (direction IN ('forward', 'return')),
    active      INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (plan_id, direction)
);

-- D20: одна заявка — не более одной активной связи с планом, даже при обходе условного обновления.
CREATE UNIQUE INDEX IF NOT EXISTS plan_requests_one_active ON plan_requests(request_id) WHERE active = 1;

-- Задан либо (order_id, scenario_id) — симуляция расчёта, либо plan_id — симуляция плана.
CREATE TABLE IF NOT EXISTS simulations (
    id           TEXT PRIMARY KEY,
    order_id     TEXT REFERENCES orders ON DELETE CASCADE,
    scenario_id  TEXT REFERENCES scenarios ON DELETE CASCADE,
    plan_id      INTEGER REFERENCES plans ON DELETE CASCADE,
    status       TEXT,
    speedup      REAL,
    state_json   TEXT,
    created_at   TEXT,
    updated_at   TEXT,
    CHECK (
        (order_id IS NOT NULL AND scenario_id IS NOT NULL AND plan_id IS NULL)
        OR (order_id IS NULL AND scenario_id IS NULL AND plan_id IS NOT NULL)
    )
);

CREATE TABLE IF NOT EXISTS sim_events (
    id             INTEGER PRIMARY KEY,
    simulation_id  TEXT REFERENCES simulations ON DELETE CASCADE,
    seq            INTEGER,
    wall_time      TEXT,
    model_time_s   REAL,
    type           TEXT,
    message        TEXT,
    payload_json   TEXT,
    visible        INTEGER,
    late           INTEGER
);

-- Демо-архив рейсов для аналитики (ARCHITECTURE §16.1): синтетические записи с фактами рейса (FlightRecord JSON).
-- Рейсы подтверждённых планов здесь не хранятся — они выводятся из plans, simulations и sim_events.
-- Таблица добавлена без смены schema_version: CREATE IF NOT EXISTS создаёт её и в существующей базе.
CREATE TABLE IF NOT EXISTS flight_records (
    id            TEXT PRIMARY KEY,
    seed_key      TEXT UNIQUE,
    code          TEXT NOT NULL UNIQUE,
    departure_at  TEXT NOT NULL,
    record_json   TEXT NOT NULL,
    created_at    TEXT NOT NULL
);

-- Помощник DeepSeek (ARCHITECTURE §17). Таблицы добавлены без смены schema_version: CREATE IF NOT EXISTS создаёт их
-- и в существующей базе, существующие таблицы и данные не меняются.

-- Оценки DeepSeek: снимок входа, контекст, ответ модели и результат проверки — целиком в record_json (AiEstimate).
CREATE TABLE IF NOT EXISTS ai_estimates (
    id           TEXT PRIMARY KEY,
    created_at   TEXT NOT NULL,
    order_id     TEXT,
    inputs_hash  TEXT NOT NULL,
    status       TEXT NOT NULL,
    model        TEXT,
    record_json  TEXT NOT NULL
);

-- Сообщения о происшествии: запись очереди «Требует уточнения» до появления заявки.
-- request_id UNIQUE — из одного происшествия не больше одной заявки, даже при параллельной обработке.
CREATE TABLE IF NOT EXISTS incidents (
    id                         INTEGER PRIMARY KEY AUTOINCREMENT,
    version                    INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    status                     TEXT NOT NULL CHECK (status IN ('needs_clarification', 'converted')),
    processing                 TEXT NOT NULL CHECK (processing IN ('pending', 'done', 'failed')),
    fields_json                TEXT NOT NULL,
    part_suggestions_json      TEXT NOT NULL DEFAULT '[]',
    questions_json             TEXT NOT NULL DEFAULT '[]',
    processed_upto_message_id  INTEGER,
    last_error_json            TEXT,
    model                      TEXT,
    request_id                 INTEGER UNIQUE REFERENCES requests,
    created_at                 TEXT NOT NULL,
    updated_at                 TEXT NOT NULL
);

-- История чата происшествия. operation_id UNIQUE — повтор того же запроса не создаёт второе сообщение.
CREATE TABLE IF NOT EXISTS incident_messages (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    incident_id   INTEGER NOT NULL REFERENCES incidents ON DELETE CASCADE,
    role          TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    text          TEXT NOT NULL,
    operation_id  TEXT UNIQUE,
    created_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_incident_messages_incident ON incident_messages(incident_id);

CREATE TABLE IF NOT EXISTS road_routes (
    origin_id           TEXT,
    destination_id      TEXT,
    status              TEXT,
    distance_m          REAL,
    geometry_json       TEXT,
    snap_origin_m       REAL,
    snap_destination_m  REAL,
    duration_s          REAL,
    provider            TEXT,
    fetched_at          TEXT,
    PRIMARY KEY (origin_id, destination_id)
);

CREATE TABLE IF NOT EXISTS meta (
    key    TEXT PRIMARY KEY,
    value  TEXT
);

CREATE INDEX IF NOT EXISTS idx_scenarios_order ON scenarios(order_id);
CREATE INDEX IF NOT EXISTS idx_simulations_order ON simulations(order_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_simulations_plan ON simulations(plan_id) WHERE plan_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_requests_state ON requests(state);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sim_events_seq ON sim_events(simulation_id, seq);

INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', '2');
