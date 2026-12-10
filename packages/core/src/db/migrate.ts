import type { Pool } from 'pg';

// Idempotent Postgres schema bootstrap.
// Safe to call on every startup; uses CREATE TABLE / INDEX IF NOT EXISTS.
const DDL = `
  CREATE TABLE IF NOT EXISTS companies (
    id SERIAL PRIMARY KEY,
    nombre TEXT,
    ruc TEXT NOT NULL,
    razon_social TEXT NOT NULL,
    nombre_comercial TEXT,
    direccion TEXT,
    ubigeo TEXT,
    distrito TEXT,
    provincia TEXT,
    departamento TEXT,
    telefono TEXT,
    email TEXT,
    usuario_sol TEXT,
    clave_sol TEXT,
    certificado TEXT,
    certificado_password TEXT,
    seller_username TEXT,
    seller_password TEXT,
    falabella_api_user_id TEXT,
    falabella_api_key TEXT,
    ripley_api_key TEXT,
    ripley_shop_id TEXT,
    ripley_svc_username TEXT,
    ripley_svc_password TEXT,
    ripley_svc_base_url TEXT,
    logo_path TEXT,
    activo BOOLEAN DEFAULT TRUE,
    created_at BIGINT,
    updated_at BIGINT
  );
  ALTER TABLE companies ADD COLUMN IF NOT EXISTS ripley_api_key TEXT;
  ALTER TABLE companies ADD COLUMN IF NOT EXISTS ripley_shop_id TEXT;
  ALTER TABLE companies ADD COLUMN IF NOT EXISTS ripley_svc_username TEXT;
  ALTER TABLE companies ADD COLUMN IF NOT EXISTS ripley_svc_password TEXT;
  ALTER TABLE companies ADD COLUMN IF NOT EXISTS ripley_svc_base_url TEXT;
  ALTER TABLE companies ADD COLUMN IF NOT EXISTS mercado_libre_user_id TEXT;
  ALTER TABLE companies ADD COLUMN IF NOT EXISTS mercado_libre_site_id TEXT;
  ALTER TABLE companies ADD COLUMN IF NOT EXISTS mercado_libre_access_token TEXT;
  ALTER TABLE companies ADD COLUMN IF NOT EXISTS mercado_libre_refresh_token TEXT;
  ALTER TABLE companies ADD COLUMN IF NOT EXISTS mercado_libre_token_expires_at BIGINT;
  ALTER TABLE companies ADD COLUMN IF NOT EXISTS mercado_libre_app_id TEXT;
  ALTER TABLE companies ADD COLUMN IF NOT EXISTS mercado_libre_client_secret TEXT;
  ALTER TABLE companies ADD COLUMN IF NOT EXISTS mercado_libre_redirect_uri TEXT;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_companies_mercado_libre_user_id
    ON companies (mercado_libre_user_id)
    WHERE nullif(trim(mercado_libre_user_id), '') IS NOT NULL;

  CREATE TABLE IF NOT EXISTS branches (
    id SERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    codigo TEXT NOT NULL,
    nombre TEXT NOT NULL,
    direccion TEXT,
    ubigeo TEXT,
    distrito TEXT,
    provincia TEXT,
    departamento TEXT,
    telefono TEXT,
    email TEXT,
    series_factura JSONB,
    series_boleta JSONB,
    series_nota_credito JSONB,
    series_nota_debito JSONB,
    series_guia_remision JSONB,
    activo BOOLEAN DEFAULT TRUE,
    created_at BIGINT,
    updated_at BIGINT
  );

  CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password TEXT NOT NULL,
    company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    role TEXT DEFAULT 'company_user',
    activo BOOLEAN DEFAULT TRUE,
    last_login_at BIGINT,
    created_at BIGINT,
    updated_at BIGINT
  );

  CREATE TABLE IF NOT EXISTS clients (
    id SERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    tipo_documento TEXT NOT NULL,
    numero_documento TEXT NOT NULL,
    razon_social TEXT NOT NULL,
    nombre_comercial TEXT,
    direccion TEXT,
    ubigeo TEXT,
    distrito TEXT,
    provincia TEXT,
    departamento TEXT,
    telefono TEXT,
    email TEXT,
    activo BOOLEAN DEFAULT TRUE,
    created_at BIGINT,
    updated_at BIGINT
  );

  CREATE TABLE IF NOT EXISTS correlatives (
    id SERIAL PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    tipo_documento TEXT NOT NULL,
    serie TEXT NOT NULL,
    correlativo_actual INTEGER DEFAULT 0,
    activo BOOLEAN DEFAULT TRUE,
    created_at BIGINT,
    updated_at BIGINT
  );

  CREATE TABLE IF NOT EXISTS daily_summaries (
    id SERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    fecha_resumen TEXT NOT NULL,
    correlativo TEXT NOT NULL,
    numero_completo TEXT,
    ticket TEXT,
    estado TEXT DEFAULT 'PENDIENTE',
    response_code TEXT,
    response_description TEXT,
    boleta_count INTEGER DEFAULT 0,
    order_numbers JSONB,
    pdf_folder TEXT,
    xml_path TEXT,
    cdr_path TEXT,
    respuesta_sunat TEXT,
    usuario_creacion TEXT,
    created_at BIGINT,
    updated_at BIGINT
  );

  CREATE TABLE IF NOT EXISTS boletas (
    id SERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    daily_summary_id INTEGER REFERENCES daily_summaries(id) ON DELETE SET NULL,
    tipo_documento TEXT DEFAULT '03',
    serie TEXT NOT NULL,
    correlativo TEXT NOT NULL,
    numero_completo TEXT NOT NULL,
    order_number TEXT,
    fecha_emision TEXT NOT NULL,
    ubl_version TEXT DEFAULT '2.1',
    tipo_operacion TEXT DEFAULT '0101',
    moneda TEXT DEFAULT 'PEN',
    metodo_envio TEXT DEFAULT 'individual',
    valor_venta TEXT DEFAULT '0',
    mto_oper_gravadas TEXT DEFAULT '0',
    mto_oper_exoneradas TEXT DEFAULT '0',
    mto_oper_inafectas TEXT DEFAULT '0',
    mto_oper_gratuitas TEXT DEFAULT '0',
    mto_igv_gratuitas TEXT DEFAULT '0',
    mto_igv TEXT DEFAULT '0',
    mto_base_ivap TEXT DEFAULT '0',
    mto_ivap TEXT DEFAULT '0',
    mto_isc TEXT DEFAULT '0',
    mto_icbper TEXT DEFAULT '0',
    total_impuestos TEXT DEFAULT '0',
    sub_total TEXT DEFAULT '0',
    mto_imp_venta TEXT DEFAULT '0',
    detalles JSONB NOT NULL,
    leyendas JSONB,
    datos_adicionales JSONB,
    xml_path TEXT,
    cdr_path TEXT,
    pdf_path TEXT,
    estado_sunat TEXT DEFAULT 'PENDIENTE',
    respuesta_sunat TEXT,
    codigo_hash TEXT,
    usuario_creacion TEXT,
    created_at BIGINT,
    updated_at BIGINT
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_company_serie_corr ON boletas(company_id, serie, correlativo);
  CREATE INDEX IF NOT EXISTS idx_company_branch ON boletas(company_id, branch_id);
  CREATE INDEX IF NOT EXISTS idx_fecha_emision ON boletas(fecha_emision);
  CREATE INDEX IF NOT EXISTS idx_estado_sunat ON boletas(estado_sunat);
  CREATE INDEX IF NOT EXISTS idx_daily_summary ON boletas(daily_summary_id);

  CREATE TABLE IF NOT EXISTS facturas (
    id SERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
    client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
    daily_summary_id INTEGER REFERENCES daily_summaries(id) ON DELETE SET NULL,
    tipo_documento TEXT DEFAULT '01',
    serie TEXT DEFAULT '',
    correlativo TEXT DEFAULT '',
    numero_completo TEXT NOT NULL,
    order_number TEXT,
    fecha_emision TEXT NOT NULL,
    ubl_version TEXT DEFAULT '2.1',
    tipo_operacion TEXT DEFAULT '0101',
    moneda TEXT DEFAULT 'PEN',
    metodo_envio TEXT DEFAULT 'individual',
    valor_venta TEXT DEFAULT '0',
    mto_oper_gravadas TEXT DEFAULT '0',
    mto_oper_exoneradas TEXT DEFAULT '0',
    mto_oper_inafectas TEXT DEFAULT '0',
    mto_oper_gratuitas TEXT DEFAULT '0',
    mto_igv_gratuitas TEXT DEFAULT '0',
    mto_igv TEXT DEFAULT '0',
    mto_base_ivap TEXT DEFAULT '0',
    mto_ivap TEXT DEFAULT '0',
    mto_isc TEXT DEFAULT '0',
    mto_icbper TEXT DEFAULT '0',
    total_impuestos TEXT DEFAULT '0',
    sub_total TEXT DEFAULT '0',
    mto_imp_venta TEXT DEFAULT '0',
    detalles JSONB NOT NULL DEFAULT '[]',
    leyendas JSONB,
    datos_adicionales JSONB,
    xml_path TEXT,
    cdr_path TEXT,
    pdf_path TEXT,
    estado_sunat TEXT DEFAULT 'PENDIENTE',
    respuesta_sunat TEXT,
    codigo_hash TEXT,
    fuente TEXT DEFAULT 'manual',
    order_item_ids JSONB,
    respuesta_falabella TEXT,
    usuario_creacion TEXT,
    created_at BIGINT,
    updated_at BIGINT
  );

  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL;
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS daily_summary_id INTEGER REFERENCES daily_summaries(id) ON DELETE SET NULL;
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS serie TEXT DEFAULT '';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS correlativo TEXT DEFAULT '';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS ubl_version TEXT DEFAULT '2.1';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS tipo_operacion TEXT DEFAULT '0101';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS moneda TEXT DEFAULT 'PEN';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS metodo_envio TEXT DEFAULT 'individual';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS valor_venta TEXT DEFAULT '0';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS mto_oper_gravadas TEXT DEFAULT '0';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS mto_oper_exoneradas TEXT DEFAULT '0';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS mto_oper_inafectas TEXT DEFAULT '0';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS mto_oper_gratuitas TEXT DEFAULT '0';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS mto_igv_gratuitas TEXT DEFAULT '0';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS mto_igv TEXT DEFAULT '0';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS mto_base_ivap TEXT DEFAULT '0';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS mto_ivap TEXT DEFAULT '0';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS mto_isc TEXT DEFAULT '0';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS mto_icbper TEXT DEFAULT '0';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS total_impuestos TEXT DEFAULT '0';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS sub_total TEXT DEFAULT '0';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS mto_imp_venta TEXT DEFAULT '0';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS detalles JSONB NOT NULL DEFAULT '[]';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS leyendas JSONB;
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS datos_adicionales JSONB;
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS xml_path TEXT;
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS cdr_path TEXT;
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS estado_sunat TEXT DEFAULT 'PENDIENTE';
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS respuesta_sunat TEXT;
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS codigo_hash TEXT;
  ALTER TABLE facturas ADD COLUMN IF NOT EXISTS usuario_creacion TEXT;
  ALTER TABLE facturas ALTER COLUMN order_number DROP NOT NULL;
  DO $$
  BEGIN
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'facturas' AND column_name = 'estado'
    ) THEN
      UPDATE facturas
      SET estado_sunat = estado
      WHERE (estado_sunat IS NULL OR estado_sunat = 'PENDIENTE') AND estado IS NOT NULL;
    END IF;
  END $$;

  CREATE INDEX IF NOT EXISTS idx_facturas_company_serie_corr ON facturas(company_id, serie, correlativo);
  CREATE INDEX IF NOT EXISTS idx_facturas_company_branch ON facturas(company_id, branch_id);
  CREATE INDEX IF NOT EXISTS idx_facturas_fecha_emision ON facturas(fecha_emision);
  CREATE INDEX IF NOT EXISTS idx_facturas_estado_sunat ON facturas(estado_sunat);
  CREATE INDEX IF NOT EXISTS idx_facturas_order_number ON facturas(order_number);
  CREATE INDEX IF NOT EXISTS idx_facturas_daily_summary ON facturas(daily_summary_id);

  CREATE TABLE IF NOT EXISTS credit_notes (
    id SERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    affected_boleta_id INTEGER REFERENCES boletas(id) ON DELETE CASCADE,
    affected_factura_id INTEGER REFERENCES facturas(id) ON DELETE CASCADE,
    tipo_documento TEXT DEFAULT '07',
    serie TEXT NOT NULL,
    correlativo TEXT NOT NULL,
    numero_completo TEXT NOT NULL,
    tipo_doc_afectado TEXT NOT NULL,
    num_doc_afectado TEXT NOT NULL,
    cod_motivo TEXT NOT NULL,
    des_motivo TEXT NOT NULL,
    fecha_emision TEXT NOT NULL,
    ubl_version TEXT DEFAULT '2.1',
    moneda TEXT DEFAULT 'PEN',
    forma_pago_tipo TEXT DEFAULT 'Contado',
    forma_pago_cuotas JSONB,
    valor_venta TEXT DEFAULT '0',
    mto_oper_gravadas TEXT DEFAULT '0',
    mto_oper_exoneradas TEXT DEFAULT '0',
    mto_oper_inafectas TEXT DEFAULT '0',
    mto_oper_gratuitas TEXT DEFAULT '0',
    mto_igv_gratuitas TEXT DEFAULT '0',
    mto_igv TEXT DEFAULT '0',
    mto_base_ivap TEXT DEFAULT '0',
    mto_ivap TEXT DEFAULT '0',
    mto_isc TEXT DEFAULT '0',
    mto_icbper TEXT DEFAULT '0',
    total_impuestos TEXT DEFAULT '0',
    sub_total TEXT DEFAULT '0',
    mto_imp_venta TEXT DEFAULT '0',
    detalles JSONB NOT NULL,
    leyendas JSONB,
    datos_adicionales JSONB,
    xml_path TEXT,
    cdr_path TEXT,
    pdf_path TEXT,
    estado_sunat TEXT DEFAULT 'PENDIENTE',
    respuesta_sunat TEXT,
    codigo_hash TEXT,
    usuario_creacion TEXT,
    created_at BIGINT,
    updated_at BIGINT
  );

  ALTER TABLE credit_notes ADD COLUMN IF NOT EXISTS affected_factura_id INTEGER REFERENCES facturas(id) ON DELETE CASCADE;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_notes_company_serie_corr ON credit_notes(company_id, serie, correlativo);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_notes_affected_boleta ON credit_notes(affected_boleta_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_notes_affected_factura ON credit_notes(affected_factura_id);
  CREATE INDEX IF NOT EXISTS idx_credit_notes_company_branch ON credit_notes(company_id, branch_id);
  CREATE INDEX IF NOT EXISTS idx_credit_notes_fecha_emision ON credit_notes(fecha_emision);
  CREATE INDEX IF NOT EXISTS idx_credit_notes_estado_sunat ON credit_notes(estado_sunat);

  ALTER TABLE credit_notes ALTER COLUMN affected_boleta_id DROP NOT NULL;
  ALTER TABLE credit_notes ALTER COLUMN affected_factura_id DROP NOT NULL;

  -- Repara documentos históricos que quedaron enlazados a una sucursal de otra
  -- empresa. Se conserva el código de local cuando existe en la empresa correcta;
  -- de lo contrario se usa primero la sede 0000 y luego cualquier sede activa.
  WITH branch_repairs AS (
    SELECT
      document.id,
      (
        SELECT replacement.id
        FROM branches replacement
        WHERE replacement.company_id = document.company_id
        ORDER BY
          CASE
            WHEN replacement.activo AND replacement.codigo = current_branch.codigo THEN 0
            WHEN replacement.activo AND replacement.codigo = '0000' THEN 1
            WHEN replacement.activo THEN 2
            WHEN replacement.codigo = current_branch.codigo THEN 3
            WHEN replacement.codigo = '0000' THEN 4
            ELSE 5
          END,
          replacement.id
        LIMIT 1
      ) AS replacement_branch_id
    FROM boletas document
    JOIN branches current_branch ON current_branch.id = document.branch_id
    WHERE current_branch.company_id <> document.company_id
  )
  UPDATE boletas document
  SET
    branch_id = repair.replacement_branch_id,
    updated_at = FLOOR(EXTRACT(EPOCH FROM NOW()))::bigint
  FROM branch_repairs repair
  WHERE document.id = repair.id
    AND repair.replacement_branch_id IS NOT NULL;

  WITH branch_repairs AS (
    SELECT
      document.id,
      (
        SELECT replacement.id
        FROM branches replacement
        WHERE replacement.company_id = document.company_id
        ORDER BY
          CASE
            WHEN replacement.activo AND replacement.codigo = current_branch.codigo THEN 0
            WHEN replacement.activo AND replacement.codigo = '0000' THEN 1
            WHEN replacement.activo THEN 2
            WHEN replacement.codigo = current_branch.codigo THEN 3
            WHEN replacement.codigo = '0000' THEN 4
            ELSE 5
          END,
          replacement.id
        LIMIT 1
      ) AS replacement_branch_id
    FROM facturas document
    JOIN branches current_branch ON current_branch.id = document.branch_id
    WHERE current_branch.company_id <> document.company_id
  )
  UPDATE facturas document
  SET
    branch_id = repair.replacement_branch_id,
    updated_at = FLOOR(EXTRACT(EPOCH FROM NOW()))::bigint
  FROM branch_repairs repair
  WHERE document.id = repair.id
    AND repair.replacement_branch_id IS NOT NULL;

  WITH branch_repairs AS (
    SELECT
      document.id,
      (
        SELECT replacement.id
        FROM branches replacement
        WHERE replacement.company_id = document.company_id
        ORDER BY
          CASE
            WHEN replacement.activo AND replacement.codigo = current_branch.codigo THEN 0
            WHEN replacement.activo AND replacement.codigo = '0000' THEN 1
            WHEN replacement.activo THEN 2
            WHEN replacement.codigo = current_branch.codigo THEN 3
            WHEN replacement.codigo = '0000' THEN 4
            ELSE 5
          END,
          replacement.id
        LIMIT 1
      ) AS replacement_branch_id
    FROM credit_notes document
    JOIN branches current_branch ON current_branch.id = document.branch_id
    WHERE current_branch.company_id <> document.company_id
  )
  UPDATE credit_notes document
  SET
    branch_id = repair.replacement_branch_id,
    updated_at = FLOOR(EXTRACT(EPOCH FROM NOW()))::bigint
  FROM branch_repairs repair
  WHERE document.id = repair.id
    AND repair.replacement_branch_id IS NOT NULL;

  WITH branch_repairs AS (
    SELECT
      document.id,
      (
        SELECT replacement.id
        FROM branches replacement
        WHERE replacement.company_id = document.company_id
        ORDER BY
          CASE
            WHEN replacement.activo AND replacement.codigo = current_branch.codigo THEN 0
            WHEN replacement.activo AND replacement.codigo = '0000' THEN 1
            WHEN replacement.activo THEN 2
            WHEN replacement.codigo = current_branch.codigo THEN 3
            WHEN replacement.codigo = '0000' THEN 4
            ELSE 5
          END,
          replacement.id
        LIMIT 1
      ) AS replacement_branch_id
    FROM daily_summaries document
    JOIN branches current_branch ON current_branch.id = document.branch_id
    WHERE current_branch.company_id <> document.company_id
  )
  UPDATE daily_summaries document
  SET
    branch_id = repair.replacement_branch_id,
    updated_at = FLOOR(EXTRACT(EPOCH FROM NOW()))::bigint
  FROM branch_repairs repair
  WHERE document.id = repair.id
    AND repair.replacement_branch_id IS NOT NULL;

  -- Defensa en la base de datos: ninguna ruta de escritura puede volver a
  -- guardar un documento con una sucursal que pertenezca a otra empresa.
  CREATE OR REPLACE FUNCTION enforce_company_branch_ownership()
  RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF NEW.branch_id IS NOT NULL AND NOT EXISTS (
      SELECT 1
      FROM branches branch
      WHERE branch.id = NEW.branch_id
        AND branch.company_id = NEW.company_id
    ) THEN
      RAISE EXCEPTION 'La sucursal seleccionada no pertenece a la empresa';
    END IF;
    RETURN NEW;
  END;
  $$;

  DROP TRIGGER IF EXISTS trg_boletas_company_branch ON boletas;
  CREATE TRIGGER trg_boletas_company_branch
    BEFORE INSERT OR UPDATE OF company_id, branch_id ON boletas
    FOR EACH ROW EXECUTE FUNCTION enforce_company_branch_ownership();

  DROP TRIGGER IF EXISTS trg_facturas_company_branch ON facturas;
  CREATE TRIGGER trg_facturas_company_branch
    BEFORE INSERT OR UPDATE OF company_id, branch_id ON facturas
    FOR EACH ROW EXECUTE FUNCTION enforce_company_branch_ownership();

  DROP TRIGGER IF EXISTS trg_credit_notes_company_branch ON credit_notes;
  CREATE TRIGGER trg_credit_notes_company_branch
    BEFORE INSERT OR UPDATE OF company_id, branch_id ON credit_notes
    FOR EACH ROW EXECUTE FUNCTION enforce_company_branch_ownership();

  DROP TRIGGER IF EXISTS trg_daily_summaries_company_branch ON daily_summaries;
  CREATE TRIGGER trg_daily_summaries_company_branch
    BEFORE INSERT OR UPDATE OF company_id, branch_id ON daily_summaries
    FOR EACH ROW EXECUTE FUNCTION enforce_company_branch_ownership();

  -- Índices de lectura para analítica por empresa/sucursal y periodo.
  CREATE INDEX IF NOT EXISTS idx_boletas_company_fecha
    ON boletas(company_id, fecha_emision);
  CREATE INDEX IF NOT EXISTS idx_boletas_company_branch_fecha
    ON boletas(company_id, branch_id, fecha_emision);
  CREATE INDEX IF NOT EXISTS idx_facturas_company_fecha
    ON facturas(company_id, fecha_emision);
  CREATE INDEX IF NOT EXISTS idx_facturas_company_branch_fecha
    ON facturas(company_id, branch_id, fecha_emision);
  CREATE INDEX IF NOT EXISTS idx_credit_notes_company_fecha
    ON credit_notes(company_id, fecha_emision);
  CREATE INDEX IF NOT EXISTS idx_credit_notes_company_branch_fecha
    ON credit_notes(company_id, branch_id, fecha_emision);

  -- Caché analítica compartida por todas las instancias del API. La vista conserva
  -- solo agregados diarios; el dashboard nunca necesita leer miles de documentos.
  CREATE MATERIALIZED VIEW IF NOT EXISTS dashboard_daily_metrics AS
  SELECT
    source.fecha_emision::date AS day,
    source.company_id,
    COALESCE(source.branch_id, 0) AS branch_id,
    source.document_type,
    UPPER(COALESCE(source.estado_sunat, 'PENDIENTE')) AS status,
    COALESCE(source.moneda, 'PEN') AS currency,
    COUNT(*)::bigint AS document_count,
    SUM(
      CASE
        WHEN COALESCE(source.mto_imp_venta, '') ~ '^-?[0-9]+([.][0-9]+)?$'
          THEN source.mto_imp_venta::numeric
        ELSE 0
      END
    )::numeric(18, 2) AS total_amount
  FROM (
    SELECT fecha_emision, company_id, branch_id, 'BOLETA'::text AS document_type,
      estado_sunat, moneda, mto_imp_venta
    FROM boletas
    WHERE fecha_emision ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    UNION ALL
    SELECT fecha_emision, company_id, branch_id, 'FACTURA'::text AS document_type,
      estado_sunat, moneda, mto_imp_venta
    FROM facturas
    WHERE fecha_emision ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    UNION ALL
    SELECT fecha_emision, company_id, branch_id, 'NOTA_CREDITO'::text AS document_type,
      estado_sunat, moneda, mto_imp_venta
    FROM credit_notes
    WHERE fecha_emision ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  ) source
  GROUP BY 1, 2, 3, 4, 5, 6
  WITH DATA;

  CREATE UNIQUE INDEX IF NOT EXISTS idx_dashboard_daily_metrics_unique
    ON dashboard_daily_metrics(day, company_id, branch_id, document_type, status, currency);
  CREATE INDEX IF NOT EXISTS idx_dashboard_daily_metrics_filters
    ON dashboard_daily_metrics(company_id, branch_id, day);

  CREATE TABLE IF NOT EXISTS dashboard_refresh_state (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    refreshed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  INSERT INTO dashboard_refresh_state(id) VALUES (1) ON CONFLICT (id) DO NOTHING;

  CREATE TABLE IF NOT EXISTS falabella_orders (
    id BIGSERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    order_id TEXT NOT NULL,
    order_number TEXT NOT NULL,
    falabella_created_at TIMESTAMPTZ,
    falabella_updated_at TIMESTAMPTZ,
    status TEXT,
    invoice_required BOOLEAN NOT NULL DEFAULT FALSE,
    grand_total NUMERIC(14, 2),
    currency TEXT,
    raw_data JSONB NOT NULL,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    synchronized_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (company_id, order_id)
  );
  CREATE INDEX IF NOT EXISTS idx_falabella_orders_company_created
    ON falabella_orders(company_id, falabella_created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_falabella_orders_company_updated
    ON falabella_orders(company_id, falabella_updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_falabella_orders_company_status
    ON falabella_orders(company_id, status);
  CREATE INDEX IF NOT EXISTS idx_falabella_orders_company_number
    ON falabella_orders(company_id, order_number);

  CREATE TABLE IF NOT EXISTS falabella_order_lifecycle (
    id BIGSERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    order_id TEXT NOT NULL,
    order_number TEXT NOT NULL,
    current_status TEXT NOT NULL DEFAULT '',
    pending_at TIMESTAMPTZ,
    ready_to_ship_at TIMESTAMPTZ,
    shipped_at TIMESTAMPTZ,
    last_provider_update_at TIMESTAMPTZ,
    first_observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (company_id, order_id)
  );
  CREATE INDEX IF NOT EXISTS idx_falabella_lifecycle_company_shipped
    ON falabella_order_lifecycle(company_id, shipped_at DESC);
  CREATE INDEX IF NOT EXISTS idx_falabella_lifecycle_shipped
    ON falabella_order_lifecycle(shipped_at DESC);
  ALTER TABLE falabella_order_lifecycle ADD COLUMN IF NOT EXISTS canceled_at TIMESTAMPTZ;
  ALTER TABLE falabella_order_lifecycle ADD COLUMN IF NOT EXISTS returned_at TIMESTAMPTZ;
  CREATE INDEX IF NOT EXISTS idx_falabella_lifecycle_canceled
    ON falabella_order_lifecycle(canceled_at DESC)
    WHERE canceled_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_falabella_lifecycle_returned
    ON falabella_order_lifecycle(returned_at DESC)
    WHERE returned_at IS NOT NULL;
  UPDATE falabella_order_lifecycle
     SET canceled_at = coalesce(last_provider_update_at, last_observed_at)
   WHERE current_status = 'canceled'
     AND canceled_at IS NULL;
  UPDATE falabella_order_lifecycle
     SET returned_at = coalesce(last_provider_update_at, last_observed_at)
   WHERE current_status = 'returned'
     AND returned_at IS NULL;
  INSERT INTO falabella_order_lifecycle (
    company_id, order_id, order_number, current_status, pending_at,
    ready_to_ship_at, shipped_at, last_provider_update_at,
    first_observed_at, last_observed_at
  )
  SELECT company_id, order_id, order_number, coalesce(status, ''),
    coalesce(falabella_created_at, first_seen_at),
    NULL,
    NULL,
    falabella_updated_at, first_seen_at, synchronized_at
  FROM falabella_orders
  ON CONFLICT (company_id, order_id) DO NOTHING;

  CREATE TABLE IF NOT EXISTS falabella_ready_to_ship_operations (
    company_id INTEGER NOT NULL,
    order_id TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'processing',
    attempts INTEGER NOT NULL DEFAULT 1,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    last_error TEXT,
    result JSONB NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (company_id, order_id),
    FOREIGN KEY (company_id, order_id)
      REFERENCES falabella_orders(company_id, order_id) ON DELETE CASCADE,
    CHECK (state IN ('processing', 'reconciling', 'succeeded', 'failed', 'unknown'))
  );
  CREATE INDEX IF NOT EXISTS idx_falabella_ready_to_ship_operations_state
    ON falabella_ready_to_ship_operations(state, updated_at);

  CREATE TABLE IF NOT EXISTS falabella_label_prints (
    id BIGSERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    order_id TEXT NOT NULL,
    order_number TEXT NOT NULL,
    label_index INTEGER NOT NULL DEFAULT 1 CHECK (label_index > 0),
    print_count INTEGER NOT NULL DEFAULT 1 CHECK (print_count > 0),
    first_printed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_printed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  ALTER TABLE falabella_label_prints
    ADD COLUMN IF NOT EXISTS label_index INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE falabella_label_prints
    DROP CONSTRAINT IF EXISTS falabella_label_prints_company_id_order_id_key;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_falabella_label_prints_order_label
    ON falabella_label_prints(company_id, order_id, label_index);
  CREATE INDEX IF NOT EXISTS idx_falabella_label_prints_company_last
    ON falabella_label_prints(company_id, last_printed_at DESC);

  CREATE TABLE IF NOT EXISTS logistics_label_prints (
    order_id BIGINT PRIMARY KEY,
    print_count INTEGER NOT NULL DEFAULT 1 CHECK (print_count > 0),
    first_printed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_printed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_printed_by TEXT
  );

  CREATE TABLE IF NOT EXISTS falabella_manifests (
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    manifest_id TEXT NOT NULL,
    manifest_code TEXT NOT NULL DEFAULT '',
    shipment_provider TEXT NOT NULL DEFAULT '',
    tracking_code TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    item_count INTEGER NOT NULL DEFAULT 0 CHECK (item_count >= 0),
    provider_created_at TIMESTAMPTZ,
    created_by_app BOOLEAN NOT NULL DEFAULT FALSE,
    source TEXT NOT NULL DEFAULT 'seller_center',
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    download_count INTEGER NOT NULL DEFAULT 0 CHECK (download_count >= 0),
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    first_downloaded_at TIMESTAMPTZ,
    last_downloaded_at TIMESTAMPTZ,
    PRIMARY KEY (company_id, manifest_id)
  );
  CREATE INDEX IF NOT EXISTS idx_falabella_manifests_company_created
    ON falabella_manifests(company_id, provider_created_at DESC NULLS LAST);
  ALTER TABLE falabella_manifests
    ADD COLUMN IF NOT EXISTS manifest_code TEXT NOT NULL DEFAULT '';
  ALTER TABLE falabella_manifests
    ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'seller_center';
  ALTER TABLE falabella_manifests
    ADD COLUMN IF NOT EXISTS synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  ALTER TABLE falabella_manifests
    ADD COLUMN IF NOT EXISTS created_by_app BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE falabella_manifests
    ADD COLUMN IF NOT EXISTS pdf_data BYTEA;
  ALTER TABLE falabella_manifests
    ADD COLUMN IF NOT EXISTS pdf_filename TEXT;
  ALTER TABLE falabella_manifests
    ADD COLUMN IF NOT EXISTS pdf_cached_at TIMESTAMPTZ;
  ALTER TABLE falabella_manifests
    ADD COLUMN IF NOT EXISTS pdf_byte_size INTEGER;
  UPDATE falabella_manifests
    SET manifest_code=tracking_code
    WHERE manifest_code='' AND tracking_code<>'';
  CREATE UNIQUE INDEX IF NOT EXISTS idx_falabella_manifests_company_code
    ON falabella_manifests(company_id, manifest_code)
    WHERE manifest_code <> '';

  CREATE TABLE IF NOT EXISTS falabella_manifest_items (
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    manifest_id TEXT NOT NULL,
    order_item_id TEXT NOT NULL,
    order_id TEXT,
    order_number TEXT,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (company_id, order_item_id),
    FOREIGN KEY (company_id, manifest_id)
      REFERENCES falabella_manifests(company_id, manifest_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_falabella_manifest_items_manifest
    ON falabella_manifest_items(company_id, manifest_id);

  CREATE TABLE IF NOT EXISTS falabella_manifest_orders (
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    manifest_id TEXT NOT NULL,
    local_order_id TEXT NOT NULL,
    order_number TEXT NOT NULL DEFAULT '',
    delivery_order_number TEXT NOT NULL DEFAULT '',
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (company_id, local_order_id),
    FOREIGN KEY (company_id, manifest_id)
      REFERENCES falabella_manifests(company_id, manifest_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_falabella_manifest_orders_manifest
    ON falabella_manifest_orders(company_id, manifest_id);
  CREATE INDEX IF NOT EXISTS idx_falabella_manifest_orders_number
    ON falabella_manifest_orders(company_id, order_number)
    WHERE order_number <> '';
  CREATE INDEX IF NOT EXISTS idx_falabella_manifest_orders_delivery
    ON falabella_manifest_orders(company_id, delivery_order_number)
    WHERE delivery_order_number <> '';

  CREATE TABLE IF NOT EXISTS falabella_manifest_runs (
    id BIGSERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    company_name TEXT NOT NULL DEFAULT '',
    operation TEXT NOT NULL DEFAULT 'create',
    status TEXT NOT NULL DEFAULT 'success',
    requested_orders INTEGER NOT NULL DEFAULT 0,
    provider_orders INTEGER NOT NULL DEFAULT 0,
    eligible_orders INTEGER NOT NULL DEFAULT 0,
    already_manifested_orders INTEGER NOT NULL DEFAULT 0,
    created_manifests INTEGER NOT NULL DEFAULT 0,
    created_orders INTEGER NOT NULL DEFAULT 0,
    stage TEXT NOT NULL DEFAULT '',
    error TEXT,
    events JSONB NOT NULL DEFAULT '[]'::jsonb,
    page_url TEXT,
    page_title TEXT,
    page_text TEXT,
    screenshot_mime_type TEXT,
    screenshot_base64 TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_falabella_manifest_runs_company_created
    ON falabella_manifest_runs(company_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_falabella_manifest_runs_created
    ON falabella_manifest_runs(created_at DESC);

  CREATE TABLE IF NOT EXISTS falabella_manifest_jobs (
    id BIGSERIAL PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
    orders JSONB NOT NULL DEFAULT '[]'::jsonb,
    stage TEXT NOT NULL DEFAULT 'en cola',
    attempts INTEGER NOT NULL DEFAULT 0,
    result JSONB,
    error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_falabella_manifest_jobs_status_created
    ON falabella_manifest_jobs(status, created_at);
  ALTER TABLE falabella_manifest_jobs
    DROP CONSTRAINT IF EXISTS falabella_manifest_jobs_fingerprint_key;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_falabella_manifest_jobs_active_fingerprint
    ON falabella_manifest_jobs(fingerprint)
    WHERE status IN ('pending', 'processing');

  CREATE TABLE IF NOT EXISTS falabella_ticket_items (
    id BIGSERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    order_id TEXT NOT NULL,
    order_number TEXT NOT NULL,
    order_item_id TEXT NOT NULL,
    tracking_code TEXT NOT NULL DEFAULT '',
    package_id TEXT NOT NULL DEFAULT '',
    item_data JSONB NOT NULL DEFAULT '{}'::jsonb,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (company_id, order_id, order_item_id)
  );
  CREATE INDEX IF NOT EXISTS idx_falabella_ticket_items_tracking
    ON falabella_ticket_items(tracking_code)
    WHERE tracking_code <> '';
  CREATE INDEX IF NOT EXISTS idx_falabella_ticket_items_order_number
    ON falabella_ticket_items(order_number);
  CREATE INDEX IF NOT EXISTS idx_falabella_ticket_items_package
    ON falabella_ticket_items(package_id)
    WHERE package_id <> '';

  CREATE TABLE IF NOT EXISTS falabella_product_variants (
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    seller_sku TEXT NOT NULL DEFAULT '',
    shop_sku TEXT NOT NULL DEFAULT '',
    product_name TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '',
    size TEXT NOT NULL DEFAULT '',
    variant_label TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (company_id, seller_sku, shop_sku),
    CHECK (seller_sku <> '' OR shop_sku <> '')
  );
  CREATE INDEX IF NOT EXISTS idx_falabella_product_variants_seller_sku
    ON falabella_product_variants(company_id, seller_sku)
    WHERE seller_sku <> '';
  CREATE INDEX IF NOT EXISTS idx_falabella_product_variants_shop_sku
    ON falabella_product_variants(company_id, shop_sku)
    WHERE shop_sku <> '';

  CREATE TABLE IF NOT EXISTS falabella_sync_state (
    company_id INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    status TEXT NOT NULL DEFAULT 'pending',
    full_sync_completed BOOLEAN NOT NULL DEFAULT FALSE,
    initial_sync_from DATE,
    backfill_cursor_date DATE,
    cursor_updated_at TIMESTAMPTZ,
    last_attempt_at TIMESTAMPTZ,
    last_started_at TIMESTAMPTZ,
    last_finished_at TIMESTAMPTZ,
    last_successful_sync_at TIMESTAMPTZ,
    last_error TEXT,
    last_pages_processed INTEGER NOT NULL DEFAULT 0,
    last_orders_received INTEGER NOT NULL DEFAULT 0,
    last_orders_upserted INTEGER NOT NULL DEFAULT 0,
    sync_interval_minutes INTEGER NOT NULL DEFAULT 15,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  DROP TABLE IF EXISTS ripley_sync_state;
  DO $$
  BEGIN
    IF EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conrelid = 'falabella_orders'::regclass
        AND conname = 'falabella_orders_company_id_order_number_key'
    ) THEN
      ALTER TABLE falabella_orders
        DROP CONSTRAINT falabella_orders_company_id_order_number_key;
      UPDATE falabella_sync_state
      SET cursor_updated_at = LEAST(
        COALESCE(cursor_updated_at, NOW()),
        NOW() - INTERVAL '31 days'
      );
    END IF;
  END $$;
  DO $$
  DECLARE sync_interval_default TEXT;
  BEGIN
    SELECT column_default INTO sync_interval_default
    FROM information_schema.columns
    WHERE table_schema='public' AND table_name='falabella_sync_state'
      AND column_name='sync_interval_minutes';
    UPDATE falabella_sync_state SET sync_interval_minutes=15 WHERE sync_interval_minutes <> 15;
    ALTER TABLE falabella_sync_state ALTER COLUMN sync_interval_minutes SET DEFAULT 15;
  END $$;

  CREATE TABLE IF NOT EXISTS falabella_sync_runs (
    id BIGSERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    mode TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    window_from TIMESTAMPTZ,
    window_to TIMESTAMPTZ,
    pages_processed INTEGER NOT NULL DEFAULT 0,
    orders_received INTEGER NOT NULL DEFAULT 0,
    orders_upserted INTEGER NOT NULL DEFAULT 0,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    error TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_falabella_sync_runs_company_started
    ON falabella_sync_runs(company_id, started_at DESC);

  CREATE TABLE IF NOT EXISTS falabella_sync_windows (
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    month TEXT NOT NULL,
    last_successful_sync_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    orders_received INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (company_id, month)
  );

  -- Módulo de pedidos multicanal. Estas tablas son independientes de las
  -- integraciones legacy para permitir una migración gradual por dual-write.
  CREATE TABLE IF NOT EXISTS order_channels (
    id SMALLSERIAL PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    default_auto_create_orders BOOLEAN NOT NULL DEFAULT FALSE,
    capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (code ~ '^[a-z][a-z0-9_-]{1,49}$')
  );

  INSERT INTO order_channels (code, name, default_auto_create_orders, capabilities)
  VALUES
    ('falabella', 'Falabella', TRUE, '{"ingestion":["polling","webhook"],"actions":["ready_to_ship","shipping_label"]}'::jsonb),
    ('mercado_libre', 'Mercado Libre', TRUE, '{"ingestion":["polling","webhook"],"actions":["shipping_label"]}'::jsonb),
    ('ripley', 'Ripley', TRUE, '{"ingestion":["polling"],"actions":["shipping_label","manifest"]}'::jsonb),
    ('manual', 'Venta manual', FALSE, '{"ingestion":["manual"]}'::jsonb),
    ('external', 'Pedido externo', FALSE, '{"ingestion":["api","manual","file"]}'::jsonb)
  ON CONFLICT (code) DO UPDATE SET
    name = EXCLUDED.name,
    default_auto_create_orders = EXCLUDED.default_auto_create_orders,
    capabilities = EXCLUDED.capabilities,
    updated_at = NOW();

  CREATE TABLE IF NOT EXISTS order_channel_accounts (
    id BIGSERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    channel_id SMALLINT NOT NULL REFERENCES order_channels(id),
    external_account_id TEXT NOT NULL DEFAULT 'default',
    display_name TEXT NOT NULL,
    auto_create_orders BOOLEAN NOT NULL DEFAULT FALSE,
    document_requirement TEXT NOT NULL DEFAULT 'optional',
    document_type_policy TEXT NOT NULL DEFAULT 'automatic',
    credential_reference TEXT,
    settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (company_id, channel_id, external_account_id),
    UNIQUE (id, company_id),
    CHECK (document_requirement IN ('disabled', 'optional', 'required')),
    CHECK (document_type_policy IN ('automatic', 'boleta', 'factura', 'customer_choice'))
  );
  CREATE INDEX IF NOT EXISTS idx_order_channel_accounts_company
    ON order_channel_accounts(company_id, active);

  INSERT INTO order_channel_accounts (
    company_id, channel_id, external_account_id, display_name,
    auto_create_orders, document_requirement, document_type_policy, settings
  )
  SELECT
    c.id, ch.id, 'default',
    coalesce(nullif(c.nombre, ''), nullif(c.nombre_comercial, ''), c.razon_social, 'Falabella'),
    TRUE, 'optional', 'automatic', '{"origin":"legacy_falabella"}'::jsonb
  FROM companies c
  JOIN order_channels ch ON ch.code = 'falabella'
  WHERE (
    nullif(trim(c.falabella_api_user_id), '') IS NOT NULL
    AND nullif(trim(c.falabella_api_key), '') IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM falabella_orders fo WHERE fo.company_id = c.id
  )
  ON CONFLICT (company_id, channel_id, external_account_id) DO NOTHING;

  INSERT INTO order_channel_accounts (
    company_id, channel_id, external_account_id, display_name,
    auto_create_orders, document_requirement, document_type_policy, settings
  )
  SELECT
    c.id, ch.id, coalesce(nullif(trim(c.ripley_shop_id), ''), 'default'),
    coalesce(nullif(c.nombre, ''), nullif(c.nombre_comercial, ''), c.razon_social, 'Ripley'),
    TRUE, 'required', 'automatic', '{"origin":"ripley_mirakl_or11"}'::jsonb
  FROM companies c
  JOIN order_channels ch ON ch.code = 'ripley'
  WHERE nullif(trim(c.ripley_api_key), '') IS NOT NULL
  ON CONFLICT (company_id, channel_id, external_account_id) DO NOTHING;

  INSERT INTO order_channel_accounts (
    company_id, channel_id, external_account_id, display_name,
    auto_create_orders, document_requirement, document_type_policy, settings
  )
  SELECT
    c.id, ch.id, trim(c.mercado_libre_user_id),
    coalesce(nullif(c.nombre, ''), nullif(c.nombre_comercial, ''), c.razon_social, 'Mercado Libre'),
    TRUE, 'optional', 'automatic', '{"origin":"mercado_libre_oauth"}'::jsonb
  FROM companies c
  JOIN order_channels ch ON ch.code = 'mercado_libre'
  WHERE nullif(trim(c.mercado_libre_refresh_token), '') IS NOT NULL
    AND nullif(trim(c.mercado_libre_user_id), '') IS NOT NULL
  ON CONFLICT (company_id, channel_id, external_account_id) DO NOTHING;

  -- Toda empresa puede registrar ventas desde la interfaz sin depender de
  -- credenciales de un marketplace ni de una integración externa.
  INSERT INTO order_channel_accounts (
    company_id, channel_id, external_account_id, display_name,
    auto_create_orders, document_requirement, document_type_policy, settings
  )
  SELECT
    c.id, ch.id, 'default',
    'Ventas manuales · ' || coalesce(nullif(c.nombre, ''), nullif(c.nombre_comercial, ''), c.razon_social, 'Empresa'),
    FALSE, 'optional', 'automatic', '{"origin":"manual_ui"}'::jsonb
  FROM companies c
  JOIN order_channels ch ON ch.code = 'manual'
  ON CONFLICT (company_id, channel_id, external_account_id) DO NOTHING;

  CREATE TABLE IF NOT EXISTS orders (
    id BIGSERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    channel_account_id BIGINT NOT NULL,
    external_order_id TEXT NOT NULL,
    external_order_number TEXT NOT NULL,
    order_status TEXT NOT NULL DEFAULT 'new',
    payment_status TEXT NOT NULL DEFAULT 'unknown',
    fulfillment_status TEXT NOT NULL DEFAULT 'pending',
    document_status TEXT NOT NULL DEFAULT 'not_requested',
    provider_status TEXT,
    document_requirement TEXT NOT NULL,
    document_type_policy TEXT NOT NULL,
    requested_document_type TEXT,
    currency TEXT NOT NULL DEFAULT 'PEN',
    subtotal NUMERIC(14,2),
    shipping_amount NUMERIC(14,2),
    discount_amount NUMERIC(14,2),
    total NUMERIC(14,2),
    customer JSONB NOT NULL DEFAULT '{}'::jsonb,
    shipping JSONB NOT NULL DEFAULT '{}'::jsonb,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    ordered_at TIMESTAMPTZ,
    promised_shipping_at TIMESTAMPTZ,
    provider_updated_at TIMESTAMPTZ,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (channel_account_id, company_id)
      REFERENCES order_channel_accounts(id, company_id) ON DELETE CASCADE,
    UNIQUE (channel_account_id, external_order_id),
    CHECK (order_status IN ('new', 'confirmed', 'completed', 'cancelled', 'failed')),
    CHECK (payment_status IN ('unknown', 'pending', 'paid', 'partially_refunded', 'refunded', 'failed')),
    CHECK (fulfillment_status IN ('pending', 'preparing', 'ready_to_ship', 'shipped', 'delivered', 'cancelled', 'returned', 'failed')),
    CHECK (document_status IN ('not_requested', 'pending', 'issued', 'accepted', 'rejected', 'cancelled')),
    CHECK (document_requirement IN ('disabled', 'optional', 'required')),
    CHECK (document_type_policy IN ('automatic', 'boleta', 'factura', 'customer_choice')),
    CHECK (requested_document_type IS NULL OR requested_document_type IN ('boleta', 'factura'))
  );
  CREATE INDEX IF NOT EXISTS idx_orders_company_ordered
    ON orders(company_id, ordered_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_orders_account_status
    ON orders(channel_account_id, order_status, fulfillment_status);
  CREATE INDEX IF NOT EXISTS idx_orders_external_number
    ON orders(company_id, external_order_number);
  CREATE INDEX IF NOT EXISTS idx_orders_promised_shipping
    ON orders(promised_shipping_at)
    WHERE fulfillment_status NOT IN ('delivered', 'cancelled', 'returned');
  ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_by TEXT;
  CREATE INDEX IF NOT EXISTS idx_orders_created_by
    ON orders(created_by)
    WHERE created_by IS NOT NULL;
  -- Completitud de ítems: pending hasta hidratar líneas; complete cuando ya
  -- están; error si falló la consulta al marketplace. stockPhase no descuenta
  -- mientras el pedido siga pending/error.
  ALTER TABLE orders ADD COLUMN IF NOT EXISTS items_status TEXT NOT NULL DEFAULT 'pending';
  ALTER TABLE orders ADD COLUMN IF NOT EXISTS items_error TEXT;
  ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_items_status_check;
  ALTER TABLE orders ADD CONSTRAINT orders_items_status_check
    CHECK (items_status IN ('pending', 'complete', 'error'));
  CREATE INDEX IF NOT EXISTS idx_orders_items_incomplete
    ON orders(items_status, updated_at DESC)
    WHERE items_status IN ('pending', 'error');
  -- Las ventas manuales nacen sin seller asociado; el campo queda disponible
  -- para asociarlo más adelante.
  ALTER TABLE orders ALTER COLUMN company_id DROP NOT NULL;
  -- Primera vez que el pedido pasa a cancelado o devuelto. No se pisa en syncs posteriores.
  ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
  ALTER TABLE orders ADD COLUMN IF NOT EXISTS returned_at TIMESTAMPTZ;
  CREATE INDEX IF NOT EXISTS idx_orders_cancelled_at
    ON orders(cancelled_at DESC)
    WHERE cancelled_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_orders_returned_at
    ON orders(returned_at DESC)
    WHERE returned_at IS NOT NULL;
  UPDATE orders
     SET cancelled_at = coalesce(provider_updated_at, updated_at)
   WHERE (order_status = 'cancelled' OR fulfillment_status = 'cancelled')
     AND cancelled_at IS NULL;
  UPDATE orders
     SET returned_at = coalesce(provider_updated_at, updated_at)
   WHERE fulfillment_status = 'returned'
     AND returned_at IS NULL;

  CREATE TABLE IF NOT EXISTS order_items (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    external_item_id TEXT NOT NULL,
    sku TEXT,
    provider_sku TEXT,
    description TEXT NOT NULL DEFAULT '',
    quantity NUMERIC(14,4) NOT NULL DEFAULT 1,
    unit_price NUMERIC(14,4),
    discount_amount NUMERIC(14,2),
    tax_amount NUMERIC(14,2),
    total NUMERIC(14,2),
    provider_status TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    raw_data JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (order_id, external_item_id)
  );
  CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
  CREATE INDEX IF NOT EXISTS idx_order_items_sku ON order_items(sku);
  -- Pedidos que ya tenían líneas hidratadas antes de items_status no deben
  -- quedar bloqueados en pending (stockPhase no descuenta en ese estado).
  -- Corre después de crear order_items para no fallar en DBs nuevas (PR preview).
  UPDATE orders o
     SET items_status = 'complete',
         items_error = NULL,
         updated_at = NOW()
   WHERE o.items_status = 'pending'
     AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id);

  -- Catálogo canónico multi-seller. El producto representa la unidad física y
  -- su inventario es compartido por todos los listings de la instancia.
  CREATE TABLE IF NOT EXISTS products (
    id BIGSERIAL PRIMARY KEY,
    main_sku TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT,
    brand TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    attributes JSONB NOT NULL DEFAULT '{}'::jsonb,
    barcode TEXT,
    image_url TEXT,
    reference_price NUMERIC(14,2),
    wholesale_price NUMERIC(14,2),
    commission_amount NUMERIC(14,2),
    profit_owner TEXT,
    unit TEXT NOT NULL DEFAULT 'each',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by TEXT,
    updated_by TEXT,
    CHECK (char_length(trim(main_sku)) BETWEEN 1 AND 64),
    CHECK (status IN ('active', 'inactive', 'archived')),
    CHECK (unit IN ('each')),
    CHECK (commission_amount IS NULL OR commission_amount >= 0),
    CHECK (wholesale_price IS NULL OR wholesale_price >= 0),
    CHECK (profit_owner IS NULL OR char_length(trim(profit_owner)) BETWEEN 1 AND 80)
  );
  CREATE INDEX IF NOT EXISTS idx_products_status_updated
    ON products(status, updated_at DESC, id DESC);

  -- Comisión, precio por mayor y beneficiario en productos existentes.
  ALTER TABLE products
    ADD COLUMN IF NOT EXISTS commission_amount NUMERIC(14,2);
  -- Permite corregir la comisión únicamente en una línea de un pedido, sin
  -- cambiar la comisión base del catálogo ni de otras ventas.
  ALTER TABLE order_items
    ADD COLUMN IF NOT EXISTS commission_amount NUMERIC(14,2);
  DO $$ BEGIN
    ALTER TABLE order_items
      ADD CONSTRAINT order_items_commission_amount_nonnegative
      CHECK (commission_amount IS NULL OR commission_amount >= 0);
  EXCEPTION WHEN duplicate_object THEN NULL;
  END $$;
  ALTER TABLE products
    ADD COLUMN IF NOT EXISTS wholesale_price NUMERIC(14,2);
  ALTER TABLE products
    ADD COLUMN IF NOT EXISTS profit_owner TEXT;
  DO $$ BEGIN
    ALTER TABLE products
      ADD CONSTRAINT products_commission_amount_nonnegative
      CHECK (commission_amount IS NULL OR commission_amount >= 0);
  EXCEPTION WHEN duplicate_object THEN NULL;
  END $$;
  DO $$ BEGIN
    ALTER TABLE products
      ADD CONSTRAINT products_wholesale_price_nonnegative
      CHECK (wholesale_price IS NULL OR wholesale_price >= 0);
  EXCEPTION WHEN duplicate_object THEN NULL;
  END $$;
  DO $$ BEGIN
    ALTER TABLE products
      ADD CONSTRAINT products_profit_owner_length
      CHECK (profit_owner IS NULL OR char_length(trim(profit_owner)) BETWEEN 1 AND 80);
  EXCEPTION WHEN duplicate_object THEN NULL;
  END $$;
  CREATE INDEX IF NOT EXISTS idx_products_profit_owner
    ON products(profit_owner)
    WHERE profit_owner IS NOT NULL;

  -- Tipo de envío del Producto: courier (el courier de Lima de cada tienda,
  -- p. ej. Dinsides en LIMBO) o express (Envío propio). Null: se elige al despachar.
  ALTER TABLE products
    ADD COLUMN IF NOT EXISTS shipping_type TEXT;
  DO $$ BEGIN
    ALTER TABLE products
      ADD CONSTRAINT products_shipping_type_valid
      CHECK (shipping_type IS NULL OR shipping_type IN ('courier', 'express'));
  EXCEPTION WHEN duplicate_object THEN NULL;
  END $$;

  -- Búsqueda operacional del catálogo. Trigram mantiene rápidas las búsquedas
  -- parciales por SKU/nombre cuando la tabla crece.
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE INDEX IF NOT EXISTS idx_products_main_sku_trgm
    ON products USING GIN (main_sku gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS idx_products_name_trgm
    ON products USING GIN (name gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS idx_products_brand_trgm
    ON products USING GIN (brand gin_trgm_ops);

  CREATE TABLE IF NOT EXISTS product_listings (
    id BIGSERIAL PRIMARY KEY,
    product_id BIGINT NOT NULL REFERENCES products(id),
    channel_code TEXT NOT NULL,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    channel_account_id BIGINT REFERENCES order_channel_accounts(id) ON DELETE SET NULL,
    seller_sku TEXT NOT NULL,
    shop_sku TEXT,
    external_product_id TEXT,
    title TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    marketplace_quantity NUMERIC(14,4),
    marketplace_synced_at TIMESTAMPTZ,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (channel_code, company_id, seller_sku),
    CHECK (channel_code ~ '^[a-z][a-z0-9_-]{1,49}$'),
    CHECK (status IN ('active', 'inactive', 'unlinked'))
  );
  CREATE INDEX IF NOT EXISTS idx_product_listings_product ON product_listings(product_id);
  CREATE INDEX IF NOT EXISTS idx_product_listings_company_channel
    ON product_listings(company_id, channel_code);
  CREATE INDEX IF NOT EXISTS idx_product_listings_active_shop_sku
    ON product_listings(channel_code, company_id, shop_sku)
    WHERE shop_sku IS NOT NULL AND shop_sku <> '' AND status = 'active';
  CREATE INDEX IF NOT EXISTS idx_product_listings_seller_sku_trgm
    ON product_listings USING GIN (seller_sku gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS idx_product_listings_shop_sku_trgm
    ON product_listings USING GIN (shop_sku gin_trgm_ops)
    WHERE shop_sku IS NOT NULL AND shop_sku <> '';

  CREATE TABLE IF NOT EXISTS product_inventory (
    product_id BIGINT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
    quantity_on_hand NUMERIC(14,4) NOT NULL DEFAULT 0,
    quantity_reserved NUMERIC(14,4) NOT NULL DEFAULT 0,
    reorder_point NUMERIC(14,4),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (quantity_reserved >= 0)
  );
  ALTER TABLE product_inventory
    ADD COLUMN IF NOT EXISTS quantity_pending_return NUMERIC(14,4) NOT NULL DEFAULT 0;
  ALTER TABLE product_inventory DROP CONSTRAINT IF EXISTS product_inventory_pending_return_check;
  ALTER TABLE product_inventory ADD CONSTRAINT product_inventory_pending_return_check
    CHECK (quantity_pending_return >= 0);

  ALTER TABLE order_items
    ADD COLUMN IF NOT EXISTS product_id BIGINT REFERENCES products(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS listing_id BIGINT REFERENCES product_listings(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS main_sku TEXT,
    ADD COLUMN IF NOT EXISTS stock_state TEXT NOT NULL DEFAULT 'none',
    ADD COLUMN IF NOT EXISTS stock_applied_quantity NUMERIC(14,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS stock_revision INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX IF NOT EXISTS idx_order_items_product ON order_items(product_id);
  CREATE INDEX IF NOT EXISTS idx_order_items_stock_queue
    ON order_items(stock_state, updated_at DESC)
    WHERE stock_state IN ('skipped_unmapped', 'skipped_insufficient');

  DO $$ BEGIN
    ALTER TABLE order_items ADD CONSTRAINT order_items_stock_state_check
      CHECK (stock_state IN (
        'none', 'pending', 'applied', 'reversed', 'skipped_unmapped',
        'skipped_policy', 'skipped_insufficient'
      ));
  EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  DO $$ BEGIN
    ALTER TABLE order_items ADD CONSTRAINT order_items_stock_revision_check
      CHECK (stock_revision >= 0);
  EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  DO $$ BEGIN
    ALTER TABLE order_items ADD CONSTRAINT order_items_stock_applied_quantity_check
      CHECK (stock_applied_quantity >= 0);
  EXCEPTION WHEN duplicate_object THEN NULL; END $$;

  CREATE TABLE IF NOT EXISTS inventory_movements (
    id BIGSERIAL PRIMARY KEY,
    product_id BIGINT NOT NULL REFERENCES products(id),
    movement_type TEXT NOT NULL,
    quantity_delta NUMERIC(14,4) NOT NULL,
    quantity_after NUMERIC(14,4) NOT NULL,
    reason TEXT,
    actor_user_id TEXT,
    source TEXT NOT NULL,
    order_id BIGINT REFERENCES orders(id) ON DELETE SET NULL,
    order_item_id BIGINT REFERENCES order_items(id) ON DELETE SET NULL,
    listing_id BIGINT REFERENCES product_listings(id) ON DELETE SET NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    effective_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (movement_type IN (
      'sale', 'sale_adjust', 'sale_reversal', 'adjustment_in', 'adjustment_out',
      'return', 'initial', 'import', 'transfer_out', 'transfer_in'
    )),
    CHECK (quantity_delta <> 0)
  );
  ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS effective_at TIMESTAMPTZ;
  UPDATE inventory_movements SET effective_at=created_at WHERE effective_at IS NULL;
  ALTER TABLE inventory_movements ALTER COLUMN effective_at SET DEFAULT NOW();
  ALTER TABLE inventory_movements ALTER COLUMN effective_at SET NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_inventory_movements_product_created
    ON inventory_movements(product_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_inventory_movements_product_effective
    ON inventory_movements(product_id, effective_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_inventory_movements_order
    ON inventory_movements(order_id) WHERE order_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_inventory_movements_order_item
    ON inventory_movements(order_item_id) WHERE order_item_id IS NOT NULL;

  -- Transferencias de stock entre productos maestros: mover unidades de un
  -- duplicado (u otro maestro) al producto que necesita el descuento. Cada fila
  -- genera dos movimientos en la misma transacción: transfer_out en el origen
  -- y transfer_in en el destino. No toca publicaciones ni marketplaces.
  DO $$ BEGIN
    ALTER TABLE inventory_movements DROP CONSTRAINT IF EXISTS inventory_movements_movement_type_check;
    ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_movement_type_check
      CHECK (movement_type IN (
        'sale', 'sale_adjust', 'sale_reversal', 'adjustment_in', 'adjustment_out',
        'return', 'initial', 'import', 'transfer_out', 'transfer_in'
      ));
  EXCEPTION WHEN duplicate_object THEN NULL; END $$;

  CREATE TABLE IF NOT EXISTS inventory_transfers (
    id BIGSERIAL PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    source_product_id BIGINT NOT NULL REFERENCES products(id),
    target_product_id BIGINT NOT NULL REFERENCES products(id),
    quantity NUMERIC(14,4) NOT NULL,
    reason_code TEXT NOT NULL,
    note TEXT,
    actor_user_id TEXT NOT NULL,
    stock_job_id BIGINT,
    idempotency_key TEXT NOT NULL UNIQUE,
    requeued_job_ids BIGINT[] NOT NULL DEFAULT '{}',
    acknowledged_committed BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (quantity > 0),
    CHECK (source_product_id <> target_product_id)
  );
  CREATE INDEX IF NOT EXISTS idx_inventory_transfers_source
    ON inventory_transfers(source_product_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_inventory_transfers_target
    ON inventory_transfers(target_product_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_inventory_transfers_job
    ON inventory_transfers(stock_job_id) WHERE stock_job_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_inventory_transfers_requeued
    ON inventory_transfers USING gin (requeued_job_ids);

  -- Registro auditable de devoluciones. Entran directo al stock vendible; un
  -- operador puede marcar por producto si la devolución no llegó o es inusable.
  CREATE TABLE IF NOT EXISTS return_stock_approvals (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    order_item_id BIGINT NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
    product_id BIGINT NOT NULL REFERENCES products(id),
    quantity NUMERIC(14,4) NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    returned_at TIMESTAMPTZ,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at TIMESTAMPTZ,
    reviewed_by TEXT,
    UNIQUE (order_item_id),
    CHECK (quantity > 0),
    CHECK (status IN ('pending', 'approved'))
  );
  ALTER TABLE return_stock_approvals ADD COLUMN IF NOT EXISTS stock_quantity NUMERIC(14,4);
  ALTER TABLE return_stock_approvals ADD COLUMN IF NOT EXISTS merma_quantity NUMERIC(14,4);
  CREATE INDEX IF NOT EXISTS idx_return_stock_approvals_pending
    ON return_stock_approvals(status, requested_at DESC)
    WHERE status = 'pending';
  CREATE INDEX IF NOT EXISTS idx_return_stock_approvals_order
    ON return_stock_approvals(order_id, status);

  INSERT INTO return_stock_approvals (
    order_id, order_item_id, product_id, quantity, status, returned_at, requested_at
  )
  SELECT oi.order_id, oi.id, oi.product_id, m.quantity_delta, 'pending',
         coalesce(o.returned_at, o.provider_updated_at, m.effective_at, m.created_at),
         coalesce(o.returned_at, o.provider_updated_at, m.effective_at, m.created_at)
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    JOIN inventory_movements m ON m.order_item_id = oi.id AND m.movement_type = 'return'
   WHERE oi.product_id IS NOT NULL
     AND oi.stock_state = 'reversed'
     AND m.quantity_delta > 0
     AND coalesce(o.returned_at, o.provider_updated_at) >= TIMESTAMPTZ '2026-09-03 19:00:00+00'
  ON CONFLICT (order_item_id) DO NOTHING;

  INSERT INTO product_inventory (product_id, quantity_pending_return)
  SELECT product_id, sum(quantity)
    FROM return_stock_approvals
   WHERE status = 'pending'
   GROUP BY product_id
  ON CONFLICT (product_id) DO UPDATE SET
    quantity_pending_return = EXCLUDED.quantity_pending_return,
    updated_at = NOW()
  WHERE product_inventory.quantity_pending_return IS DISTINCT FROM EXCLUDED.quantity_pending_return;

  -- Las devoluciones entran directo al stock vendible. Las aprobaciones
  -- pendientes se liberan y la salvedad (no llegó o inusable) se marca por
  -- producto en product_return_incidents.
  UPDATE return_stock_approvals
     SET status='approved',
         stock_quantity=COALESCE(stock_quantity, quantity),
         merma_quantity=COALESCE(merma_quantity, 0),
         reviewed_at=COALESCE(reviewed_at, NOW()),
         reviewed_by=COALESCE(reviewed_by, 'auto')
   WHERE status='pending';

  UPDATE product_inventory
     SET quantity_pending_return=0, updated_at=NOW()
   WHERE quantity_pending_return <> 0;

  CREATE TABLE IF NOT EXISTS product_return_incidents (
    id BIGSERIAL PRIMARY KEY,
    product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    condition TEXT NOT NULL,
    quantity NUMERIC(14,4) NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    actor_user_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (product_id, order_id),
    CHECK (condition IN ('not_arrived', 'unusable')),
    CHECK (quantity > 0),
    CHECK (revision >= 1)
  );
  CREATE INDEX IF NOT EXISTS idx_product_return_incidents_order
    ON product_return_incidents(order_id);

  -- An applied reconciliation is immutable evidence. Current stock remains in
  -- product_inventory and every delta remains in inventory_movements.
  CREATE TABLE IF NOT EXISTS inventory_reconciliation_runs (
    id BIGSERIAL PRIMARY KEY,
    run_key TEXT NOT NULL UNIQUE,
    plan_hash TEXT NOT NULL UNIQUE,
    reconciliation_kind TEXT NOT NULL,
    source_hash TEXT NOT NULL,
    cutoff_at TIMESTAMPTZ NOT NULL,
    as_of TIMESTAMPTZ NOT NULL,
    summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (as_of >= cutoff_at)
  );
  CREATE TABLE IF NOT EXISTS inventory_reconciliation_anchors (
    run_id BIGINT NOT NULL REFERENCES inventory_reconciliation_runs(id),
    product_id BIGINT NOT NULL REFERENCES products(id),
    cutoff_quantity NUMERIC(14,4) NOT NULL,
    target_quantity NUMERIC(14,4) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (run_id, product_id),
    CHECK (cutoff_quantity >= 0),
    CHECK (target_quantity >= 0)
  );

  CREATE TABLE IF NOT EXISTS order_events (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    source TEXT NOT NULL,
    actor_user_id TEXT,
    idempotency_key TEXT,
    correlation_id TEXT,
    previous_values JSONB NOT NULL DEFAULT '{}'::jsonb,
    new_values JSONB NOT NULL DEFAULT '{}'::jsonb,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    provider_occurred_at TIMESTAMPTZ,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (order_id, idempotency_key),
    CHECK (source IN ('provider', 'webhook', 'sync', 'user', 'system', 'api', 'file', 'manual'))
  );
  CREATE INDEX IF NOT EXISTS idx_order_events_timeline
    ON order_events(order_id, created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_order_events_correlation
    ON order_events(correlation_id) WHERE correlation_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS order_snapshots (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    payload_hash TEXT NOT NULL,
    raw_payload JSONB NOT NULL,
    provider_updated_at TIMESTAMPTZ,
    correlation_id TEXT,
    observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (order_id, payload_hash)
  );
  CREATE INDEX IF NOT EXISTS idx_order_snapshots_order_observed
    ON order_snapshots(order_id, observed_at DESC);

  CREATE TABLE IF NOT EXISTS order_documents (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    document_kind TEXT NOT NULL,
    boleta_id INTEGER REFERENCES boletas(id) ON DELETE CASCADE,
    factura_id INTEGER REFERENCES facturas(id) ON DELETE CASCADE,
    credit_note_id INTEGER REFERENCES credit_notes(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (
      (document_kind = 'boleta' AND boleta_id IS NOT NULL AND factura_id IS NULL AND credit_note_id IS NULL)
      OR (document_kind = 'factura' AND factura_id IS NOT NULL AND boleta_id IS NULL AND credit_note_id IS NULL)
      OR (document_kind = 'credit_note' AND credit_note_id IS NOT NULL AND boleta_id IS NULL AND factura_id IS NULL)
    ),
    UNIQUE (order_id, boleta_id),
    UNIQUE (order_id, factura_id),
    UNIQUE (order_id, credit_note_id)
  );
  CREATE INDEX IF NOT EXISTS idx_order_documents_order ON order_documents(order_id);

  CREATE TABLE IF NOT EXISTS order_commands (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    command_type TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    requested_by TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    request_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    response_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ,
    UNIQUE (order_id, idempotency_key),
    CHECK (status IN ('pending', 'processing', 'succeeded', 'failed'))
  );
  CREATE INDEX IF NOT EXISTS idx_order_commands_pending
    ON order_commands(status, created_at) WHERE status IN ('pending', 'processing');

  CREATE TABLE IF NOT EXISTS order_sync_runs (
    id BIGSERIAL PRIMARY KEY,
    channel_account_id BIGINT NOT NULL REFERENCES order_channel_accounts(id) ON DELETE CASCADE,
    mode TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    cursor_from TEXT,
    cursor_to TEXT,
    received_count INTEGER NOT NULL DEFAULT 0,
    upserted_count INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    CHECK (status IN ('running', 'success', 'error', 'partial'))
  );
  ALTER TABLE order_sync_runs ADD COLUMN IF NOT EXISTS pages_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE order_sync_runs ADD COLUMN IF NOT EXISTS failed_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE order_sync_runs ADD COLUMN IF NOT EXISTS log_id TEXT;
  CREATE INDEX IF NOT EXISTS idx_order_sync_runs_account_started
    ON order_sync_runs(channel_account_id, started_at DESC);

  -- Backfill idempotente. Los items se completarán cuando el adaptador reciba
  -- un payload que realmente los incluya.
  INSERT INTO orders (
    company_id, channel_account_id, external_order_id, external_order_number,
    order_status, payment_status, fulfillment_status, document_status, provider_status,
    document_requirement, document_type_policy, requested_document_type,
    currency, total, customer, shipping, metadata,
    ordered_at, provider_updated_at, first_seen_at, last_seen_at, created_at, updated_at
  )
  SELECT
    fo.company_id,
    account.id,
    fo.order_id,
    fo.order_number,
    CASE
      WHEN lower(coalesce(fo.status, '')) ~ '(canceled|cancelled)' THEN 'cancelled'
      WHEN lower(coalesce(fo.status, '')) ~ 'failed' THEN 'failed'
      WHEN lower(coalesce(fo.status, '')) ~ '(delivered|returned|return_)' THEN 'completed'
      ELSE 'confirmed'
    END,
    'unknown',
    CASE
      WHEN lower(coalesce(fo.status, '')) ~ '(canceled|cancelled)' THEN 'cancelled'
      WHEN lower(coalesce(fo.status, '')) ~ '(returned|return_)' THEN 'returned'
      WHEN lower(coalesce(fo.status, '')) ~ 'failed' THEN 'failed'
      WHEN lower(coalesce(fo.status, '')) ~ 'delivered' THEN 'delivered'
      WHEN lower(coalesce(fo.status, '')) ~ 'shipped' THEN 'shipped'
      WHEN lower(coalesce(fo.status, '')) ~ 'ready_to_ship' THEN 'ready_to_ship'
      ELSE 'pending'
    END,
    CASE
      WHEN account.document_requirement = 'disabled' THEN 'not_requested'
      WHEN fo.invoice_required THEN 'pending'
      WHEN account.document_requirement = 'required' THEN 'pending'
      ELSE 'not_requested'
    END,
    fo.status,
    account.document_requirement,
    account.document_type_policy,
    CASE
      WHEN account.document_requirement <> 'disabled' AND fo.invoice_required THEN 'factura'
      ELSE NULL
    END,
    coalesce(nullif(fo.currency, ''), 'PEN'),
    fo.grand_total,
    jsonb_build_object(
      'name', trim(concat_ws(' ', fo.raw_data->>'CustomerFirstName', fo.raw_data->>'CustomerLastName', fo.raw_data->>'CustomerLastName2')),
      'documentNumber', coalesce(
        fo.raw_data->>'NationalRegistrationNumber',
        fo.raw_data->>'CustomerNationalRegistrationNumber',
        fo.raw_data->>'CustomerDocumentNumber',
        ''
      ),
      'email', coalesce(fo.raw_data->>'CustomerEmail', fo.raw_data->>'Email', ''),
      'phone', coalesce(fo.raw_data->>'CustomerPhone', fo.raw_data->>'Phone', '')
    ),
    jsonb_build_object(
      'type', coalesce(fo.raw_data->>'ShippingType', ''),
      'trackingCode', coalesce(fo.raw_data->>'TrackingCode', fo.raw_data->>'TrackingNumber', '')
    ),
    jsonb_build_object(
      'origin', 'legacy_falabella',
      'invoiceRequired', fo.invoice_required
    ),
    fo.falabella_created_at,
    fo.falabella_updated_at,
    fo.first_seen_at,
    fo.last_seen_at,
    fo.first_seen_at,
    fo.synchronized_at
  FROM falabella_orders fo
  JOIN order_channels channel ON channel.code = 'falabella'
  JOIN order_channel_accounts account
    ON account.company_id = fo.company_id
    AND account.channel_id = channel.id
    AND account.external_account_id = 'default'
  ON CONFLICT (channel_account_id, external_order_id) DO NOTHING;

  INSERT INTO order_snapshots (
    order_id, payload_hash, raw_payload, provider_updated_at, correlation_id, observed_at
  )
  SELECT
    o.id,
    'legacy-md5:' || md5(fo.raw_data::text),
    fo.raw_data,
    fo.falabella_updated_at,
    'falabella-backfill',
    fo.synchronized_at
  FROM falabella_orders fo
  JOIN order_channels channel ON channel.code = 'falabella'
  JOIN order_channel_accounts account
    ON account.company_id = fo.company_id
    AND account.channel_id = channel.id
    AND account.external_account_id = 'default'
  JOIN orders o
    ON o.channel_account_id = account.id
    AND o.external_order_id = fo.order_id
  ON CONFLICT (order_id, payload_hash) DO NOTHING;

  INSERT INTO order_events (
    order_id, event_type, source, idempotency_key, correlation_id,
    previous_values, new_values, payload, provider_occurred_at, received_at, created_at
  )
  SELECT
    o.id,
    'order.created',
    'system',
    'legacy-backfill:' || fo.id,
    'falabella-backfill',
    '{}'::jsonb,
    jsonb_build_object(
      'orderStatus', o.order_status,
      'fulfillmentStatus', o.fulfillment_status,
      'providerStatus', o.provider_status
    ),
    '{"origin":"legacy_falabella"}'::jsonb,
    fo.falabella_updated_at,
    fo.first_seen_at,
    fo.first_seen_at
  FROM falabella_orders fo
  JOIN order_channels channel ON channel.code = 'falabella'
  JOIN order_channel_accounts account
    ON account.company_id = fo.company_id
    AND account.channel_id = channel.id
    AND account.external_account_id = 'default'
  JOIN orders o
    ON o.channel_account_id = account.id
    AND o.external_order_id = fo.order_id
  ON CONFLICT (order_id, idempotency_key) DO NOTHING;

  INSERT INTO order_documents (order_id, document_kind, boleta_id)
  SELECT o.id, 'boleta', b.id
  FROM boletas b
  JOIN order_channels channel ON channel.code = 'falabella'
  JOIN order_channel_accounts account
    ON account.company_id = b.company_id
    AND account.channel_id = channel.id
    AND account.external_account_id = 'default'
  JOIN orders o
    ON o.channel_account_id = account.id
    AND o.external_order_number = b.order_number
  WHERE nullif(b.order_number, '') IS NOT NULL
  ON CONFLICT (order_id, boleta_id) DO NOTHING;

  INSERT INTO order_documents (order_id, document_kind, factura_id)
  SELECT o.id, 'factura', f.id
  FROM facturas f
  JOIN order_channels channel ON channel.code = 'falabella'
  JOIN order_channel_accounts account
    ON account.company_id = f.company_id
    AND account.channel_id = channel.id
    AND account.external_account_id = 'default'
  JOIN orders o
    ON o.channel_account_id = account.id
    AND o.external_order_number = f.order_number
  WHERE nullif(f.order_number, '') IS NOT NULL
  ON CONFLICT (order_id, factura_id) DO NOTHING;

  INSERT INTO order_documents (order_id, document_kind, credit_note_id)
  SELECT DISTINCT o.id, 'credit_note', cn.id
  FROM credit_notes cn
  LEFT JOIN boletas b ON b.id = cn.affected_boleta_id
  LEFT JOIN facturas f ON f.id = cn.affected_factura_id
  JOIN order_channels channel ON channel.code = 'falabella'
  JOIN order_channel_accounts account
    ON account.company_id = cn.company_id
    AND account.channel_id = channel.id
    AND account.external_account_id = 'default'
  JOIN orders o
    ON o.channel_account_id = account.id
    AND o.external_order_number = coalesce(b.order_number, f.order_number)
  WHERE coalesce(nullif(b.order_number, ''), nullif(f.order_number, '')) IS NOT NULL
  ON CONFLICT (order_id, credit_note_id) DO NOTHING;

  UPDATE orders o
  SET document_status = CASE
      WHEN EXISTS (
        SELECT 1 FROM order_documents od
        LEFT JOIN boletas b ON b.id = od.boleta_id
        LEFT JOIN facturas f ON f.id = od.factura_id
        WHERE od.order_id = o.id
          AND upper(coalesce(b.estado_sunat, f.estado_sunat, '')) = 'ACEPTADO'
      ) THEN 'accepted'
      WHEN EXISTS (
        SELECT 1 FROM order_documents od
        LEFT JOIN boletas b ON b.id = od.boleta_id
        LEFT JOIN facturas f ON f.id = od.factura_id
        WHERE od.order_id = o.id
          AND upper(coalesce(b.estado_sunat, f.estado_sunat, '')) = 'RECHAZADO'
      ) THEN 'rejected'
      ELSE 'issued'
    END,
    updated_at = now()
  WHERE EXISTS (
    SELECT 1 FROM order_documents od
    WHERE od.order_id = o.id AND od.document_kind IN ('boleta', 'factura')
  );

  CREATE TABLE IF NOT EXISTS order_sync_runs (
    id BIGSERIAL PRIMARY KEY,
    channel_account_id BIGINT NOT NULL REFERENCES order_channel_accounts(id) ON DELETE CASCADE,
    mode TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    cursor_from TEXT,
    cursor_to TEXT,
    received_count INTEGER NOT NULL DEFAULT 0,
    upserted_count INTEGER NOT NULL DEFAULT 0,
    pages_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    log_id TEXT,
    error TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    CHECK (status IN ('running', 'success', 'error', 'partial'))
  );
  CREATE INDEX IF NOT EXISTS idx_order_sync_runs_account_started
    ON order_sync_runs(channel_account_id, started_at DESC);

  CREATE TABLE IF NOT EXISTS order_sync_state (
    channel_account_id BIGINT PRIMARY KEY REFERENCES order_channel_accounts(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending',
    cursor_updated_at TIMESTAMPTZ,
    last_attempt_at TIMESTAMPTZ,
    last_started_at TIMESTAMPTZ,
    last_finished_at TIMESTAMPTZ,
    last_successful_sync_at TIMESTAMPTZ,
    last_error TEXT,
    last_log_id TEXT,
    last_run_id BIGINT REFERENCES order_sync_runs(id) ON DELETE SET NULL,
    last_pages_processed INTEGER NOT NULL DEFAULT 0,
    last_orders_received INTEGER NOT NULL DEFAULT 0,
    last_orders_upserted INTEGER NOT NULL DEFAULT 0,
    last_orders_failed INTEGER NOT NULL DEFAULT 0,
    sync_interval_minutes INTEGER NOT NULL DEFAULT 15,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (status IN ('pending', 'running', 'success', 'partial', 'error')),
    CHECK (sync_interval_minutes > 0)
  );
  -- Who caused last_error: 'falabella' (marketplace outage/bad response) or 'zentofact'.
  ALTER TABLE order_sync_state ADD COLUMN IF NOT EXISTS last_error_source TEXT;

  CREATE TABLE IF NOT EXISTS settlement_imports (
    id BIGSERIAL PRIMARY KEY,
    filename TEXT NOT NULL,
    file_sha256 TEXT NOT NULL UNIQUE,
    company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    imported_by TEXT,
    headers JSONB NOT NULL DEFAULT '[]'::jsonb,
    line_count INTEGER NOT NULL DEFAULT 0,
    matched_count INTEGER NOT NULL DEFAULT 0,
    unmatched_count INTEGER NOT NULL DEFAULT 0,
    paid_sales_count INTEGER NOT NULL DEFAULT 0,
    imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_settlement_imports_imported
    ON settlement_imports(imported_at DESC, id DESC);

  CREATE TABLE IF NOT EXISTS settlement_lines (
    id BIGSERIAL PRIMARY KEY,
    import_id BIGINT NOT NULL REFERENCES settlement_imports(id) ON DELETE CASCADE,
    row_number INTEGER NOT NULL,
    fingerprint TEXT NOT NULL UNIQUE,
    order_ref TEXT NOT NULL DEFAULT '',
    sku TEXT NOT NULL DEFAULT '',
    sale_date DATE,
    transaction_type TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'unknown',
    bruto NUMERIC(14,2) NOT NULL DEFAULT 0,
    commission NUMERIC(14,2) NOT NULL DEFAULT 0,
    other_fees NUMERIC(14,2) NOT NULL DEFAULT 0,
    neto NUMERIC(14,2) NOT NULL DEFAULT 0,
    amount NUMERIC(14,2),
    raw JSONB NOT NULL DEFAULT '{}'::jsonb,
    match_status TEXT NOT NULL,
    match_method TEXT,
    match_reason TEXT,
    sale_source TEXT,
    sale_id BIGINT,
    payment_status TEXT NOT NULL DEFAULT '',
    item_id TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (match_status IN ('matched', 'unmatched')),
    CHECK (kind IN ('sale', 'commission', 'other', 'refund', 'unknown'))
  );
  ALTER TABLE settlement_lines ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT '';
  ALTER TABLE settlement_lines ADD COLUMN IF NOT EXISTS item_id TEXT NOT NULL DEFAULT '';
  CREATE INDEX IF NOT EXISTS idx_settlement_lines_import_status
    ON settlement_lines(import_id, match_status, row_number);
  CREATE INDEX IF NOT EXISTS idx_settlement_lines_sale
    ON settlement_lines(sale_source, sale_id)
    WHERE sale_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS sale_settlements (
    sale_source TEXT NOT NULL,
    sale_id BIGINT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    bruto NUMERIC(14,2) NOT NULL DEFAULT 0,
    commission NUMERIC(14,2) NOT NULL DEFAULT 0,
    other_fees NUMERIC(14,2) NOT NULL DEFAULT 0,
    neto NUMERIC(14,2) NOT NULL DEFAULT 0,
    match_method TEXT,
    import_id BIGINT REFERENCES settlement_imports(id) ON DELETE SET NULL,
    paid_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (sale_source, sale_id),
    CHECK (sale_source IN ('falabella_order', 'boleta', 'factura')),
    CHECK (status IN ('pending', 'paid'))
  );

  INSERT INTO sale_settlements (
    sale_source, sale_id, status, bruto, commission, other_fees, neto, match_method, import_id
  )
  SELECT
    sl.sale_source,
    sl.sale_id,
    'pending',
    COALESCE(SUM(sl.bruto), 0),
    COALESCE(SUM(sl.commission), 0),
    COALESCE(SUM(sl.other_fees), 0),
    COALESCE(SUM(sl.neto), 0),
    MIN(sl.match_method),
    MAX(sl.import_id)
  FROM settlement_lines sl
  WHERE sl.match_status = 'matched'
    AND sl.sale_id IS NOT NULL
    AND sl.sale_source IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM settlement_lines paid
      WHERE paid.sale_source = sl.sale_source
        AND paid.sale_id = sl.sale_id
        AND paid.match_status = 'matched'
        AND lower(trim(paid.payment_status)) IN ('pagado', 'paid')
    )
  GROUP BY sl.sale_source, sl.sale_id
  ON CONFLICT (sale_source, sale_id) DO NOTHING;

  UPDATE settlement_lines
     SET other_fees = 0
   WHERE other_fees <> 0
     AND lower(transaction_type) LIKE '%comprador%';

  UPDATE sale_settlements ss
     SET bruto = sub.bruto,
         commission = sub.commission,
         other_fees = sub.other_fees,
         neto = sub.neto,
         updated_at = now()
    FROM (
      SELECT sl.sale_source,
             sl.sale_id,
             COALESCE(SUM(sl.bruto), 0) AS bruto,
             COALESCE(SUM(sl.commission), 0) AS commission,
             COALESCE(SUM(sl.other_fees), 0) AS other_fees,
             COALESCE(SUM(sl.neto), 0) AS neto
        FROM settlement_lines sl
        JOIN (
          SELECT DISTINCT ON (order_ref)
                 order_ref, import_id
            FROM (
              SELECT order_ref,
                     import_id,
                     COUNT(*) FILTER (WHERE kind = 'sale') AS sale_lines,
                     COUNT(*) AS import_lines
                FROM settlement_lines
               WHERE match_status = 'matched'
                 AND sale_id IS NOT NULL
                 AND sale_source IS NOT NULL
                 AND order_ref <> ''
               GROUP BY order_ref, import_id
            ) scored
           ORDER BY order_ref, sale_lines DESC, import_lines DESC, import_id DESC
        ) best
          ON best.order_ref = sl.order_ref
         AND best.import_id = sl.import_id
       WHERE sl.match_status = 'matched'
         AND sl.sale_id IS NOT NULL
         AND sl.sale_source IS NOT NULL
       GROUP BY sl.sale_source, sl.sale_id
    ) sub
   WHERE ss.sale_source = sub.sale_source
     AND ss.sale_id = sub.sale_id;

  UPDATE orders o
  SET created_by = e.actor_user_id
  FROM (
    SELECT DISTINCT ON (order_id) order_id, actor_user_id
    FROM order_events
    WHERE event_type = 'order.created'
      AND nullif(trim(actor_user_id), '') IS NOT NULL
    ORDER BY order_id, id
  ) e
  WHERE o.id = e.order_id AND o.created_by IS NULL;

  CREATE TABLE IF NOT EXISTS falabella_invoice_imports (
    id BIGSERIAL PRIMARY KEY,
    filename TEXT NOT NULL,
    file_sha256 TEXT NOT NULL UNIQUE,
    seller_id TEXT NOT NULL DEFAULT '',
    period_from DATE,
    period_to DATE,
    document_count INTEGER NOT NULL DEFAULT 0,
    line_count INTEGER NOT NULL DEFAULT 0,
    imported_by TEXT,
    imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_falabella_invoice_imports_imported
    ON falabella_invoice_imports(imported_at DESC, id DESC);

  CREATE TABLE IF NOT EXISTS falabella_invoice_documents (
    id BIGSERIAL PRIMARY KEY,
    import_id BIGINT NOT NULL REFERENCES falabella_invoice_imports(id) ON DELETE CASCADE,
    document_number TEXT NOT NULL,
    document_kind TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'PEN',
    seller_id TEXT NOT NULL DEFAULT '',
    issued_on DATE,
    period_from DATE,
    period_to DATE,
    net NUMERIC(14,2) NOT NULL DEFAULT 0,
    igv NUMERIC(14,2) NOT NULL DEFAULT 0,
    gross NUMERIC(14,2) NOT NULL DEFAULT 0,
    line_count INTEGER NOT NULL DEFAULT 0,
    UNIQUE (import_id, document_number, document_kind),
    CHECK (document_kind IN ('factura', 'nota_credito'))
  );
  CREATE INDEX IF NOT EXISTS idx_falabella_invoice_documents_number
    ON falabella_invoice_documents(document_number, document_kind, id DESC);

  CREATE TABLE IF NOT EXISTS falabella_invoice_lines (
    id BIGSERIAL PRIMARY KEY,
    document_id BIGINT NOT NULL REFERENCES falabella_invoice_documents(id) ON DELETE CASCADE,
    import_id BIGINT NOT NULL REFERENCES falabella_invoice_imports(id) ON DELETE CASCADE,
    row_number INTEGER NOT NULL,
    order_number TEXT NOT NULL DEFAULT '',
    product_name TEXT NOT NULL DEFAULT '',
    seller_sku TEXT NOT NULL DEFAULT '',
    falabella_sku TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    transaction_type TEXT NOT NULL DEFAULT '',
    concept TEXT NOT NULL DEFAULT 'other',
    net NUMERIC(14,6) NOT NULL DEFAULT 0,
    igv NUMERIC(14,6) NOT NULL DEFAULT 0,
    gross NUMERIC(14,6) NOT NULL DEFAULT 0,
    statement_number TEXT NOT NULL DEFAULT '',
    paid_reference TEXT NOT NULL DEFAULT '',
    transacted_at TIMESTAMPTZ,
    CHECK (concept IN ('commission', 'logistics', 'buyer_shipping', 'ads', 'other'))
  );
  CREATE INDEX IF NOT EXISTS idx_falabella_invoice_lines_order
    ON falabella_invoice_lines(order_number)
    WHERE order_number <> '';
  CREATE INDEX IF NOT EXISTS idx_falabella_invoice_lines_document
    ON falabella_invoice_lines(document_id, row_number);
`;

