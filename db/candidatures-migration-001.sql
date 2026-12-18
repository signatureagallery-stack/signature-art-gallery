-- Migration séparée 001 : mise à jour d'une base Neon existante ayant déjà reçu une
-- première version du schéma (CREATE TABLE IF NOT EXISTS ne modifie pas les tables existantes).
-- À exécuter manuellement sur la base cible après sauvegarde.

ALTER TABLE candidatures
  ADD COLUMN IF NOT EXISTS draft_token_hash TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS lang TEXT NOT NULL DEFAULT 'fr',
  ADD COLUMN IF NOT EXISTS full_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS email TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS instagram TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS portfolio_url TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS cv_narrative TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS manifesto TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS portfolio_blob_pathname TEXT,
  ADD COLUMN IF NOT EXISTS portfolio_mime_type TEXT,
  ADD COLUMN IF NOT EXISTS portfolio_size_bytes INTEGER,
  ADD COLUMN IF NOT EXISTS artworks_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fee_tl INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'a_verifier',
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;

ALTER TABLE candidature_artworks
  ADD COLUMN IF NOT EXISTS id TEXT,
  ADD COLUMN IF NOT EXISTS candidature_id TEXT,
  ADD COLUMN IF NOT EXISTS position INTEGER,
  ADD COLUMN IF NOT EXISTS title TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS dimensions TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS technique TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS year TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS price TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS image_blob_pathname TEXT,
  ADD COLUMN IF NOT EXISTS image_mime_type TEXT,
  ADD COLUMN IF NOT EXISTS image_size_bytes INTEGER,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE candidature_blob_retry_queue
  ADD COLUMN IF NOT EXISTS pathname TEXT,
  ADD COLUMN IF NOT EXISTS candidature_id TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lock_token TEXT,
  ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_error TEXT NOT NULL DEFAULT '';

-- Met à jour uniquement l'ancienne contrainte CHECK portant sur le statut.
-- Les autres CHECK (notamment retry_count ou toute contrainte métier) sont conservées.
DO $$
DECLARE
  c_name text;
  c_definition text;
BEGIN
  FOR c_name, c_definition IN
    SELECT con.conname, pg_get_constraintdef(con.oid)
    FROM pg_constraint con
    WHERE con.conrelid = 'candidature_blob_retry_queue'::regclass
      AND con.contype = 'c'
  LOOP
    IF c_definition ~* '\\mstatus\\M'
       AND c_definition ~* 'pending'
       AND c_definition ~* 'processing'
       AND c_definition ~* 'exhausted'
       AND c_definition !~* 'quarantine' THEN
      EXECUTE format(
        'ALTER TABLE candidature_blob_retry_queue DROP CONSTRAINT IF EXISTS %I',
        c_name
      );
    END IF;
  END LOOP;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'candidature_blob_retry_queue'::regclass
      AND conname = 'chk_blob_retry_queue_status'
  ) THEN
    ALTER TABLE candidature_blob_retry_queue
      ADD CONSTRAINT chk_blob_retry_queue_status
      CHECK (status IN ('pending', 'processing', 'quarantine', 'exhausted'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'candidature_blob_retry_queue'::regclass
      AND conname = 'chk_blob_retry_queue_retry_count'
  ) THEN
    ALTER TABLE candidature_blob_retry_queue
      ADD CONSTRAINT chk_blob_retry_queue_retry_count
      CHECK (retry_count >= 0);
  END IF;
END $$;

-- Vérifie / ajoute la contrainte de cohérence compteurs/frais sur candidatures
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'candidatures'::regclass
      AND conname = 'chk_candidatures_fee_matches_count'
  ) THEN
    ALTER TABLE candidatures
      ADD CONSTRAINT chk_candidatures_fee_matches_count CHECK (
        (artworks_count = 0 AND fee_tl = 0)
        OR (artworks_count BETWEEN 1 AND 3 AND fee_tl = 2500)
        OR (artworks_count BETWEEN 4 AND 6 AND fee_tl = 4800)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_candidatures_status_created
  ON candidatures (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_candidatures_payment_status
  ON candidatures (payment_status);

CREATE INDEX IF NOT EXISTS idx_candidature_artworks_candidature
  ON candidature_artworks (candidature_id, position);

CREATE INDEX IF NOT EXISTS idx_blob_retry_queue_claimable
  ON candidature_blob_retry_queue (status, next_retry_at, locked_until);
