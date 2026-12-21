// api/_db-candidatures.js — Helper Neon PostgreSQL pour les candidatures
// Architecture Vercel Serverless classique (CommonJS).
// Cycle de vie par requête : création, utilisation et fermeture (pool.end()) du pool
// dans la même exécution, avec pool.connect() dans le try, libération conditionnelle
// du client et fermeture garantie dans finally.
const crypto = require('crypto');
const { Pool } = require('@neondatabase/serverless');

const MAX_BLOB_RETRY_ATTEMPTS = 6;
const LOCK_LEASE_SECONDS = 120;

const SAFE_ERROR_CODES = Object.freeze({
  BLOB_DELETE_FAILED: 'ERR_BLOB_DELETE_FAILED',
  BLOB_RETRY_UNAVAILABLE: 'ERR_BLOB_RETRY_UNAVAILABLE',
  BLOB_LOCK_LOST: 'ERR_BLOB_LOCK_LOST',
  BLOB_PATH_INVALID: 'ERR_BLOB_PATH_INVALID',
  BLOB_CONFIG_MISSING: 'ERR_BLOB_CONFIG_MISSING',
  DB_OPERATION_FAILED: 'ERR_DB_OPERATION_FAILED',
});

function getDatabaseUrl() {
  const url = process.env.DATABASE_URL;
  if (!url || typeof url !== 'string' || !url.trim()) {
    throw new Error('Configuration DATABASE_URL manquante.');
  }
  return url.trim();
}

function createRequestPool() {
  const connectionString = getDatabaseUrl();
  return new Pool({
    connectionString,
    ssl: { rejectUnauthorized: true },
    max: 1,
    connectionTimeoutMillis: 10000,
  });
}

function computeServerFeeTl(artworksCount) {
  if (!Number.isInteger(artworksCount) || artworksCount < 1 || artworksCount > 6) {
    throw new Error('Le nombre d’œuvres doit être compris entre 1 et 6.');
  }
  return artworksCount <= 3 ? 2500 : 4800;
}

function generateDraftToken() {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashDraftToken(rawToken);
  return { rawToken, tokenHash };
}

function hashDraftToken(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return '';
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function verifyDraftToken(rawToken, expectedHash) {
  if (!rawToken || typeof rawToken !== 'string' || !expectedHash || typeof expectedHash !== 'string') {
    return false;
  }
  const actualHash = hashDraftToken(rawToken);
  const a = Buffer.from(actualHash, 'utf8');
  const b = Buffer.from(expectedHash, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Exécute une transaction atomique BEGIN/COMMIT/ROLLBACK sur un pool éphémère.
 */
async function runInTransaction(fn) {
  const pool = createRequestPool();
  let client = null;
  let txStarted = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    txStarted = true;
    const result = await fn(client);
    await client.query('COMMIT');
    txStarted = false;
    return result;
  } catch (err) {
    if (client && txStarted) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Préserve l'erreur d'origine si le ROLLBACK échoue
      }
    }
    throw err;
  } finally {
    if (client) {
      try {
        client.release();
      } catch {
        // Ignore les erreurs de release
      }
    }
    try {
      await pool.end();
    } catch {
      // Ignore les erreurs de fermeture de pool
    }
  }
}

/**
 * Exécute une requête paramétrée avec création et fermeture du pool dans la même exécution.
 */
async function queryDb(text, params = []) {
  const pool = createRequestPool();
  try {
    return await pool.query(text, params);
  } finally {
    try {
      await pool.end();
    } catch {
      // Ignore les erreurs de fermeture de pool
    }
  }
}

/**
 * Formate un message d'erreur générique contrôlé (code + libellé sûr),
 * sans jamais enregistrer err.message brut, token, mot de passe ou URL/secret.
 */
