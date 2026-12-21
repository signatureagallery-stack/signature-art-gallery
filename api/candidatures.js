// api/candidatures.js — Réception publique des candidatures artistes.
// Vercel Serverless classique, CommonJS. Aucun Next.js.
const { formidable } = require('formidable');
const fs = require('fs/promises');
const crypto = require('crypto');
const sharp = require('sharp');
const { isValidSession } = require('./_auth');
const { getPrivateCandidatureBlob, deletePrivateCandidatureBlobs } = require('./_blob-candidatures');
const { githubGetFile, githubPutFile } = require('./_github');

const {
  computeServerFeeTl,
  generateDraftToken,
  runInTransaction,
  queryDb,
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

async function requestJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  let raw = '';
  await new Promise((resolve, reject) => {
    req.on('data', chunk => { raw += chunk; if (raw.length > 32768) reject(new Error('Requête trop volumineuse.')); });
    req.on('end', resolve);
    req.on('error', reject);
  });
  return raw ? JSON.parse(raw) : {};
}
async function privateBlobToBuffer(pathname, candidatureId) {
  const result = await getPrivateCandidatureBlob(pathname, candidatureId);
  if (!result || !result.stream) throw new Error('Image privée introuvable.');
  const chunks = [];
  for await (const chunk of result.stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}
function calculateArtworkClassification(shape, height, width, diameter) {
  if (shape === 'ronde') {
    const d = Number(diameter) || 0;
    return { orientation: 'ronde', category: d <= 30 ? 'petit' : d <= 60 ? 'moyen' : 'grand' };
  }
  const h = Number(height) || 0, w = Number(width) || 0, max = Math.max(h, w);
  return { orientation: h > w ? 'verticale' : w > h ? 'horizontale' : 'carree', category: max <= 30 ? 'petit' : max <= 60 ? 'moyen' : 'grand' };
}
async function handleAdminCandidatures(req, res) {
  if (!isValidSession(req)) return send(res, 401, { error: 'Non connecté.' });
  if (req.method === 'GET') {
    const id = String((req.query && req.query.id) || '');
    if (id) {
      const result = await queryDb(
        `SELECT c.id, c.status, c.lang, c.full_name, c.phone, c.email, c.instagram,
                c.portfolio_url, c.cv_narrative, c.manifesto, c.artworks_count, c.fee_tl,
                c.payment_confirmed, c.payment_status, c.submitted_at, c.payment_confirmed_at,
                a.id AS artwork_id, a.position, a.title, a.title_tr, a.desc_fr, a.desc_tr,
                a.shape, a.height_cm, a.width_cm, a.diameter_cm, a.dimensions,
                a.technique, a.technique_tr, a.year, a.price, a.image_blob_pathname,
                a.catalogue_artwork_id
         FROM candidatures c LEFT JOIN candidature_artworks a ON a.candidature_id = c.id
         WHERE c.id = $1 ORDER BY a.position ASC`,
        [id]
      );
      if (!result.rows || !result.rows.length) return send(res, 404, { error: 'Candidature introuvable.' });
      const first = result.rows[0];
      const candidate = {
        id:first.id,status:first.status,lang:first.lang,full_name:first.full_name,phone:first.phone,email:first.email,
        instagram:first.instagram,portfolio_url:first.portfolio_url,cv_narrative:first.cv_narrative,manifesto:first.manifesto,
        artworks_count:first.artworks_count,fee_tl:first.fee_tl,payment_confirmed:first.payment_confirmed,
        payment_status:first.payment_status,submitted_at:first.submitted_at,payment_confirmed_at:first.payment_confirmed_at,artworks:[]
      };
      for (const row of result.rows) {
        if (!row.artwork_id) continue;
        let image_preview = '';
        if (row.image_blob_pathname) {
          try {
            const original = await privateBlobToBuffer(row.image_blob_pathname, id);
            const thumb = await sharp(original).rotate().resize({width:360,height:360,fit:'inside',withoutEnlargement:true}).jpeg({quality:68}).toBuffer();
            image_preview = 'data:image/jpeg;base64,' + thumb.toString('base64');
          } catch (previewError) {
            image_preview = '';
          }
        }
        candidate.artworks.push({
          id:row.artwork_id,position:row.position,title:row.title,title_tr:row.title_tr,desc_fr:row.desc_fr,desc_tr:row.desc_tr,
          shape:row.shape,height_cm:row.height_cm,width_cm:row.width_cm,diameter_cm:row.diameter_cm,dimensions:row.dimensions,
          technique:row.technique,technique_tr:row.technique_tr,year:row.year,price:row.price,image_preview,
          transferred:Boolean(row.catalogue_artwork_id)
        });
      }
      return send(res, 200, {candidature:candidate});
    }
    const result = await queryDb(
      `SELECT c.id,c.status,c.lang,c.full_name,c.email,c.phone,c.artworks_count,c.fee_tl,
              c.payment_confirmed,c.payment_status,c.submitted_at,COUNT(a.catalogue_artwork_id)::integer AS transferred_count
       FROM candidatures c LEFT JOIN candidature_artworks a ON a.candidature_id=c.id
       WHERE c.status='submitted' GROUP BY c.id ORDER BY c.submitted_at DESC NULLS LAST,c.created_at DESC`
    );
    return send(res,200,{candidatures:result.rows||[]});
  }
  if (req.method === 'DELETE') {
    const body=await requestJson(req), id=String(body.id||'');
    if (!/^[a-f0-9-]{36}$/i.test(id)) return send(res,400,{error:'Identifiant de candidature invalide.'});
    const deletion=await runInTransaction(async client=>{
      const cr=await client.query(
        `SELECT id,status,payment_confirmed,payment_status,portfolio_blob_pathname
         FROM candidatures WHERE id=$1 FOR UPDATE`,[id]
      );
      const candidate=cr.rows&&cr.rows[0];
      if(!candidate||candidate.status!=='submitted') {const e=new Error('Candidature introuvable ou non soumise.');e.httpCode=404;throw e;}
      if(candidate.payment_confirmed||candidate.payment_status==='paye') {const e=new Error('Suppression refusée : le paiement est confirmé.');e.httpCode=409;throw e;}
      const ar=await client.query(
        `SELECT image_blob_pathname,catalogue_artwork_id FROM candidature_artworks
         WHERE candidature_id=$1 FOR UPDATE`,[id]
      );
      const artworks=ar.rows||[];
      if(artworks.some(a=>a.catalogue_artwork_id)) {const e=new Error('Suppression refusée : au moins une œuvre a déjà été transférée.');e.httpCode=409;throw e;}
      const pathnames=artworks.map(a=>a.image_blob_pathname).filter(Boolean);
      if(candidate.portfolio_blob_pathname) pathnames.push(candidate.portfolio_blob_pathname);
      await client.query('DELETE FROM candidatures WHERE id=$1',[id]);
      return {pathnames};
    });
    let storageCleanup='ok';
    if(deletion.pathnames.length) {
      try { await deletePrivateCandidatureBlobs(deletion.pathnames,id); }
      catch(error) {
        storageCleanup='pending';
        console.error('[candidatures-admin] Suppression Blob à vérifier :',id);
      }
    }
    return send(res,200,{ok:true,deleted:true,storageCleanup});
  }
  if (req.method === 'PATCH') {
    const body=await requestJson(req), id=String(body.id||'');
    if (!/^[a-f0-9-]{36}$/i.test(id)) return send(res,400,{error:'Identifiant de candidature invalide.'});
    const updated=await queryDb(
      `UPDATE candidatures SET payment_confirmed=TRUE,payment_status='paye',
       payment_confirmed_at=COALESCE(payment_confirmed_at,NOW()),updated_at=NOW()
       WHERE id=$1 AND status='submitted'
       RETURNING id,payment_status,payment_confirmed,payment_confirmed_at`,[id]
    );
    if (!updated.rows||!updated.rows.length) return send(res,404,{error:'Candidature introuvable ou non soumise.'});
    return send(res,200,{ok:true,payment:updated.rows[0]});
  }
  if (req.method === 'POST') {
    const body=await requestJson(req), id=String(body.id||'');
    if (!/^[a-f0-9-]{36}$/i.test(id)) return send(res,400,{error:'Identifiant de candidature invalide.'});
    const transfer=await runInTransaction(async client=>{
      const cr=await client.query(`SELECT id,full_name,payment_confirmed,payment_status,status FROM candidatures WHERE id=$1 FOR UPDATE`,[id]);
      const candidate=cr.rows&&cr.rows[0];
      if (!candidate||candidate.status!=='submitted') throw new Error('Candidature introuvable ou non soumise.');
      if (!candidate.payment_confirmed||candidate.payment_status!=='paye') {const e=new Error('Le paiement doit être confirmé avant le transfert.');e.httpCode=409;throw e;}
      const ar=await client.query(`SELECT * FROM candidature_artworks WHERE candidature_id=$1 ORDER BY position ASC`,[id]);
      const artworks=ar.rows||[];
      if (!artworks.length) throw new Error('Aucune œuvre à transférer.');
      let transferred=0,alreadyTransferred=0;
      for (const artwork of artworks) {
        const libraryId='art-'+String(artwork.id).toLowerCase();
        if (artwork.catalogue_artwork_id) {alreadyTransferred++;continue;}
        const existing=await githubGetFile('content/artworks/'+libraryId+'.json');
        if (existing&&existing.source_candidature_artwork_id!==artwork.id) throw new Error('Conflit d’identifiant dans la bibliothèque. Transfert interrompu.');
        const original=await privateBlobToBuffer(artwork.image_blob_pathname,id);
        const imageBuffer=await sharp(original).rotate().resize({width:1600,withoutEnlargement:true}).jpeg({quality:85}).toBuffer();
        const imageName=libraryId+'.jpg';
        const classification=calculateArtworkClassification(artwork.shape,artwork.height_cm,artwork.width_cm,artwork.diameter_cm);
        const now=new Date().toISOString();
        await githubPutFile('assets/images/artworks/'+imageName,imageBuffer.toString('base64'),'Transfert candidature vers bibliothèque — '+artwork.title);
        const libraryArtwork={
          id:libraryId,draft:true,artist:candidate.full_name,title_fr:artwork.title||'',title_tr:artwork.title_tr||artwork.title||'',
          desc_fr:artwork.desc_fr||'',desc_tr:artwork.desc_tr||'',shape:artwork.shape||'rectangulaire',
          height_cm:artwork.height_cm===null?null:Number(artwork.height_cm),width_cm:artwork.width_cm===null?null:Number(artwork.width_cm),
          diameter_cm:artwork.diameter_cm===null?null:Number(artwork.diameter_cm),orientation:classification.orientation,category:classification.category,
          technique:artwork.technique||'',technique_tr:artwork.technique_tr||'',year:artwork.year||'',price_info:artwork.price||'',
          status:'disponible',image:imageName,source_candidature_id:id,source_candidature_artwork_id:artwork.id,
          created_at:existing&&existing.created_at?existing.created_at:now,updated_at:now
        };
        await githubPutFile('content/artworks/'+libraryId+'.json',Buffer.from(JSON.stringify(libraryArtwork,null,2)).toString('base64'),'Transfert candidature vers bibliothèque — '+artwork.title);
        await client.query(`UPDATE candidature_artworks SET catalogue_artwork_id=$1,updated_at=NOW() WHERE id=$2 AND candidature_id=$3 AND catalogue_artwork_id IS NULL`,[libraryId,artwork.id,id]);
        transferred++;
      }
      return {transferred,alreadyTransferred,total:artworks.length};
    });
    return send(res,200,{ok:true,...transfer,published:false});
  }
  res.setHeader('Allow','GET, PATCH, POST');
  return send(res,405,{error:'Méthode non autorisée.'});
}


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
  if (req.query && req.query.action === 'admin') {
    try { return await handleAdminCandidatures(req, res); }
    catch (error) {
      const status = error && error.httpCode ? error.httpCode : 500;
      console.error('[candidatures-admin] Opération échouée :', status);
      return send(res, status, { error: error && error.httpCode ? error.message : 'Impossible de traiter cette opération.' });
    }
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return send(res, 405, { error: 'Méthode non autorisée.' });
  }

  let candidatureId = '';
  let stage = 'initialisation';
  const uploadedPathnames = [];
  let parsedFiles = {};

  try {
    const contentLength = Number(req.headers['content-length'] || 0);
    if (contentLength > MAX_TOTAL_UPLOAD_BYTES + 256 * 1024) {
      return send(res, 413, { error: 'Le formulaire dépasse la taille totale autorisée (4 Mo de fichiers).' });
    }

    stage = 'analyse_multipart';
    const parsed = await parseMultipart(req);
    const fields = parsed[0] || {};
    const files = parsed[1] || {};
    parsedFiles = files;

    stage = 'validation_champs_artiste';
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

    stage = 'lecture_liste_oeuvres';
    let artworks;
    try {
      artworks = JSON.parse(field(fields, 'artworks'));
    } catch {
      return send(res, 400, { error: 'La liste des œuvres est invalide.' });
    }
    if (!Array.isArray(artworks) || artworks.length < 1 || artworks.length > MAX_ARTWORKS) {
      return send(res, 400, { error: 'Vous devez présenter entre 1 et 6 œuvres.' });
    }

    stage = 'validation_oeuvres';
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

    stage = 'traitement_images';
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

    stage = 'traitement_portfolio_pdf';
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

    stage = 'enregistrement_neon';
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
    const diagnosticMessage = error && typeof error.message === 'string'
      ? error.message.replace(/[\\r\\n\\t]+/g, ' ').slice(0, 240)
      : '';
    console.error('[candidatures] Diagnostic soumission', {
      stage,
      status,
      errorName: error && error.name ? String(error.name).slice(0, 80) : 'Error',
      errorCode: error && error.code !== undefined ? String(error.code).slice(0, 80) : '',
      httpCode: error && error.httpCode ? Number(error.httpCode) : null,
      message: diagnosticMessage,
    });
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
