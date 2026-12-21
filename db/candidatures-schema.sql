-- Schéma Neon PostgreSQL — Candidatures d'artistes (Signature Art Gallery)
-- Distingue les contraintes SQL déclaratives et les contrôles applicatifs dans la transaction.
-- Frais calculés exclusivement côté serveur : 2 500 TL (1 à 3 œuvres), 4 800 TL (4 à 6 œuvres).
-- Statuts de paiement : 'a_verifier' (initial), 'paye', 'non_paye'.

CREATE TABLE IF NOT EXISTS candidatures (
  id TEXT PRIMARY KEY,
  draft_token_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted')),
  lang TEXT NOT NULL DEFAULT 'fr' CHECK (lang IN ('fr', 'tr')),
  full_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  instagram TEXT NOT NULL DEFAULT '',
  portfolio_url TEXT NOT NULL DEFAULT '',
  cv_narrative TEXT NOT NULL DEFAULT '',
  manifesto TEXT NOT NULL DEFAULT '',
  portfolio_blob_pathname TEXT,
  portfolio_mime_type TEXT,
  portfolio_size_bytes INTEGER CHECK (portfolio_size_bytes IS NULL OR portfolio_size_bytes > 0),
  artworks_count INTEGER NOT NULL DEFAULT 0 CHECK (artworks_count >= 0 AND artworks_count <= 6),
  fee_tl INTEGER NOT NULL DEFAULT 0 CHECK (fee_tl >= 0),
  payment_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  payment_status TEXT NOT NULL DEFAULT 'a_verifier' CHECK (payment_status IN ('a_verifier', 'paye', 'non_paye')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_at TIMESTAMPTZ,
  payment_confirmed_at TIMESTAMPTZ,
  catalogue_published_at TIMESTAMPTZ,
  notification_status TEXT NOT NULL DEFAULT 'pending' CHECK (notification_status IN ('pending', 'sent', 'failed', 'not_configured')),
  notification_error TEXT NOT NULL DEFAULT '',
  notification_sent_at TIMESTAMPTZ,
  CONSTRAINT chk_candidatures_fee_matches_count CHECK (
    (artworks_count = 0 AND fee_tl = 0)
    OR (artworks_count BETWEEN 1 AND 3 AND fee_tl = 2500)
    OR (artworks_count BETWEEN 4 AND 6 AND fee_tl = 4800)
  )
);

CREATE TABLE IF NOT EXISTS candidature_artworks (
  id TEXT PRIMARY KEY,
  candidature_id TEXT NOT NULL REFERENCES candidatures(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 1 AND position <= 6),
  title TEXT NOT NULL DEFAULT '',
  dimensions TEXT NOT NULL DEFAULT '',
  technique TEXT NOT NULL DEFAULT '',
  year TEXT NOT NULL DEFAULT '',
  price TEXT NOT NULL DEFAULT '',
  image_blob_pathname TEXT,
  image_mime_type TEXT,
  image_size_bytes INTEGER CHECK (image_size_bytes IS NULL OR image_size_bytes > 0),
  title_tr TEXT NOT NULL DEFAULT '',
  desc_fr TEXT NOT NULL DEFAULT '',
  desc_tr TEXT NOT NULL DEFAULT '',
  shape TEXT NOT NULL DEFAULT 'rectangulaire' CHECK (shape IN ('rectangulaire', 'ronde')),
  height_cm NUMERIC(10,2),
  width_cm NUMERIC(10,2),
  diameter_cm NUMERIC(10,2),
  technique_tr TEXT NOT NULL DEFAULT '',
  catalogue_artwork_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (candidature_id, position)
);

CREATE TABLE IF NOT EXISTS candidature_blob_retry_queue (
  pathname TEXT PRIMARY KEY,
  candidature_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'quarantine', 'exhausted')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_until TIMESTAMPTZ,
  lock_token TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  last_error TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_candidatures_status_created
  ON candidatures (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_candidatures_payment_status
  ON candidatures (payment_status);

CREATE INDEX IF NOT EXISTS idx_candidature_artworks_candidature
  ON candidature_artworks (candidature_id, position);

CREATE UNIQUE INDEX IF NOT EXISTS idx_candidature_artworks_catalogue_id
  ON candidature_artworks (catalogue_artwork_id) WHERE catalogue_artwork_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_candidatures_notification_status
  ON candidatures (notification_status);

CREATE INDEX IF NOT EXISTS idx_blob_retry_queue_claimable
  ON candidature_blob_retry_queue (status, next_retry_at, locked_until);