export async function runMigrations(pool: Pool): Promise<void> {
  await pool.query(DDL);
  await pool.query(`
    ALTER TABLE falabella_invoice_lines
      ALTER COLUMN net TYPE NUMERIC(14,6),
      ALTER COLUMN igv TYPE NUMERIC(14,6),
      ALTER COLUMN gross TYPE NUMERIC(14,6)
  `);
  await pool.query(`
    ALTER TABLE return_stock_approvals
      ADD COLUMN IF NOT EXISTS stock_quantity NUMERIC(14,4),
      ADD COLUMN IF NOT EXISTS merma_quantity NUMERIC(14,4)
  `);
  // El modo SUNAT lo define el ambiente (SUNAT_FORCE_ENV), no la empresa.
  await pool.query(`ALTER TABLE companies DROP COLUMN IF EXISTS modo_produccion`);
  await pool.query(SUNAT_LEDGER_DDL);
  await pool.query(STORE_INTEGRATION_DDL);
  await pool.query(MEDUSA_CHANNEL_DDL);
  await pool.query(DINSIDES_COURIER_DDL);
  await pool.query(STORE_PROMISED_SHIPPING_BACKFILL);
}

// Pedidos de tienda web (canal external) sin fecha prometida: la tienda no la
// manda, así que se deriva con la misma regla que storePromisedShippingAt
// (packages/server/src/integration/settings.js): N días hábiles (lun–sáb, Lima)
// después de la compra según settings.shipByBusinessDays (por defecto 1), a
// mediodía de Lima. Una compra antes de las 3:00 a. m. cuenta como del día
// anterior (corte de Dinsides). Idempotente: solo toca filas con la fecha en null.
const STORE_PROMISED_SHIPPING_BACKFILL = `
  UPDATE orders o
  SET promised_shipping_at = (
    SELECT (d::date + time '12:00') AT TIME ZONE 'America/Lima'
    FROM generate_series(
      (o.ordered_at AT TIME ZONE 'America/Lima' - interval '3 hours')::date + CASE WHEN rule.days = 0 THEN 0 ELSE 1 END,
      (o.ordered_at AT TIME ZONE 'America/Lima' - interval '3 hours')::date + 60,
      interval '1 day'
    ) AS d
    WHERE rule.days = 0 OR extract(isodow FROM d) < 7
    ORDER BY d
    OFFSET greatest(rule.days, 1) - 1
    LIMIT 1
  )
  FROM order_channel_accounts a
  JOIN order_channels ch ON ch.id = a.channel_id
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN coalesce(a.settings->>'shipByBusinessDays', '') ~ '^[0-9]+$'
        THEN least((a.settings->>'shipByBusinessDays')::int, 30)
      ELSE 1
    END AS days
  ) AS rule
  WHERE a.id = o.channel_account_id
    AND ch.code = 'external'
    AND o.promised_shipping_at IS NULL
    AND o.ordered_at IS NOT NULL
`;