function formatControlledError(errorCode, fallbackLabel) {
  const code =
    errorCode && Object.values(SAFE_ERROR_CODES).includes(errorCode)
      ? errorCode
      : SAFE_ERROR_CODES.BLOB_DELETE_FAILED;
  const label = typeof fallbackLabel === 'string' && fallbackLabel.trim()
    ? fallbackLabel.trim().slice(0, 120)
    : 'Opération interrompue';
  return `${code}: ${label}`;
}

/**
 * Délai progressif (exponentiel borné) en secondes selon le nombre de tentatives.
 */
function computeBackoffSeconds(nextAttemptNumber) {
  const exp = Math.max(0, Number(nextAttemptNumber) - 1);
  return Math.min(3600, 30 * Math.pow(2, exp));
}

/**
 * Enregistre une entrée en file de reprise persistée dans Neon.
 * - N'altère jamais une entrée en statut 'quarantine'.
 * - Préserve lock_token, locked_until et le statut 'processing' si un verrou est actif.
 * - N'augmente pas artificiellement retry_count lors d'une ré-insertion.
 */
async function enqueueBlobRetry(pathname, candidatureId, errorCode = SAFE_ERROR_CODES.BLOB_DELETE_FAILED) {
  const safeError = formatControlledError(errorCode, 'Échec de suppression du blob privé');
  await queryDb(
    `INSERT INTO candidature_blob_retry_queue (
       pathname, candidature_id, status, retry_count, next_retry_at, locked_until, lock_token, last_error, updated_at
     )
     VALUES ($1, $2, 'pending', 0, NOW() + interval '30 seconds', NULL, NULL, $3, NOW())
     ON CONFLICT (pathname) DO UPDATE
     SET candidature_id = EXCLUDED.candidature_id,
         status = CASE
           WHEN candidature_blob_retry_queue.status = 'processing'
                AND candidature_blob_retry_queue.locked_until IS NOT NULL
                AND candidature_blob_retry_queue.locked_until > NOW() THEN 'processing'
           WHEN candidature_blob_retry_queue.retry_count >= $4 THEN 'exhausted'
           ELSE 'pending'
         END,
         next_retry_at = CASE
           WHEN candidature_blob_retry_queue.status = 'processing'
                AND candidature_blob_retry_queue.locked_until IS NOT NULL
                AND candidature_blob_retry_queue.locked_until > NOW()
             THEN candidature_blob_retry_queue.next_retry_at
           ELSE GREATEST(candidature_blob_retry_queue.next_retry_at, NOW() + interval '30 seconds')
         END,
         locked_until = CASE
           WHEN candidature_blob_retry_queue.status = 'processing'
                AND candidature_blob_retry_queue.locked_until IS NOT NULL
                AND candidature_blob_retry_queue.locked_until > NOW()
             THEN candidature_blob_retry_queue.locked_until
           ELSE NULL
         END,
         lock_token = CASE
           WHEN candidature_blob_retry_queue.status = 'processing'
                AND candidature_blob_retry_queue.locked_until IS NOT NULL
                AND candidature_blob_retry_queue.locked_until > NOW()
             THEN candidature_blob_retry_queue.lock_token
           ELSE NULL
         END,
         last_error = $3,
         updated_at = NOW()
     WHERE candidature_blob_retry_queue.status <> 'quarantine'`,
    [pathname, candidatureId, safeError, MAX_BLOB_RETRY_ATTEMPTS]
  );
}

/**
 * Réserve atomiquement un lot de tâches éligibles via FOR UPDATE SKIP LOCKED
 * (LIMIT $2 placé avant FOR UPDATE SKIP LOCKED) dans une transaction, avec verrou
 * expirant et un lock_token unique par entrée.
 */
