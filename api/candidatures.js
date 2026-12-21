// api/candidatures.js — Réception publique des candidatures artistes.
// Vercel Serverless classique, CommonJS. Aucun Next.js.
const formidable = require('formidable');
const fs = require('fs/promises');
const crypto = require('crypto');

const {
  computeServerFeeTl,
  generateDraftToken,
  runInTransaction,
} = require('./_db-candidatures');
const {
  MAX_CANDIDATURE_FILE_BYTES,
  processAndEncodeArtworkImage,
  validateCandidatePdfBuffer,
  buildArtworkImagePathname,
  buildPortfolioPathname,
  uploadPrivateCandidatureBlob,
  cleanupOrphanBlobs,
} = require('./_blob-candidatures');

const MAX_TOTAL_UPLOAD_BYTES = 4 * 1024 * 1024;
const MAX_ARTWORKS = 6;
const MAX_TEXT_LENGTH = 12000;

function send(res, status, payload) {
  res.status(status).json(payload);
}

function field(fields, name) {
  const value = fields[name];
  return Array.isArray(value) ? String(value[0] || '').trim() : String(value || '').trim();
}

function oneFile(files, name) {
  const value = files[name];
  if (!value) return null;
  return Array.isArray(value) ? (value[0] || null) : value;
}

function safeText(value, max = 500) {
  const text = String(value || '').trim();
  if (text.length > max) throw new Error('Un champ dépasse la longueur autorisée.');
  return text;
}