// Tiendas Medusa: una cuenta del canal external con settings.source='medusa'.
// La conexión (URL del backend y clave secreta cifrada) vive en
// integration_endpoints con transport='medusa', así el outbox existente
// alimenta la tienda. Estado del poller y SKUs con stock pendiente por cuenta.
const MEDUSA_CHANNEL_DDL = `
  ALTER TABLE integration_endpoints ADD COLUMN IF NOT EXISTS transport TEXT NOT NULL DEFAULT 'webhook';
  DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'integration_endpoints_transport_check') THEN
      ALTER TABLE integration_endpoints ADD CONSTRAINT integration_endpoints_transport_check
        CHECK (transport IN ('webhook', 'medusa'));
    END IF;
  END
  $$;

  CREATE TABLE IF NOT EXISTS medusa_sync_state (
    channel_account_id BIGINT PRIMARY KEY REFERENCES order_channel_accounts(id) ON DELETE CASCADE,
    updated_cursor TIMESTAMPTZ,
    last_poll_at TIMESTAMPTZ,
    last_sweep_at TIMESTAMPTZ,
    last_success_at TIMESTAMPTZ,
    last_error TEXT,
    last_error_at TIMESTAMPTZ,
    last_stock_push_at TIMESTAMPTZ,
    last_reconcile_at TIMESTAMPTZ,
    stock_error TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  -- Última copia del Tipo de envío a la metadata de los productos de la tienda
  -- (medusa/shipping-type.js). La tienda cobra Lima según ese tipo.
  ALTER TABLE medusa_sync_state ADD COLUMN IF NOT EXISTS last_shipping_type_sync_at TIMESTAMPTZ;
  -- Última lectura de las publicaciones de la tienda (medusa/listings.js).
  ALTER TABLE medusa_sync_state ADD COLUMN IF NOT EXISTS last_listings_sync_at TIMESTAMPTZ;

  CREATE TABLE IF NOT EXISTS medusa_stock_changes (
    channel_account_id BIGINT NOT NULL REFERENCES order_channel_accounts(id) ON DELETE CASCADE,
    product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (channel_account_id, product_id)
  );
`;

