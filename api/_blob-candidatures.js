// api/_blob-candidatures.js — Helper Vercel Blob Private (store signature-candidatures, FRA1)
// Architecture Vercel Serverless classique (CommonJS).
// Stockage privé uniquement (access: 'private'), aucune URL publique exposée.
// Les routes API appelantes doivent vérifier isValidSession(req) (pour l'admin),
// l'existence de la candidature et l'appartenance/référence réelle du fichier.
const crypto = require('crypto');
const sharp = require('sharp');
const {
  SAFE_ERROR_CODES,
  enqueueBlobRetry,
  claimBlobRetryBatch,
  verifyAndRenewBlobRetryLock,
  quarantineBlobRetryWithLock,
  recordBlobRetryFailureWithLock,
  dequeueBlobRetryWithLock,
  inspectCandidatureFileReference,
  listAllReferencedBlobPathnames,
} = require('./_db-candidatures');

const MAX_CANDIDATURE_FILE_BYTES = Math.floor(3.5 * 1024 * 1024); // 3,5 Mo max par fichier
const MAX_IMAGE_DIMENSION = 6000;
const MAX_IMAGE_PIXELS = MAX_IMAGE_DIMENSION * MAX_IMAGE_DIMENSION;
const ID_REGEX = /^[a-zA-Z0-9_-]{8,80}$/;

function getSharpOptions() {
  return {
    failOn: 'error',
    limitInputPixels: MAX_IMAGE_PIXELS,
  };
}

function getBlobToken() {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token || typeof token !== 'string' || !token.trim()) {
    const err = new Error('Configuration Blob manquante.');
    err.code = SAFE_ERROR_CODES.BLOB_CONFIG_MISSING;
    throw err;
  }
  return token.trim();
}

async function loadBlobSdk() {
  return import('@vercel/blob');
}

function assertValidId(value, label = 'identifiant') {
  if (!value || typeof value !== 'string' || !ID_REGEX.test(value.trim())) {
    const err = new Error(`Paramètre ${label} invalide.`);
    err.code = SAFE_ERROR_CODES.BLOB_PATH_INVALID;
    throw err;
  }
  return value.trim();
}

function assertValidFileSize(sizeBytes) {
  if (typeof sizeBytes !== 'number' || !Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    throw new Error('Fichier vide ou taille invalide.');
  }
  if (sizeBytes > MAX_CANDIDATURE_FILE_BYTES) {
    throw new Error('La taille du fichier dépasse la limite autorisée (3,5 Mo maximum).');
  }
}

/**
 * Décode l'image avec Sharp (avec limitInputPixels), vérifie format et dimensions,
 * puis réencode le fichier dans un buffer propre avant stockage privé.
 */
async function processAndEncodeArtworkImage(inputBuffer) {
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new Error('Contenu image manquant ou vide.');
  }
  assertValidFileSize(inputBuffer.length);

  const sharpOpts = getSharpOptions();
  const meta = await sharp(inputBuffer, sharpOpts).metadata();
  const fmt = (meta && meta.format ? String(meta.format) : '').toLowerCase();

  if (!['jpeg', 'jpg', 'png', 'webp'].includes(fmt)) {
    throw new Error('Format d’image non autorisé (JPEG, PNG ou WebP uniquement).');
  }

  const width = Number(meta.width || 0);
  const height = Number(meta.height || 0);
  if (width <= 0 || height <= 0 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    throw new Error('Dimensions d’image invalides ou hors limites.');
  }

  let encodedBuffer;
  let ext;
  let contentType;

  if (fmt === 'png') {
    encodedBuffer = await sharp(inputBuffer, sharpOpts)
      .rotate()
      .png({ compressionLevel: 9 })
      .toBuffer();
    ext = '.png';
    contentType = 'image/png';
  } else if (fmt === 'webp') {
    encodedBuffer = await sharp(inputBuffer, sharpOpts)
      .rotate()
      .webp({ quality: 85 })
      .toBuffer();
    ext = '.webp';
    contentType = 'image/webp';
  } else {
    encodedBuffer = await sharp(inputBuffer, sharpOpts)
      .rotate()
      .jpeg({ quality: 85, mozjpeg: true })
      .toBuffer();
    ext = '.jpg';
    contentType = 'image/jpeg';
  }

  assertValidFileSize(encodedBuffer.length);

  return {
    buffer: encodedBuffer,
    sizeBytes: encodedBuffer.length,
    ext,
    contentType,
  };
}

/**
 * Contrôle de taille et d'en-tête %PDF- d'un PDF.
 * Ne constitue pas une garantie de sécurité : le fichier reste traité comme
 * non fiable et n'est diffusé qu'aux administrateurs authentifiés.
 */
function validateCandidatePdfBuffer(inputBuffer) {
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length < 8) {
    throw new Error('Fichier PDF invalide ou vide.');
  }
  assertValidFileSize(inputBuffer.length);

  const header = inputBuffer.subarray(0, 5).toString('ascii');
  if (header !== '%PDF-') {
    throw new Error('Le fichier ne commence pas par un en-tête PDF valide.');
  }

  return {
    buffer: inputBuffer,
    sizeBytes: inputBuffer.length,
    ext: '.pdf',
    contentType: 'application/pdf',
  };
}

