CREATE TABLE chaves.bloqueios_cancelamento (
    reserva_id UUID PRIMARY KEY,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON chaves.bloqueios_cancelamento TO chaves_app;
ALTER TABLE chaves.bloqueios_cancelamento ENABLE ROW LEVEL SECURITY;
CREATE POLICY bloqueios_backend ON chaves.bloqueios_cancelamento
    TO chaves_app USING (true) WITH CHECK (true);
REVOKE ALL ON chaves.bloqueios_cancelamento FROM anon, authenticated;
