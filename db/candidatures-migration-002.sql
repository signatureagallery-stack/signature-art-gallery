-- Migration 002 — œuvres de candidature alignées sur la fiche œuvre + validation de participation.
-- À exécuter sur Neon Production AVANT d'activer le nouveau flux.
-- Les anciennes candidatures restent compatibles : les nouveaux champs ont des valeurs par défaut.

ALTER TABLE candidature_artworks
  ADD COLUMN IF NOT EXISTS title_tr TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS desc_fr TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS desc_tr TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS shape TEXT NOT NULL DEFAULT 'rectangulaire',
  ADD COLUMN IF NOT EXISTS height_cm NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS width_cm NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS diameter_cm NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS technique_tr TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS catalogue_artwork_id TEXT;

ALTER TABLE candidatures
  ADD COLUMN IF NOT EXISTS payment_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS catalogue_published_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS notification_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS notification_error TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS notification_sent_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'candidature_artworks'::regclass
      AND conname = 'chk_candidature_artworks_shape'
  ) THEN
    ALTER TABLE candidature_artworks
      ADD CONSTRAINT chk_candidature_artworks_shape
      CHECK (shape IN ('rectangulaire', 'ronde'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'candidatures'::regclass
      AND conname = 'chk_candidatures_notification_status'
  ) THEN
    ALTER TABLE candidatures
      ADD CONSTRAINT chk_candidatures_notification_status
      CHECK (notification_status IN ('pending', 'sent', 'failed', 'not_configured'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_candidature_artworks_catalogue_id
  ON candidature_artworks (catalogue_artwork_id)
  WHERE catalogue_artwork_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_candidatures_notification_status
  ON candidatures (notification_status);