// Courier Dinsides por empresa (docs/dinsides-courier.md). La clave de API
// (`dk_live_…` / `dk_test_…`) se guarda cifrada con integration/crypto.js y
// nunca vuelve al navegador. `cuenta` y `districts` son la última lectura de
// GET /v1/cuenta y GET /v1/catalogos/distritos, sin secretos.
const DINSIDES_COURIER_DDL = `
  CREATE TABLE IF NOT EXISTS dinsides_accounts (
    company_id INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
    api_key_encrypted TEXT NOT NULL,
    key_hint TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('test', 'live')),
    brand_alias TEXT NOT NULL,
    brand_name TEXT,
    pickup_alias TEXT NOT NULL,
    default_turno TEXT NOT NULL DEFAULT 'manana' CHECK (default_turno IN ('manana', 'tarde')),
    cuenta JSONB NOT NULL DEFAULT '{}'::jsonb,
    districts JSONB NOT NULL DEFAULT '[]'::jsonb,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    last_status_sync_at TIMESTAMPTZ,
    last_error TEXT,
    last_error_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by TEXT
  );
  CREATE INDEX IF NOT EXISTS orders_dinsides_codigo_idx
    ON orders ((metadata->'dinsides'->>'codigo'))
    WHERE metadata ? 'dinsides';
  -- Envío automático: al entrar un pedido pagado que la convención manda a
  -- Dinsides se crea su envío sin «Marcar listo». Solo para pedidos que llegan
  -- desde auto_create_since (no toca los pendientes que ya había).
  ALTER TABLE dinsides_accounts ADD COLUMN IF NOT EXISTS auto_create BOOLEAN NOT NULL DEFAULT TRUE;
  ALTER TABLE dinsides_accounts ADD COLUMN IF NOT EXISTS auto_create_since TIMESTAMPTZ NOT NULL DEFAULT NOW();
`;

