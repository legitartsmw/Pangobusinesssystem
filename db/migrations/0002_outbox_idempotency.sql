-- 0002_outbox_idempotency
-- Transactional outbox, consumer idempotency and command idempotency (ADR-0004).
-- Tenant-owned tables carry organization_id now; row-level security policies are added in
-- P1-LN04 (tenant isolation), when the `organizations` table and tenant context exist.
-- Rollback note: forward-only; the tables are empty until events are written.

-- Per-aggregate sequence counter. The row lock taken by "INSERT .. ON CONFLICT DO UPDATE" is
-- held until the writing transaction ends, so sequence numbers follow commit order.
CREATE TABLE outbox_sequences (
  organization_id uuid   NOT NULL,
  aggregate_type  text   NOT NULL,
  aggregate_id    uuid   NOT NULL,
  last_sequence   bigint NOT NULL CHECK (last_sequence >= 1),
  PRIMARY KEY (organization_id, aggregate_type, aggregate_id)
);

CREATE TABLE outbox_events (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL,
  branch_id       uuid,
  type            text        NOT NULL CHECK (type ~ '^[A-Z][A-Za-z0-9]*$'),
  version         integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  aggregate_type  text        NOT NULL,
  aggregate_id    uuid        NOT NULL,
  sequence        bigint      NOT NULL CHECK (sequence >= 1),
  payload         jsonb       NOT NULL,
  actor           jsonb       NOT NULL,
  correlation_id  uuid        NOT NULL,
  causation_id    uuid,
  request_id      text,
  occurred_at     timestamptz NOT NULL,
  -- delivery state (the only columns that may change after insert)
  status          text        NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'delivered', 'dead_letter')),
  attempts        integer     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at    timestamptz NOT NULL DEFAULT now(),
  last_error      text,
  delivered_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, aggregate_type, aggregate_id, sequence)
);

-- Relay claim query: next due pending events.
CREATE INDEX outbox_events_claim_idx ON outbox_events (available_at, id) WHERE status = 'pending';
-- Operations view of parked events.
CREATE INDEX outbox_events_dead_letter_idx ON outbox_events (created_at) WHERE status = 'dead_letter';

-- Events are immutable facts: only delivery state may change, delivered events never reopen,
-- and only delivered events may be deleted (retention).
CREATE FUNCTION outbox_events_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'delivered' THEN
      RAISE EXCEPTION 'outbox events that are not delivered cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;

  IF ROW(NEW.id, NEW.organization_id, NEW.branch_id, NEW.type, NEW.version, NEW.aggregate_type,
         NEW.aggregate_id, NEW.sequence, NEW.payload, NEW.actor, NEW.correlation_id,
         NEW.causation_id, NEW.request_id, NEW.occurred_at, NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.id, OLD.organization_id, OLD.branch_id, OLD.type, OLD.version, OLD.aggregate_type,
         OLD.aggregate_id, OLD.sequence, OLD.payload, OLD.actor, OLD.correlation_id,
         OLD.causation_id, OLD.request_id, OLD.occurred_at, OLD.created_at) THEN
    RAISE EXCEPTION 'outbox event content is immutable';
  END IF;

  IF OLD.status = 'delivered' AND NEW.status <> 'delivered' THEN
    RAISE EXCEPTION 'a delivered outbox event cannot be reopened';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER outbox_events_guard
  BEFORE UPDATE OR DELETE ON outbox_events
  FOR EACH ROW EXECUTE FUNCTION outbox_events_guard();

-- Consumer-level idempotency: a consumer applies an event at most once.
CREATE TABLE processed_events (
  consumer     text        NOT NULL,
  event_id     uuid        NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);

-- Command-level idempotency: a row exists (committed) only when its response is stored, because
-- the row is written in the same transaction as the business effect it protects.
CREATE TABLE idempotency_keys (
  organization_id uuid        NOT NULL,
  key             uuid        NOT NULL,
  endpoint        text        NOT NULL,
  request_hash    text        NOT NULL,
  response_status integer     CHECK (response_status BETWEEN 200 AND 299),
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,
  expires_at      timestamptz NOT NULL,
  PRIMARY KEY (organization_id, key, endpoint)
);

CREATE INDEX idempotency_keys_expires_idx ON idempotency_keys (expires_at);
