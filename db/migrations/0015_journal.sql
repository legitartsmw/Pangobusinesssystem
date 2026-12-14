-- 0015_journal
-- The general ledger (P2-LN03, ADR-0005). Forward-only.
-- Invariants enforced in the database, so they hold even if application code is bypassed:
--   * every entry balances (deferred constraint trigger, checked at commit)
--   * entries and lines are immutable once written (triggers, plus no UPDATE/DELETE/TRUNCATE for app_user)
--   * an entry's date must fall in an OPEN fiscal period (fiscal_period_for, migration 0014)
--   * one entry per (source_type, source_id, purpose): a retried posting cannot duplicate
--   * an entry can be reversed at most once

CREATE TABLE journal_entries (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  entry_no        text NOT NULL,
  entry_date      date NOT NULL,
  period_id       uuid NOT NULL,
  currency        char(3) NOT NULL REFERENCES currencies(code),
  description     text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 500),
  source_type     text NOT NULL CHECK (source_type ~ '^[a-z][a-z0-9_.]{1,59}$'),
  source_id       uuid NOT NULL,
  purpose         text NOT NULL CHECK (purpose ~ '^[a-z][a-z0-9_.]{1,59}$'),
  reversal_of     uuid,
  reversal_reason text CHECK (char_length(reversal_reason) BETWEEN 1 AND 500),
  origin          text NOT NULL CHECK (origin IN ('user', 'automation', 'import', 'ai_approved')),
  created_by      uuid REFERENCES users(id),
  request_id      text,
  posted_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, period_id) REFERENCES fiscal_periods (organization_id, id),
  CHECK ((reversal_of IS NULL) = (reversal_reason IS NULL))
);
CREATE UNIQUE INDEX journal_entries_no_key ON journal_entries (organization_id, entry_no);
-- Idempotency: the same business action can post the same purpose only once (reversals excepted).
CREATE UNIQUE INDEX journal_entries_source_key
  ON journal_entries (organization_id, source_type, source_id, purpose) WHERE reversal_of IS NULL;
CREATE UNIQUE INDEX journal_entries_reversal_key
  ON journal_entries (organization_id, reversal_of) WHERE reversal_of IS NOT NULL;
CREATE INDEX journal_entries_date_idx ON journal_entries (organization_id, entry_date, id);
CREATE INDEX journal_entries_source_idx ON journal_entries (organization_id, source_type, source_id);
SELECT enable_tenant_rls('journal_entries');
ALTER TABLE journal_entries ADD FOREIGN KEY (organization_id, reversal_of)
  REFERENCES journal_entries (organization_id, id);

CREATE TABLE journal_lines (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  entry_id        uuid NOT NULL,
  line_no         integer NOT NULL CHECK (line_no >= 1),
  account_id      uuid NOT NULL,
  debit           bigint NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit          bigint NOT NULL DEFAULT 0 CHECK (credit >= 0),
  branch_id       uuid,
  party_id        uuid,
  memo            text CHECK (char_length(memo) <= 200),
  FOREIGN KEY (organization_id, entry_id)   REFERENCES journal_entries (organization_id, id),
  FOREIGN KEY (organization_id, account_id) REFERENCES accounts (organization_id, id),
  FOREIGN KEY (organization_id, branch_id)  REFERENCES branches (organization_id, id),
  FOREIGN KEY (organization_id, party_id)   REFERENCES parties (organization_id, id),
  UNIQUE (organization_id, entry_id, line_no),
  CHECK (debit = 0 OR credit = 0),
  CHECK (debit > 0 OR credit > 0)
);
CREATE INDEX journal_lines_account_idx ON journal_lines (organization_id, account_id, entry_id);
CREATE INDEX journal_lines_party_idx ON journal_lines (organization_id, party_id) WHERE party_id IS NOT NULL;
SELECT enable_tenant_rls('journal_lines');
REVOKE UPDATE, DELETE, TRUNCATE ON journal_entries, journal_lines FROM app_user;

-- The period is derived from the date and must be open; the caller cannot choose another one.
CREATE FUNCTION journal_entry_before_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.period_id := fiscal_period_for(NEW.organization_id, NEW.entry_date);
  RETURN NEW;
END $$;
CREATE TRIGGER journal_entries_period BEFORE INSERT ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION journal_entry_before_insert();

-- Lines may only post to accounts that accept postings (headers never do).
CREATE FUNCTION journal_line_before_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE postable boolean;
BEGIN
  SELECT is_postable INTO postable FROM accounts
   WHERE organization_id = NEW.organization_id AND id = NEW.account_id;
  IF postable IS NOT TRUE THEN
    RAISE EXCEPTION 'account_not_postable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_lines_account BEFORE INSERT ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION journal_line_before_insert();

CREATE FUNCTION journal_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'journal_immutable: % on % is not allowed; post a reversal instead', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER journal_entries_immutable BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION journal_immutable();
CREATE TRIGGER journal_lines_immutable BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION journal_immutable();
-- TRUNCATE is withheld from app_user above; like audit_events it is not trigger-blocked, so a
-- superuser can still reset a database in operations and tests.

-- Balanced and non-trivial, checked once per entry at commit (after all lines are inserted).
CREATE FUNCTION journal_check_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d numeric; c numeric; n integer; eid uuid;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN eid := NEW.id; ELSE eid := NEW.entry_id; END IF;
  SELECT COALESCE(sum(debit), 0), COALESCE(sum(credit), 0), count(*) INTO d, c, n
    FROM journal_lines WHERE organization_id = NEW.organization_id AND entry_id = eid;
  IF n < 2 THEN
    RAISE EXCEPTION 'journal_needs_two_lines' USING ERRCODE = 'P0001';
  END IF;
  IF d <> c THEN
    RAISE EXCEPTION 'journal_unbalanced: debits % credits %', d, c USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_entries_balanced AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_check_balanced();
CREATE CONSTRAINT TRIGGER journal_lines_balanced AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_check_balanced();