// API de integración de tiendas (v1). Llaves por cuenta de canal, endpoints de
// webhook, outbox de eventos con entregas firmadas e idempotencia del cancel.
// Los trabajos de comprobante (emisión en modo "always" y nota de crédito al
// cancelar) reutilizan order_commands, que ya es la cola de comandos por pedido.
const STORE_INTEGRATION_DDL = `
  CREATE TABLE IF NOT EXISTS integration_keys (
    id BIGSERIAL PRIMARY KEY,
    key_id TEXT NOT NULL UNIQUE,
    channel_account_id BIGINT NOT NULL REFERENCES order_channel_accounts(id) ON DELETE CASCADE,
    env TEXT NOT NULL,
    secret_hash TEXT NOT NULL,
    scopes TEXT[] NOT NULL DEFAULT '{}',
    label TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    CHECK (env IN ('live', 'test')),
    CHECK (key_id ~ '^[a-z0-9]{8,40}$')
  );
  CREATE INDEX IF NOT EXISTS idx_integration_keys_account ON integration_keys(channel_account_id);

  CREATE TABLE IF NOT EXISTS integration_endpoints (
    id BIGSERIAL PRIMARY KEY,
    channel_account_id BIGINT NOT NULL REFERENCES order_channel_accounts(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    secret_encrypted TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    disabled_reason TEXT,
    disabled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (url ~ '^https?://')
  );
  CREATE INDEX IF NOT EXISTS idx_integration_endpoints_account
    ON integration_endpoints(channel_account_id) WHERE active;

  CREATE SEQUENCE IF NOT EXISTS integration_event_sequence;
  CREATE TABLE IF NOT EXISTS integration_events (
    id BIGSERIAL PRIMARY KEY,
    event_id UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    channel_account_id BIGINT NOT NULL REFERENCES order_channel_accounts(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    order_id BIGINT REFERENCES orders(id) ON DELETE SET NULL,
    external_id TEXT,
    sequence BIGINT NOT NULL DEFAULT nextval('integration_event_sequence'),
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_integration_events_account ON integration_events(channel_account_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_integration_events_order ON integration_events(order_id, id DESC);

  CREATE TABLE IF NOT EXISTS integration_deliveries (
    id BIGSERIAL PRIMARY KEY,
    event_id BIGINT NOT NULL REFERENCES integration_events(id) ON DELETE CASCADE,
    endpoint_id BIGINT NOT NULL REFERENCES integration_endpoints(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    locked_until TIMESTAMPTZ,
    last_status_code INTEGER,
    last_error TEXT,
    delivered_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (event_id, endpoint_id),
    CHECK (status IN ('pending', 'delivered', 'failed', 'disabled'))
  );
  CREATE INDEX IF NOT EXISTS idx_integration_deliveries_due
    ON integration_deliveries(next_attempt_at, id) WHERE status = 'pending';

  CREATE TABLE IF NOT EXISTS integration_idempotency (
    id BIGSERIAL PRIMARY KEY,
    channel_account_id BIGINT NOT NULL REFERENCES order_channel_accounts(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'in_progress',
    response_status INTEGER,
    response JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (channel_account_id, key),
    CHECK (status IN ('in_progress', 'completed'))
  );

  -- Último estado publicado de cada comprobante de un pedido de integración:
  -- el reconciliador solo emite document.* cuando cambia.
  CREATE TABLE IF NOT EXISTS integration_document_state (
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    document_key TEXT NOT NULL,
    status TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (order_id, document_key)
  );

  CREATE TABLE IF NOT EXISTS integration_document_checks (
    order_id BIGINT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- Productos cuyo disponible cambió; el worker los agrupa en ráfagas antes
  -- de publicar inventory.updated.
  CREATE TABLE IF NOT EXISTS integration_inventory_changes (
    product_id BIGINT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
    first_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  ALTER TABLE order_commands ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  ALTER TABLE order_commands ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
  ALTER TABLE order_commands ADD COLUMN IF NOT EXISTS last_error TEXT;
  ALTER TABLE order_commands ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  CREATE INDEX IF NOT EXISTS idx_order_commands_due
    ON order_commands(command_type, next_attempt_at) WHERE status IN ('pending', 'processing');

  CREATE OR REPLACE FUNCTION integration_account_enabled(p_account BIGINT) RETURNS BOOLEAN AS $$
    SELECT EXISTS (
      SELECT 1 FROM order_channel_accounts a
      WHERE a.id = p_account AND a.active AND a.settings->>'integration' = 'true'
    );
  $$ LANGUAGE sql STABLE;

  CREATE OR REPLACE FUNCTION integration_emit_event(
    p_account BIGINT, p_type TEXT, p_order BIGINT, p_external TEXT, p_payload JSONB
  ) RETURNS BIGINT AS $$
  DECLARE
    v_id BIGINT;
  BEGIN
    INSERT INTO integration_events (channel_account_id, type, order_id, external_id, payload)
    VALUES (p_account, p_type, p_order, p_external, coalesce(p_payload, '{}'::jsonb))
    RETURNING id INTO v_id;
    INSERT INTO integration_deliveries (event_id, endpoint_id)
    SELECT v_id, e.id FROM integration_endpoints e
    WHERE e.channel_account_id = p_account AND e.active;
    RETURN v_id;
  END
  $$ LANGUAGE plpgsql;

  -- Outbox de pedidos: solo cuentas con settings.integration=true. Los
  -- document.* los publica el reconciliador de comprobantes (necesita el id y
  -- número del comprobante, que no vive en orders).
  CREATE OR REPLACE FUNCTION integration_orders_events() RETURNS trigger AS $$
  DECLARE
    v_type TEXT;
    v_payload JSONB;
    v_was_cancelled BOOLEAN;
    v_is_cancelled BOOLEAN;
    v_old_rank INT;
    v_new_rank INT;
    v_rank INT;
  BEGIN
    IF NOT integration_account_enabled(NEW.channel_account_id) THEN
      RETURN NULL;
    END IF;
    v_payload := jsonb_build_object('orderNumber', NEW.external_order_number);
    IF TG_OP = 'INSERT' THEN
      PERFORM integration_emit_event(NEW.channel_account_id, 'order.received', NEW.id, NEW.external_order_id, v_payload);
      RETURN NULL;
    END IF;
    v_was_cancelled := OLD.order_status = 'cancelled' OR OLD.fulfillment_status = 'cancelled';
    v_is_cancelled := NEW.order_status = 'cancelled' OR NEW.fulfillment_status = 'cancelled';
    IF v_is_cancelled AND NOT v_was_cancelled THEN
      v_type := 'order.cancelled';
    ELSIF NOT v_is_cancelled AND NEW.fulfillment_status IS DISTINCT FROM OLD.fulfillment_status THEN
      -- Avance monótono: si la Bandeja salta pasos, se publican los intermedios en orden.
      v_old_rank := CASE OLD.fulfillment_status
        WHEN 'pending' THEN 0 WHEN 'preparing' THEN 1 WHEN 'ready_to_ship' THEN 2
        WHEN 'shipped' THEN 3 WHEN 'delivered' THEN 4 ELSE NULL END;
      v_new_rank := CASE NEW.fulfillment_status
        WHEN 'pending' THEN 0 WHEN 'preparing' THEN 1 WHEN 'ready_to_ship' THEN 2
        WHEN 'shipped' THEN 3 WHEN 'delivered' THEN 4 ELSE NULL END;
      IF v_old_rank IS NOT NULL AND v_new_rank IS NOT NULL AND v_new_rank > v_old_rank THEN
        FOR v_rank IN (v_old_rank + 1)..v_new_rank LOOP
          v_type := (ARRAY['order.confirmed', 'order.ready', 'order.shipped', 'order.delivered'])[v_rank];
          IF v_type = 'order.shipped' THEN
            IF coalesce(NEW.shipping->>'type', '') = 'recojo' THEN
              CONTINUE;
            END IF;
            PERFORM integration_emit_event(NEW.channel_account_id, v_type, NEW.id, NEW.external_order_id,
              v_payload || jsonb_build_object(
                'carrier', NEW.metadata->'storeFulfillment'->'carrier',
                'trackingNumber', NEW.metadata->'storeFulfillment'->'trackingNumber',
                'trackingUrl', NEW.metadata->'storeFulfillment'->'trackingUrl'
              ));
          ELSE
            PERFORM integration_emit_event(NEW.channel_account_id, v_type, NEW.id, NEW.external_order_id, v_payload);
          END IF;
        END LOOP;
      END IF;
      RETURN NULL;
    END IF;
    IF v_type IS NOT NULL THEN
      PERFORM integration_emit_event(NEW.channel_account_id, v_type, NEW.id, NEW.external_order_id, v_payload);
    END IF;
    RETURN NULL;
  END
  $$ LANGUAGE plpgsql;
  DROP TRIGGER IF EXISTS trg_integration_orders_events ON orders;
  CREATE TRIGGER trg_integration_orders_events
    AFTER INSERT OR UPDATE OF order_status, fulfillment_status ON orders
    FOR EACH ROW EXECUTE FUNCTION integration_orders_events();

  CREATE OR REPLACE FUNCTION integration_inventory_changed() RETURNS trigger AS $$
  BEGIN
    IF TG_OP = 'UPDATE' AND (
      NEW.quantity_on_hand - NEW.quantity_reserved - coalesce(NEW.quantity_pending_return, 0)
    ) IS NOT DISTINCT FROM (
      OLD.quantity_on_hand - OLD.quantity_reserved - coalesce(OLD.quantity_pending_return, 0)
    ) THEN
      RETURN NULL;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM order_channel_accounts a
      WHERE a.active AND a.settings->>'integration' = 'true'
    ) THEN
      RETURN NULL;
    END IF;
    INSERT INTO integration_inventory_changes (product_id) VALUES (NEW.product_id)
    ON CONFLICT (product_id) DO UPDATE SET changed_at = NOW();
    RETURN NULL;
  END
  $$ LANGUAGE plpgsql;
  DROP TRIGGER IF EXISTS trg_integration_inventory_changed ON product_inventory;
  CREATE TRIGGER trg_integration_inventory_changed
    AFTER INSERT OR UPDATE ON product_inventory
    FOR EACH ROW EXECUTE FUNCTION integration_inventory_changed();
`;