async function claimBlobRetryBatch(limit = 20, leaseSeconds = LOCK_LEASE_SECONDS) {
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const safeLease = Math.min(Math.max(Number(leaseSeconds) || LOCK_LEASE_SECONDS, 15), 900);

  return runInTransaction(async (client) => {
    const selected = await client.query(
      `SELECT pathname, candidature_id, retry_count
       FROM candidature_blob_retry_queue
       WHERE retry_count < $1
         AND (
           (status = 'pending' AND next_retry_at <= NOW())
           OR (status = 'processing' AND locked_until IS NOT NULL AND locked_until <= NOW())
         )
       ORDER BY next_retry_at ASC, created_at ASC
       LIMIT $2
       FOR UPDATE SKIP LOCKED`,
      [MAX_BLOB_RETRY_ATTEMPTS, safeLimit]
    );

    const rows = selected.rows || [];
    if (rows.length === 0) return [];

    const claimed = [];
    for (const row of rows) {
      const lockToken = crypto.randomUUID();
      const updated = await client.query(
        `UPDATE candidature_blob_retry_queue
         SET status = 'processing',
             locked_until = NOW() + ($1::integer * interval '1 second'),
             lock_token = $2,
             updated_at = NOW()
         WHERE pathname = $3
         RETURNING pathname, candidature_id, retry_count, lock_token`,
        [safeLease, lockToken, row.pathname]
      );
      if (updated.rows && updated.rows[0]) {
        claimed.push(updated.rows[0]);
      }
    }

    return claimed;
  });
}

/**
 * Vérifie que le worker détient toujours le verrou actif (pathname + lock_token +
 * status = 'processing' + locked_until > NOW()) et renouvelle le bail si nécessaire.
 */
async function verifyAndRenewBlobRetryLock(pathname, lockToken, leaseSeconds = LOCK_LEASE_SECONDS) {
  if (!pathname || !lockToken) return false;
  const safeLease = Math.min(Math.max(Number(leaseSeconds) || LOCK_LEASE_SECONDS, 15), 900);
  const res = await queryDb(
    `UPDATE candidature_blob_retry_queue
     SET locked_until = NOW() + ($3::integer * interval '1 second'),
         updated_at = NOW()
     WHERE pathname = $1
       AND lock_token = $2
       AND status = 'processing'
       AND locked_until IS NOT NULL
       AND locked_until > NOW()
     RETURNING pathname`,
    [pathname, lockToken, safeLease]
  );
  return Boolean(res.rows && res.rows.length > 0);
}

/**
 * Place une entrée en quarantaine / vérification manuelle uniquement si pathname
 * et lock_token correspondent à la réservation en cours.
 */
async function quarantineBlobRetryWithLock(
  pathname,
  lockToken,
  errorCode = SAFE_ERROR_CODES.BLOB_RETRY_UNAVAILABLE
) {
  if (!pathname || !lockToken) return false;
  const safeError = formatControlledError(
    errorCode,
    'Candidature absente : quarantaine pour vérification manuelle'
  );
  const res = await queryDb(
    `UPDATE candidature_blob_retry_queue
     SET status = 'quarantine',
         locked_until = NULL,
         lock_token = NULL,
         last_error = $3,
         updated_at = NOW()
     WHERE pathname = $1
       AND lock_token = $2
       AND status = 'processing'
     RETURNING pathname`,
    [pathname, lockToken, safeError]
  );
  return Boolean(res.rows && res.rows.length > 0);
}

/**
 * Marque une tentative échouée en incrémentant retry_count une seule fois dans
 * PostgreSQL et en dérivant statut et délai de reprise atomiquement.
 */
