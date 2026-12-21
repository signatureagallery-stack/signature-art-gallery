// api/update-exhibition.js — Met à jour ou archive une exposition existante
// identifiée par son slug (content/exhibitions/{slug}/exhibition.json).
// Préserve le slug, la couverture existante (sauf remplacement explicite valide),
// les champs non modifiés, placement.json et les dossiers artistes.
const { formidable } = require('formidable');
const fs = require('fs');
const sharp = require('sharp');
const { isValidSession } = require('./_auth');
const { githubGetFile, githubPutFile } = require('./_github');

const ALLOWED_STATUSES = ['brouillon', 'en_ligne', 'archivee'];
const ALLOWED_IMAGE_FORMATS = ['jpeg', 'jpg', 'png', 'webp', 'gif', 'avif', 'tiff'];
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function hasField(fields, key) {
  return Object.prototype.hasOwnProperty.call(fields, key);
}

function getField(fields, key) {
  if (!hasField(fields, key)) return undefined;
  const val = Array.isArray(fields[key]) ? fields[key][0] : fields[key];
  return val === undefined || val === null ? '' : String(val);
}

async function handler(req, res) {
  if (!isValidSession(req)) {
    res.status(401).json({ error: 'Non connecté.' });
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Méthode non autorisée' });
    return;
  }

  try {
    const form = formidable({
      maxFileSize: 30 * 1024 * 1024, // 30 Mo max en entrée
      allowEmptyFiles: true,
      minFileSize: 0,
    });
    const [fields, files] = await form.parse(req);

    const rawSlug = (getField(fields, 'slug') || '').trim();
    if (!rawSlug || rawSlug.includes('..') || rawSlug.includes('/') || rawSlug.includes('\\') || !SLUG_REGEX.test(rawSlug)) {
      res.status(400).json({ error: 'Slug d’exposition invalide.' });
      return;
    }

    const jsonPath = `content/exhibitions/${rawSlug}/exhibition.json`;
    const existing = await githubGetFile(jsonPath);
    if (!existing || typeof existing !== 'object') {
      res.status(404).json({ error: 'Exposition introuvable.' });
      return;
    }

    const canonicalSlug = existing.slug || rawSlug;
    if (canonicalSlug !== rawSlug) {
      res.status(400).json({ error: 'Incohérence de slug avec l’enregistrement existant.' });
      return;
    }

    const titleRaw = getField(fields, 'title');
    const titleTrRaw = getField(fields, 'title_tr');
    const dateStartRaw = getField(fields, 'date_start');
    const dateEndRaw = getField(fields, 'date_end');
    const statusRaw = getField(fields, 'status');
    const typeRaw = getField(fields, 'type');
    const artistsRaw = getField(fields, 'artists');
    const curatorialFrRaw = getField(fields, 'curatorial_text_fr');
    const curatorialTrRaw = getField(fields, 'curatorial_text_tr');

    const nextTitle = titleRaw !== undefined && titleRaw.trim() !== ''
      ? titleRaw.trim()
      : (existing.title || '');

    const nextTitleTr = titleTrRaw !== undefined
      ? (titleTrRaw.trim() !== '' ? titleTrRaw.trim() : nextTitle)
      : (existing.title_tr || nextTitle);

    const nextDateStart = dateStartRaw !== undefined && dateStartRaw.trim() !== ''
      ? dateStartRaw.trim()
      : (existing.date_start || '');

    const nextDateEnd = dateEndRaw !== undefined && dateEndRaw.trim() !== ''
      ? dateEndRaw.trim()
      : (existing.date_end || '');

    let nextStatus = ALLOWED_STATUSES.includes(existing.status) ? existing.status : 'brouillon';
    let nextType = ['physique', 'virtuelle'].includes(existing.type) ? existing.type : 'virtuelle';
    if (typeRaw !== undefined && typeRaw.trim() !== '') {
      if (!['physique', 'virtuelle'].includes(typeRaw.trim())) {
        res.status(400).json({ error: 'Type d’exposition invalide.' });
        return;
      }
      nextType = typeRaw.trim();
    }
    if (statusRaw !== undefined && statusRaw.trim() !== '') {
      const trimmedStatus = statusRaw.trim();
      if (!ALLOWED_STATUSES.includes(trimmedStatus)) {
        res.status(400).json({ error: 'Statut d’exposition invalide.' });
        return;
      }
      nextStatus = trimmedStatus;
    }

    let nextArtists = Array.isArray(existing.artists) ? existing.artists : [];
    if (artistsRaw !== undefined) {
      nextArtists = artistsRaw
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean);
    }

    const nextCuratorialFr = curatorialFrRaw !== undefined
      ? curatorialFrRaw
      : (existing.curatorial_text_fr || '');

    const nextCuratorialTr = curatorialTrRaw !== undefined
      ? curatorialTrRaw
      : (existing.curatorial_text_tr || '');

    if (!nextTitle || !nextDateStart || !nextDateEnd) {
      res.status(400).json({ error: 'Champs obligatoires manquants (titre, date de début, date de fin).' });
      return;
    }
    if (new Date(nextDateEnd) < new Date(nextDateStart)) {
      res.status(400).json({ error: 'La date de fin ne peut pas précéder la date de début.' });
      return;
    }

    let coverImageName = existing.cover_image || `${canonicalSlug}-cover.jpg`;
    const imageFile = Array.isArray(files.cover_image) ? files.cover_image[0] : files.cover_image;

    if (imageFile && typeof imageFile.size === 'number' && imageFile.size > 0) {
      if (!imageFile.filepath) {
        res.status(400).json({ error: 'Fichier image invalide.' });
        return;
      }
      const buffer = fs.readFileSync(imageFile.filepath);
      let metadata;
      try {
        metadata = await sharp(buffer).metadata();
      } catch {
        res.status(400).json({ error: 'Fichier de couverture illisible ou corrompu.' });
        return;
      }
      const fmt = (metadata && metadata.format ? String(metadata.format) : '').toLowerCase();
      if (!ALLOWED_IMAGE_FORMATS.includes(fmt)) {
        res.status(400).json({ error: 'Format d’image non supporté.' });
        return;
      }

      const resized = await sharp(buffer)
        .resize({ width: 1600, withoutEnlargement: true })
        .jpeg({ quality: 85 })
        .toBuffer();

      coverImageName = `${canonicalSlug}-cover.jpg`;
      const imagePath = `assets/images/expositions/${coverImageName}`;

      await githubPutFile(
        imagePath,
        resized.toString('base64'),
        `Mise à jour couverture exposition : ${nextTitle}`
      );
    }

    const updatedExhibition = {
      ...existing,
      slug: canonicalSlug,
      type: nextType,
      status: nextStatus,
      title: nextTitle,
      title_tr: nextTitleTr,
      artists: nextArtists,
      curatorial_text_fr: nextCuratorialFr,
      curatorial_text_tr: nextCuratorialTr,
      date_start: nextDateStart,
      date_end: nextDateEnd,
      cover_image: coverImageName,
    };

    await githubPutFile(
      jsonPath,
      Buffer.from(JSON.stringify(updatedExhibition, null, 2)).toString('base64'),
      `Mise à jour exposition : ${nextTitle}`
    );

    res.status(200).json({ ok: true, slug: canonicalSlug, exhibition: updatedExhibition });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur : ' + err.message });
  }
}

module.exports = handler;
module.exports.config = { api: { bodyParser: false } };