/**
 * Génère un chemin unique (jamais réutilisé pour un autre fichier) sous candidatures/.
 */
function buildArtworkImagePathname(candidatureId, artworkId, ext) {
  const safeCandId = assertValidId(candidatureId, 'candidature');
  const safeArtId = assertValidId(artworkId, 'œuvre');
  const safeExt = ['.jpg', '.png', '.webp'].includes(ext) ? ext : '.jpg';
  const nonce = crypto.randomBytes(6).toString('hex');
  return `candidatures/${safeCandId}/artworks/${safeArtId}-${Date.now()}-${nonce}${safeExt}`;
}

function buildPortfolioPathname(candidatureId) {
  const safeCandId = assertValidId(candidatureId, 'candidature');
  const nonce = crypto.randomBytes(6).toString('hex');
  return `candidatures/${safeCandId}/portfolio-${Date.now()}-${nonce}.pdf`;
}

function assertPathnameBelongsToCandidature(pathname, candidatureId) {
  const safeCandId = assertValidId(candidatureId, 'candidature');
  if (!pathname || typeof pathname !== 'string') {
    const err = new Error('Chemin de fichier manquant.');
    err.code = SAFE_ERROR_CODES.BLOB_PATH_INVALID;
    throw err;
  }
  const normalized = pathname.replace(/^\/+/, '');
  if (
    normalized.includes('..') ||
    normalized.includes('\\') ||
    !normalized.startsWith(`candidatures/${safeCandId}/`)
  ) {
    const err = new Error('Accès refusé : le fichier n’appartient pas à cette candidature.');
    err.code = SAFE_ERROR_CODES.BLOB_PATH_INVALID;
    throw err;
  }
  return normalized;
}

async function uploadPrivateCandidatureBlob({ candidatureId, pathname, body, contentType, sizeBytes }) {
  const safeCandId = assertValidId(candidatureId, 'candidature');
  const safePath = assertPathnameBelongsToCandidature(pathname, safeCandId);
  assertValidFileSize(sizeBytes);

  const token = getBlobToken();
  const { put } = await loadBlobSdk();
  const result = await put(safePath, body, {
    access: 'private',
    token,
    contentType: contentType || 'application/octet-stream',
    addRandomSuffix: false,
  });
  return {
    pathname: result.pathname || safePath,
    contentType: result.contentType || contentType || 'application/octet-stream',
  };
}

async function getPrivateCandidatureBlob(pathname, candidatureId) {
  const safePath = assertPathnameBelongsToCandidature(pathname, candidatureId);
  const token = getBlobToken();
  const { get } = await loadBlobSdk();
  const blobResult = await get(safePath, {
    access: 'private',
    token,
  });
  if (!blobResult) {
    return null;
  }
  return {
    statusCode: blobResult.statusCode || 200,
    contentType: (blobResult.blob && blobResult.blob.contentType) || 'application/octet-stream',
    stream: blobResult.stream || null,
    pathname: safePath,
  };
}

/**
 * Supprime un ou plusieurs blobs privés. candidatureId est obligatoire et chaque
 * chemin est vérifié via assertPathnameBelongsToCandidature().
 */
async function deletePrivateCandidatureBlobs(pathnames, candidatureId) {
  const safeCandId = assertValidId(candidatureId, 'candidature');
  const list = Array.isArray(pathnames) ? pathnames : [pathnames];
  const validPaths = list
    .filter((p) => typeof p === 'string' && p.trim().length > 0)
    .map((p) => assertPathnameBelongsToCandidature(p, safeCandId));

  if (validPaths.length === 0) return [];

  const token = getBlobToken();
  const { del } = await loadBlobSdk();
  await del(validPaths, { token });
  return validPaths;
}

function createIncidentId() {
  return `inc_${crypto.randomBytes(8).toString('hex')}`;
}

/**
 * Nettoie les blobs orphelins après échec de transaction.
 * En cas d'échec simultané Blob + file Neon, retourne un état explicite
 * et journalise uniquement incidentId + pathname.
 */
async function cleanupOrphanBlobs(pathnames, candidatureId) {
  const safeCandId = assertValidId(candidatureId, 'candidature');
  const list = Array.isArray(pathnames) ? pathnames : [pathnames];
  const checkedPaths = [];
  const queued = [];
  const persistenceFailures = [];

  for (const rawPath of list) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
    try {
      checkedPaths.push(assertPathnameBelongsToCandidature(rawPath, safeCandId));
    } catch {
      console.warn('[blob-cleanup] Chemin rejeté : hors périmètre candidature', {
        candidatureId: safeCandId,
      });
    }
  }

  for (const targetPath of checkedPaths) {
    try {
      await deletePrivateCandidatureBlobs([targetPath], safeCandId);
      queued.push({ pathname: targetPath, candidatureId: safeCandId, deleted: true });
    } catch (blobErr) {
      const errorCode =
        blobErr && blobErr.code ? blobErr.code : SAFE_ERROR_CODES.BLOB_DELETE_FAILED;
      try {
        await enqueueBlobRetry(targetPath, safeCandId, errorCode);
        queued.push({ pathname: targetPath, candidatureId: safeCandId, deleted: false, queued: true });
      } catch {
        const incidentId = createIncidentId();
        persistenceFailures.push({
          incidentId,
          candidatureId: safeCandId,
          pathname: targetPath,
          persisted: false,
          persistenceFailed: true,
        });
        console.error('[blob-cleanup] Échec simultané Blob et mise en file Neon', {
          incidentId,
          pathname: targetPath,
        });
      }
    }
  }

  return {
    persistenceFailed: persistenceFailures.length > 0,
    queued,
    persistenceFailures,
  };
}