async function recordBlobRetryFailureWithLock(
  pathname,
  lockToken,
  _ignoredCurrentRetryCount,
  errorCode = SAFE_ERROR_CODES.BLOB_DELETE_FAILED
) {
  if (!pathname || !lockToken) return false;
  const safeError = formatControlledError(errorCode, 'Nouvelle tentative de suppression requise');

  const res = await queryDb(
    `WITH bumped AS (
       UPDATE candidature_blob_retry_queue
       SET retry_count = candidature_blob_retry_queue.retry_count + 1,
           updated_at = NOW()
       WHERE pathname = $1
         AND lock_token = $2
         AND status = 'processing'
       RETURNING pathname, retry_count
     )
     UPDATE candidature_blob_retry_queue AS q
     SET status = CASE
           WHEN bumped.retry_count >= $3 THEN 'exhausted'
           ELSE 'pending'
         END,
         next_retry_at = NOW() + (
           LEAST(3600, 30 * POWER(2, GREATEST(0, bumped.retry_count - 1)))::integer * interval '1 second'
         ),
         locked_until = NULL,
         lock_token = NULL,
         last_error = $4,
         updated_at = NOW()
     FROM bumped
     WHERE q.pathname = bumped.pathname
       AND q.lock_token = $2
       AND q.status = 'processing'
     RETURNING q.pathname`,
    [pathname, lockToken, MAX_BLOB_RETRY_ATTEMPTS, safeError]
  );
  return Boolean(res.rows && res.rows.length > 0);
}

/**
 * Retire une entrée de la file UNIQUEMENT après suppression confirmée et si
 * pathname + lock_token correspondent à la réservation en cours.
 */
async function dequeueBlobRetryWithLock(pathname, lockToken) {
  if (!pathname || !lockToken) return false;
  const res = await queryDb(
    `DELETE FROM candidature_blob_retry_queue
     WHERE pathname = $1
       AND lock_token = $2
       AND status = 'processing'
     RETURNING pathname`,
    [pathname, lockToken]
  );
  return Boolean(res.rows && res.rows.length > 0);
}

/**
 * Vérifie dans Neon si une candidature existe et si pathname correspond à un fichier
 * actuellement référencé par cette candidature (portfolio ou image d'œuvre).
 */
async function inspectCandidatureFileReference(candidatureId, pathname) {
  const candRes = await queryDb(
    `SELECT id, portfolio_blob_pathname
     FROM candidatures
     WHERE id = $1
     LIMIT 1`,
    [candidatureId]
  );

  if (!candRes.rows || candRes.rows.length === 0) {
    return {
      candidatureExists: false,
      isReferencedByCandidature: false,
    };
  }

  const candRow = candRes.rows[0];
  if (candRow.portfolio_blob_pathname === pathname) {
    return {
      candidatureExists: true,
      isReferencedByCandidature: true,
    };
  }

  const artRes = await queryDb(
    `SELECT 1
     FROM candidature_artworks
     WHERE candidature_id = $1 AND image_blob_pathname = $2
     LIMIT 1`,
    [candidatureId, pathname]
  );

  return {
    candidatureExists: true,
    isReferencedByCandidature: Boolean(artRes.rows && artRes.rows.length > 0),
  };
}

/**
 * Récupère l'ensemble des chemins de blobs référencés dans Neon pour rapprochement.
 */
async function listAllReferencedBlobPathnames() {
  const res = await queryDb(
    `SELECT portfolio_blob_pathname AS pathname
     FROM candidatures
     WHERE portfolio_blob_pathname IS NOT NULL AND portfolio_blob_pathname <> ''
     UNION
     SELECT image_blob_pathname AS pathname
     FROM candidature_artworks
     WHERE image_blob_pathname IS NOT NULL AND image_blob_pathname <> ''`
  );
  return (res.rows || []).map((r) => r.pathname);
}

module.exports = {
  MAX_BLOB_RETRY_ATTEMPTS,
  LOCK_LEASE_SECONDS,
  SAFE_ERROR_CODES,
  computeServerFeeTl,
  generateDraftToken,
  hashDraftToken,
  verifyDraftToken,
  runInTransaction,
  queryDb,
  formatControlledError,
  computeBackoffSeconds,
  enqueueBlobRetry,
  claimBlobRetryBatch,
  verifyAndRenewBlobRetryLock,
  quarantineBlobRetryWithLock,
  recordBlobRetryFailureWithLock,
  dequeueBlobRetryWithLock,
  inspectCandidatureFileReference,
  listAllReferencedBlobPathnames,
};
