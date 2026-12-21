-- Demandes commerciales Signature Art Gallery
-- À exécuter une seule fois dans Neon, branche Preview, base neondb, schéma public.

CREATE TABLE IF NOT EXISTS sales_requests (
  id UUID PRIMARY KEY,
  request_type TEXT NOT NULL CHECK (request_type IN ('commande', 'offre')),
  artwork_id TEXT NOT NULL,
  exhibition_slug TEXT NOT NULL,
  artwork_title TEXT NOT NULL DEFAULT '',
  artist_name TEXT NOT NULL DEFAULT '',
  artwork_price_info TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  customer_email TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  delivery_address TEXT NOT NULL DEFAULT '',
  proposed_price NUMERIC(14,2),
  proposed_currency TEXT NOT NULL DEFAULT '',
  customer_message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'nouvelle'
    CHECK (status IN ('nouvelle', 'en_cours', 'acceptee', 'refusee', 'terminee')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_sales_request_offer CHECK (
    (request_type = 'offre' AND proposed_price IS NOT NULL AND proposed_price > 0
      AND proposed_currency IN ('TRY', 'USD', 'EUR'))
    OR
    (request_type = 'commande' AND proposed_price IS NULL AND proposed_currency = '')
  )
);

CREATE INDEX IF NOT EXISTS idx_sales_requests_status_created
  ON sales_requests (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sales_requests_artwork_created
  ON sales_requests (artwork_id, created_at DESC);