/**
 * Reprend les suppressions en attente dans la file Neon avec lock_token unique.
 */
async function retryPendingBlobDeletions(limit = 20) {
  const claimedBatch = await claimBlobRetryBatch(limit, 120);
  const deleted = [];
  const quarantined = [];
  const skippedReferenced = [];
  const lockLost = [];
  const failed = [];

  for (const item of claimedBatch) {
    const pathname = item.pathname;
    const candidatureId = item.candidature_id;
    const lockToken = item.lock_token;
    const currentRetryCount = Number(item.retry_count || 0);

    try {
      const safePath = assertPathnameBelongsToCandidature(pathname, candidatureId);
      const refInfo = await inspectCandidatureFileReference(candidatureId, safePath);

      const hasLockBeforeAction = await verifyAndRenewBlobRetryLock(safePath, lockToken, 120);
      if (!hasLockBeforeAction) {
        lockLost.push(safePath);
        continue;
      }

      if (!refInfo.candidatureExists) {
        await quarantineBlobRetryWithLock(
          safePath,
          lockToken,
          SAFE_ERROR_CODES.BLOB_RETRY_UNAVAILABLE
        );
        quarantined.push(safePath);
        continue;
      }

      if (refInfo.isReferencedByCandidature) {
        await dequeueBlobRetryWithLock(safePath, lockToken);
        skippedReferenced.push(safePath);
        continue;
      }

      const hasLockBeforeDelete = await verifyAndRenewBlobRetryLock(safePath, lockToken, 120);
      if (!hasLockBeforeDelete) {
        lockLost.push(safePath);
        continue;
      }

      await deletePrivateCandidatureBlobs([safePath], candidatureId);
      await dequeueBlobRetryWithLock(safePath, lockToken);
      deleted.push(safePath);
    } catch (err) {
      const errorCode =
        err && err.code ? err.code : SAFE_ERROR_CODES.BLOB_DELETE_FAILED;
      try {
        await recordBlobRetryFailureWithLock(pathname, lockToken, currentRetryCount, errorCode);
      } catch {
        // Ignore si la mise à jour d'échec de reprise échoue à son tour
      }
      failed.push(pathname);
    }
  }

  return { deleted, quarantined, skippedReferenced, lockLost, failed };
}

/**
 * Procédure de rapprochement entre les chemins Blob sous candidatures/ et les
 * chemins actifs enregistrés dans Neon (candidatures + candidature_artworks).
 * N'effectue aucune suppression automatique : retourne un rapport de rapprochement.
 */
async function reconcileCandidatureBlobs(prefix = 'candidatures/') {
  const safePrefix = typeof prefix === 'string' && prefix.startsWith('candidatures/')
    ? prefix
    : 'candidatures/';
  const token = getBlobToken();
  const { list } = await loadBlobSdk();

  const blobPathnames = new Set();
  let cursor = undefined;
  do {
    const page = await list({
      prefix: safePrefix,
      token,
      cursor,
      limit: 200,
    });
    const blobs = (page && page.blobs) || [];
    for (const b of blobs) {
      if (b && typeof b.pathname === 'string' && b.pathname) {
        blobPathnames.add(b.pathname);
      }
    }
    cursor = page && page.hasMore ? page.cursor : undefined;
  } while (cursor);

  const dbPathnames = new Set(await listAllReferencedBlobPathnames());

  const unreferencedInBlob = [];
  for (const p of blobPathnames) {
    if (!dbPathnames.has(p)) {
      unreferencedInBlob.push(p);
    }
  }

  const missingInBlob = [];
  for (const p of dbPathnames) {
    if (p.startsWith(safePrefix) && !blobPathnames.has(p)) {
      missingInBlob.push(p);
    }
  }

  return {
    blobCount: blobPathnames.size,
    dbCount: dbPathnames.size,
    unreferencedInBlob,
    missingInBlob,
  };
}

module.exports = {
  MAX_CANDIDATURE_FILE_BYTES,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  assertValidId,
  assertValidFileSize,
  processAndEncodeArtworkImage,
  validateCandidatePdfBuffer,
  buildArtworkImagePathname,
  buildPortfolioPathname,
  assertPathnameBelongsToCandidature,
  uploadPrivateCandidatureBlob,
  getPrivateCandidatureBlob,
  deletePrivateCandidatureBlobs,
  cleanupOrphanBlobs,
  retryPendingBlobDeletions,
  reconcileCandidatureBlobs,
};