// Historial SUNAT inmutable. sunat_document_xml fija el único XML firmado de
// cada número en producción; sunat_emission_attempts guarda cada envío,
// consulta o bloqueo. Ninguna de las dos admite UPDATE ni DELETE.
const SUNAT_LEDGER_DDL = `
  CREATE TABLE IF NOT EXISTS sunat_document_xml (
    id SERIAL PRIMARY KEY,
    ruc TEXT NOT NULL,
    tipo_documento TEXT NOT NULL,
    serie TEXT NOT NULL,
    correlativo INTEGER NOT NULL,
    document_table TEXT NOT NULL,
    document_id INTEGER NOT NULL,
    xml_sha256 TEXT NOT NULL,
    xml_path TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (ruc, tipo_documento, serie, correlativo)
  );
  CREATE TABLE IF NOT EXISTS sunat_emission_attempts (
    id SERIAL PRIMARY KEY,
    ambiente TEXT NOT NULL,
    ruc TEXT NOT NULL,
    tipo_documento TEXT NOT NULL,
    serie TEXT NOT NULL,
    correlativo INTEGER NOT NULL,
    document_table TEXT NOT NULL,
    document_id INTEGER NOT NULL,
    reference TEXT,
    kind TEXT NOT NULL,
    outcome TEXT NOT NULL,
    response_code TEXT,
    response_message TEXT,
    xml_sha256 TEXT,
    cdr_path TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_sunat_attempts_document ON sunat_emission_attempts(document_table, document_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_sunat_attempts_number ON sunat_emission_attempts(ruc, tipo_documento, serie, correlativo);
  CREATE INDEX IF NOT EXISTS idx_sunat_attempts_reference ON sunat_emission_attempts(ruc, tipo_documento, reference);

  CREATE OR REPLACE FUNCTION sunat_ledger_immutable() RETURNS trigger AS $$
  BEGIN
    RAISE EXCEPTION 'El historial SUNAT (%) es inmutable', TG_TABLE_NAME;
  END
  $$ LANGUAGE plpgsql;
  DROP TRIGGER IF EXISTS trg_sunat_document_xml_immutable ON sunat_document_xml;
  CREATE TRIGGER trg_sunat_document_xml_immutable BEFORE UPDATE OR DELETE ON sunat_document_xml
    FOR EACH ROW EXECUTE FUNCTION sunat_ledger_immutable();
  DROP TRIGGER IF EXISTS trg_sunat_attempts_immutable ON sunat_emission_attempts;
  CREATE TRIGGER trg_sunat_attempts_immutable BEFORE UPDATE OR DELETE ON sunat_emission_attempts
    FOR EACH ROW EXECUTE FUNCTION sunat_ledger_immutable();

  -- Precios registrados en la venta. La comisión y el precio por mayor del
  -- Producto se copian a la línea cuando se enlaza; cambiar el catálogo después
  -- solo afecta a las líneas que se enlacen desde entonces. El % del vendedor se
  -- copia al Pedido por la misma razón.
  ALTER TABLE order_items ADD COLUMN IF NOT EXISTS wholesale_price NUMERIC(14,2);
  ALTER TABLE order_items ADD COLUMN IF NOT EXISTS commission_overridden BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE order_items ADD COLUMN IF NOT EXISTS pricing_snapshot_at TIMESTAMPTZ;
  ALTER TABLE orders ADD COLUMN IF NOT EXISTS salesperson_commission_percent NUMERIC(5,2);

  -- Una sola vez por línea (pricing_snapshot_at): las líneas enlazadas antes de
  -- esta copia toman el valor que el catálogo tiene hoy, porque el anterior no se
  -- guardó. Una comisión ya escrita en la línea fue una corrección manual.
  UPDATE order_items oi SET
    commission_overridden = (oi.commission_amount IS NOT NULL),
    commission_amount = coalesce(oi.commission_amount, p.commission_amount),
    wholesale_price = coalesce(oi.wholesale_price, p.wholesale_price),
    pricing_snapshot_at = now()
  FROM products p
  WHERE p.id = oi.product_id AND oi.pricing_snapshot_at IS NULL;

  CREATE OR REPLACE FUNCTION order_items_pricing_snapshot() RETURNS trigger AS $$
  DECLARE
    product RECORD;
  BEGIN
    IF NEW.product_id IS NULL THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND OLD.product_id IS NOT DISTINCT FROM NEW.product_id THEN RETURN NEW; END IF;
    SELECT commission_amount, wholesale_price INTO product FROM products WHERE id = NEW.product_id;
    IF NOT FOUND THEN RETURN NEW; END IF;
    IF TG_OP = 'INSERT' AND NEW.commission_amount IS NOT NULL THEN
      NEW.commission_overridden := TRUE;
    ELSIF NOT NEW.commission_overridden THEN
      NEW.commission_amount := product.commission_amount;
    END IF;
    NEW.wholesale_price := product.wholesale_price;
    NEW.pricing_snapshot_at := now();
    RETURN NEW;
  END
  $$ LANGUAGE plpgsql;
  DROP TRIGGER IF EXISTS trg_order_items_pricing_snapshot ON order_items;
  CREATE TRIGGER trg_order_items_pricing_snapshot BEFORE INSERT OR UPDATE OF product_id ON order_items
    FOR EACH ROW EXECUTE FUNCTION order_items_pricing_snapshot();

  CREATE OR REPLACE FUNCTION orders_salesperson_commission_snapshot() RETURNS trigger AS $$
  BEGIN
    IF NEW.created_by IS NULL THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND OLD.created_by IS NOT DISTINCT FROM NEW.created_by
      AND NEW.salesperson_commission_percent IS NOT NULL THEN
      RETURN NEW;
    END IF;
    BEGIN
      SELECT coalesce(u.commission_percent, 0) INTO NEW.salesperson_commission_percent
      FROM "user" u WHERE u.id = NEW.created_by;
    EXCEPTION WHEN undefined_table OR undefined_column THEN NULL;
    END;
    RETURN NEW;
  END
  $$ LANGUAGE plpgsql;
  DROP TRIGGER IF EXISTS trg_orders_salesperson_commission_snapshot ON orders;
  CREATE TRIGGER trg_orders_salesperson_commission_snapshot BEFORE INSERT OR UPDATE OF created_by ON orders
    FOR EACH ROW EXECUTE FUNCTION orders_salesperson_commission_snapshot();
`;