function parseMultipart(req) {
  const form = formidable({
    multiples: true,
    allowEmptyFiles: false,
    minFileSize: 1,
    maxFileSize: MAX_CANDIDATURE_FILE_BYTES,
    maxTotalFileSize: MAX_TOTAL_UPLOAD_BYTES,
    maxFiles: MAX_ARTWORKS + 1,
    maxFields: 30,
    maxFieldsSize: 256 * 1024,
    keepExtensions: false,
  });
  return form.parse(req);
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return send(res, 405, { error: 'Méthode non autorisée.' });
  }

  let candidatureId = '';
  const uploadedPathnames = [];
  let parsedFiles = {};

  try {
    const contentLength = Number(req.headers['content-length'] || 0);
    if (contentLength > MAX_TOTAL_UPLOAD_BYTES + 256 * 1024) {
      return send(res, 413, { error: 'Le formulaire dépasse la taille totale autorisée (4 Mo de fichiers).' });
    }

    const parsed = await parseMultipart(req);
    const fields = parsed[0] || {};
    const files = parsed[1] || {};
    parsedFiles = files;

    const lang = field(fields, 'lang') === 'tr' ? 'tr' : 'fr';
    const fullName = safeText(field(fields, 'full_name'), 200);
    const phone = safeText(field(fields, 'phone'), 80);
    const email = safeText(field(fields, 'email'), 254);
    const instagram = safeText(field(fields, 'instagram'), 200);
    const portfolioUrl = safeText(field(fields, 'portfolio_url'), 1000);
    const cvNarrative = safeText(field(fields, 'cv_narrative'), MAX_TEXT_LENGTH);
    const manifesto = safeText(field(fields, 'manifesto'), MAX_TEXT_LENGTH);

    if (!fullName || !phone || !email || !cvNarrative || !manifesto) {
      return send(res, 400, { error: 'Veuillez remplir tous les champs obligatoires.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return send(res, 400, { error: 'Adresse e-mail invalide.' });
    }

    let artworks;
    try {
      artworks = JSON.parse(field(fields, 'artworks'));
    } catch {
      return send(res, 400, { error: 'La liste des œuvres est invalide.' });
    }
    if (!Array.isArray(artworks) || artworks.length < 1 || artworks.length > MAX_ARTWORKS) {
      return send(res, 400, { error: 'Vous devez présenter entre 1 et 6 œuvres.' });
    }

    const normalizedArtworks = artworks.map((item, index) => {
      if (!item || typeof item !== 'object') throw new Error('Données d’œuvre invalides.');
      const title = safeText(item.title, 200);
      const titleTr = safeText(item.title_tr, 200);
      const descFr = safeText(item.desc_fr, MAX_TEXT_LENGTH);
      const descTr = safeText(item.desc_tr, MAX_TEXT_LENGTH);
      const shape = item.shape === 'ronde' ? 'ronde' : 'rectangulaire';
      const heightCm = shape === 'rectangulaire' ? Number(item.height_cm) : null;
      const widthCm = shape === 'rectangulaire' ? Number(item.width_cm) : null;
      const diameterCm = shape === 'ronde' ? Number(item.diameter_cm) : null;
      const technique = safeText(item.technique, 200);
      const techniqueTr = safeText(item.technique_tr, 200);
      const year = safeText(item.year, 20);
      const price = safeText(item.price, 100);
      if (!title || !price ||
          (shape === 'ronde' && (!Number.isFinite(diameterCm) || diameterCm <= 0)) ||
          (shape === 'rectangulaire' && (!Number.isFinite(heightCm) || heightCm <= 0 || !Number.isFinite(widthCm) || widthCm <= 0))) {
        throw new Error('Chaque œuvre doit avoir un titre, un prix et des dimensions valides.');
      }
      const dimensions = shape === 'ronde' ? 'Ø ' + diameterCm + ' cm' : heightCm + ' × ' + widthCm + ' cm';
      return {
        id: crypto.randomUUID(), position: index + 1, title, titleTr: titleTr || title,
        descFr, descTr, shape, heightCm, widthCm, diameterCm,
        technique, techniqueTr, year, price, dimensions
      };
    });

    const feeTl = computeServerFeeTl(normalizedArtworks.length);
    candidatureId = field(fields, 'submission_id');
    if (!/^[a-f0-9-]{36}$/i.test(candidatureId)) candidatureId = crypto.randomUUID();

    const imageUploads = [];
    let totalBytes = 0;
    for (let i = 0; i < normalizedArtworks.length; i += 1) {
      const file = oneFile(files, 'artwork_' + i);
      if (!file || !file.filepath) {
        throw new Error('Veuillez joindre une image pour chaque œuvre.');
      }
      const buffer = await fs.readFile(file.filepath);
      totalBytes += buffer.length;
      if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
        const tooLarge = new Error('La taille totale des fichiers dépasse 4 Mo.'); tooLarge.httpCode = 413; throw tooLarge;
      }
      const processed = await processAndEncodeArtworkImage(buffer);
      const pathname = buildArtworkImagePathname(candidatureId, normalizedArtworks[i].id, processed.ext);
      const uploaded = await uploadPrivateCandidatureBlob({
        candidatureId,
        pathname,
        body: processed.buffer,
        contentType: processed.contentType,
        sizeBytes: processed.sizeBytes,
      });
      uploadedPathnames.push(uploaded.pathname);
      imageUploads.push({
        pathname: uploaded.pathname,
        contentType: processed.contentType,
        sizeBytes: processed.sizeBytes,
      });
    }

    const portfolioFile = oneFile(files, 'portfolio_pdf');
    let portfolioUpload = null;
    if (portfolioFile && portfolioFile.filepath) {
      const buffer = await fs.readFile(portfolioFile.filepath);
      totalBytes += buffer.length;
      if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
        const tooLarge = new Error('La taille totale des fichiers dépasse 4 Mo.');
        tooLarge.httpCode = 413;
        throw tooLarge;
      }
      const pdf = validateCandidatePdfBuffer(buffer);
      const pathname = buildPortfolioPathname(candidatureId);
      const uploaded = await uploadPrivateCandidatureBlob({
        candidatureId,
        pathname,
        body: pdf.buffer,
        contentType: pdf.contentType,
        sizeBytes: pdf.sizeBytes,
      });
      uploadedPathnames.push(uploaded.pathname);
      portfolioUpload = {
        pathname: uploaded.pathname,
        contentType: pdf.contentType,
        sizeBytes: pdf.sizeBytes,
      };
    }

    const { tokenHash } = generateDraftToken();

    await runInTransaction(async (client) => {
      await client.query(
        `INSERT INTO candidatures (
          id, draft_token_hash, status, lang, full_name, phone, email, instagram,
          portfolio_url, cv_narrative, manifesto, portfolio_blob_pathname,
          portfolio_mime_type, portfolio_size_bytes, artworks_count, fee_tl,
          payment_confirmed, payment_status, submitted_at, created_at, updated_at
        ) VALUES (
          $1, $2, 'submitted', $3, $4, $5, $6, $7, $8, $9, $10,
          $11, $12, $13, $14, $15, FALSE, 'a_verifier', NOW(), NOW(), NOW()
        )`,
        [
          candidatureId, tokenHash, lang, fullName, phone, email, instagram,
          portfolioUrl, cvNarrative, manifesto,
          portfolioUpload ? portfolioUpload.pathname : null,
          portfolioUpload ? portfolioUpload.contentType : null,
          portfolioUpload ? portfolioUpload.sizeBytes : null,
          normalizedArtworks.length, feeTl,
        ]
      );

      for (let i = 0; i < normalizedArtworks.length; i += 1) {
        const artwork = normalizedArtworks[i];
        const upload = imageUploads[i];
        await client.query(
          `INSERT INTO candidature_artworks (
            id, candidature_id, position, title, dimensions, technique, year, price,
            image_blob_pathname, image_mime_type, image_size_bytes,
            title_tr, desc_fr, desc_tr, shape, height_cm, width_cm, diameter_cm, technique_tr,
            created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, NOW(), NOW())`,
          [
            artwork.id, candidatureId, artwork.position, artwork.title,
            artwork.dimensions, artwork.technique, artwork.year, artwork.price,
            upload.pathname, upload.contentType, upload.sizeBytes,
            artwork.titleTr, artwork.descFr, artwork.descTr, artwork.shape,
            artwork.heightCm, artwork.widthCm, artwork.diameterCm, artwork.techniqueTr,
          ]
        );
      }
    });

    return send(res, 201, {
      success: true,
      candidatureId,
      feeTl,
      paymentStatus: 'a_verifier',
      message: lang === 'tr'
        ? 'Başvurunuz başarıyla alındı.'
        : 'Votre candidature a bien été reçue.',
    });
  } catch (error) {
    if (uploadedPathnames.length && candidatureId) {
      try {
        await cleanupOrphanBlobs(uploadedPathnames, candidatureId);
      } catch (cleanupError) {
        console.error('[candidatures] Échec du nettoyage des fichiers temporaires.');
      }
    }
    const status = error && (error.httpCode === 413 || error.code === 1009 || error.code === 'LIMIT_FILE_SIZE' || error.code === 'LIMIT_TOTAL_FILE_SIZE') ? 413 : 400;
    console.error('[candidatures] Soumission refusée :', status);
    const rawMessage = error && typeof error.message === 'string' ? error.message : '';
    const safeMessage = rawMessage &&
      rawMessage.length <= 180 &&
      !/[\\r\\n]/.test(rawMessage) &&
      !/(sql|postgres|neon|blob|sharp|constraint|relation|column|token|secret|stack| at )/i.test(rawMessage)
      ? rawMessage
      : 'Impossible de traiter la candidature. Veuillez vérifier vos fichiers et réessayer.';
    return send(res, status, {
      error: status === 413
        ? 'Fichiers trop volumineux. Limite totale : 4 Mo.'
        : safeMessage,
    });
  } finally {
    const allFiles = Object.values(parsedFiles).flatMap((v) => Array.isArray(v) ? v : [v]);
    await Promise.all(allFiles.filter((f) => f && f.filepath).map((f) => fs.unlink(f.filepath).catch(() => {})));
  }
};

module.exports.config = {
  api: {
    bodyParser: false,
  },
};
