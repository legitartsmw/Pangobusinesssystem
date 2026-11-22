-- 0008_audit
-- Append-only audit trail (P1-LN10). Forward-only.

INSERT INTO permissions (code, module, description) VALUES
  ('audit.read', 'foundation', 'Read the audit trail');
INSERT INTO role_permissions (organization_id, role_id, permission_code)
  SELECT organization_id, id, 'audit.read' FROM roles WHERE is_system AND name IN ('Owner', 'Admin')
  ON CONFLICT DO NOTHING;

CREATE TABLE audit_events (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  actor_type      text NOT NULL CHECK (actor_type IN ('user', 'system', 'automation', 'ai_approved')),
  actor_id        uuid,
  entity_type     text NOT NULL CHECK (length(entity_type) BETWEEN 1 AND 40),
  entity_id       uuid,
  action          text NOT NULL CHECK (length(action) BETWEEN 1 AND 40),
  before          jsonb,
  after           jsonb,
  request_id      text,
  ip              text,
  user_agent      text
);
CREATE INDEX audit_events_entity_idx ON audit_events (organization_id, entity_type, entity_id, occurred_at DESC);
CREATE INDEX audit_events_actor_idx  ON audit_events (organization_id, actor_id, occurred_at DESC);
CREATE INDEX audit_events_time_idx   ON audit_events (organization_id, occurred_at DESC, id DESC);
SELECT enable_tenant_rls('audit_events');

-- Append-only, twice over: the application role has no UPDATE/DELETE/TRUNCATE privilege, and a
-- trigger rejects them for every other role too (superusers included).
REVOKE UPDATE, DELETE, TRUNCATE ON audit_events FROM app_user;

CREATE FUNCTION audit_events_reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only (% rejected)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$;
CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_reject_change();
