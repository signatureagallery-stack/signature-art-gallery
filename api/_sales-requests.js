// api/sales-requests.js — Commandes et offres d'œuvres Signature Art Gallery.
const { randomUUID } = require('crypto');
const { isValidSession } = require('./_auth');
const { queryDb } = require('./_db-candidatures');
const { githubGetFile } = require('./_github');

const STATUSES = ['nouvelle', 'en_cours', 'acceptee', 'refusee', 'terminee'];

function send(res, status, payload) {
  return res.status(status).json(payload);
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  let raw = '';
  await new Promise((resolve, reject) => {
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 20000) reject(new Error('Requête trop volumineuse.'));
    });
    req.on('end', resolve);
    req.on('error', reject);
  });
  try { return JSON.parse(raw || '{}'); }
  catch { throw new Error('Format de requête invalide.'); }
}

function clean(value, max) {
  const result = String(value == null ? '' : value).trim();
  if (result.length > max) throw new Error('Un champ dépasse la longueur autorisée.');
  return result;
}

function parsePriceInfo(value) {
  const source = String(value || '').trim();
  const match = source.match(/[0-9][0-9.,\s]*/);
  if (!match) return null;
  let raw = match[0].replace(/\s/g, '');
  if (raw.includes('.') && raw.includes(',')) {
    raw = raw.lastIndexOf(',') > raw.lastIndexOf('.') ? raw.replace(/\./g, '').replace(',', '.') : raw.replace(/,/g, '');
  } else if (/[.,]\d{3}$/.test(raw)) {
    raw = raw.replace(/[.,]/g, '');
  } else {
    raw = raw.replace(',', '.');
  }
  const amount = Number(raw);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const currencyMatch = source.match(/\b(USD|EUR|TRY|TL)\b|(\$)/i);
  const rawCurrency = currencyMatch ? (currencyMatch[1] || currencyMatch[2]) : 'TRY';
  const currency = rawCurrency === '$'
    ? 'USD'
    : (rawCurrency.toUpperCase() === 'TL' ? 'TRY' : rawCurrency.toUpperCase());
  return { amount, currency };
}

function validDateRange(exhibition) {
  const pattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!pattern.test(exhibition.date_start || '') || !pattern.test(exhibition.date_end || '')) return false;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const part = type => parts.find(item => item.type === type).value;
  const today = part('year') + '-' + part('month') + '-' + part('day');
  return today >= exhibition.date_start && today <= exhibition.date_end;
}

async function getPublishedArtwork(artworkId, slug) {
  const [exhibition, placementData, artwork] = await Promise.all([
    githubGetFile('content/exhibitions/' + slug + '/exhibition.json'),
    githubGetFile('content/exhibitions/' + slug + '/placement.json'),
    githubGetFile('content/artworks/' + artworkId + '.json')
  ]);
  if (!exhibition || exhibition.slug !== slug || exhibition.status !== 'en_ligne' || !validDateRange(exhibition)) {
    throw new Error('Cette exposition n’est plus disponible.');
  }
  if (!artwork || artwork.id !== artworkId || artwork.draft === true || (artwork.status && artwork.status !== 'disponible')) {
    throw new Error('Cette œuvre n’est pas disponible à la demande.');
  }
  const placements = placementData && Array.isArray(placementData.placements) ? placementData.placements : [];
  if (!placements.some(p => p && p.artwork_id === artworkId)) {
    throw new Error('Cette œuvre ne fait pas partie de cette exposition.');
  }
  return artwork;
}

module.exports = async function handleSalesRequests(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  if (req.method === 'POST') {
    try {
      const body = await readBody(req);
      // Champ piège anti-spam, invisible pour les visiteurs légitimes.
      if (clean(body.website || '', 200)) return send(res, 400, { error: 'Demande invalide.' });

      const type = clean(body.type, 20);
      const artworkId = clean(body.artwork_id, 80);
      const slug = clean(body.exhibition_slug, 100);
      if (!['commande', 'offre'].includes(type)) return send(res, 400, { error: 'Type de demande invalide.' });
      if (!/^art-[a-z0-9-]+$/.test(artworkId) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
        return send(res, 400, { error: 'Référence de l’œuvre invalide.' });
      }

      const customerName = clean(body.customer_name, 160);
      const customerPhone = clean(body.customer_phone, 40);
      const customerEmail = clean(body.customer_email, 254);
      const country = clean(body.country, 100);
      const city = clean(body.city, 100);
      const deliveryAddress = clean(body.delivery_address, 500);
      const customerMessage = clean(body.customer_message, 2000);

      if (!customerName || !customerPhone) return send(res, 400, { error: 'Votre nom et votre numéro de téléphone sont obligatoires.' });
      if (!/^\+?[0-9\s().-]{7,25}$/.test(customerPhone)) return send(res, 400, { error: 'Numéro de téléphone invalide. Indiquez l’indicatif du pays, par exemple +90.' });
      if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
        return send(res, 400, { error: 'Adresse e-mail invalide.' });
      }
      if (type === 'commande' && (!country || !city || !deliveryAddress)) {
        return send(res, 400, { error: 'Pour une commande, indiquez le pays, la ville et l’adresse de livraison.' });
      }

      const artwork = await getPublishedArtwork(artworkId, slug);
      let proposedPrice = null;
      let proposedCurrency = '';
      if (type === 'offre') {
        const discountPercent = Number(body.discount_percent);
        const basePrice = parsePriceInfo(artwork.price_info);
        if (![10, 20, 30].includes(discountPercent) || !basePrice) {
          return send(res, 400, { error: 'Palier de réduction ou prix de l’œuvre invalide.' });
        }
        proposedPrice = Math.round(basePrice.amount * (1 - discountPercent / 100) * 100) / 100;
        proposedCurrency = basePrice.currency;
      }
      const id = randomUUID();
      await queryDb(
        `INSERT INTO sales_requests (
          id, request_type, artwork_id, exhibition_slug, artwork_title, artist_name,
          artwork_price_info, customer_name, customer_phone, customer_email,
          country, city, delivery_address, proposed_price, proposed_currency,
          customer_message, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
          $11, $12, $13, $14, $15, $16, 'nouvelle', NOW(), NOW()
        )`,
        [
          id, type, artworkId, slug, artwork.title_fr || '', artwork.artist || '',
          artwork.price_info || '', customerName, customerPhone, customerEmail,
          country, city, deliveryAddress, proposedPrice, proposedCurrency,
          customerMessage
        ]
      );

      return send(res, 201, {
        success: true,
        requestId: id,
        message: type === 'commande'
          ? 'Votre demande de commande a bien été transmise à Signature Art Gallery.'
          : 'Votre offre a bien été transmise à Signature Art Gallery.'
      });
    } catch (error) {
      const knownMessages = [
        'Requête trop volumineuse.',
        'Format de requête invalide.',
        'Un champ dépasse la longueur autorisée.',
        'Cette exposition n’est plus disponible.',
        'Cette œuvre n’est pas disponible à la demande.',
        'Cette œuvre ne fait pas partie de cette exposition.'
      ];
      const rawMessage = error && typeof error.message === 'string' ? error.message : '';
      const isKnownValidation = knownMessages.includes(rawMessage);
      const validationMessages = [
        'Demande invalide.',
        'Type de demande invalide.',
        'Référence de l’œuvre invalide.',
        'Votre nom et votre numéro de téléphone sont obligatoires.',
        'Numéro de téléphone invalide. Indiquez l’indicatif du pays, par exemple +90.',
        'Adresse e-mail invalide.',
        'Pour une commande, indiquez le pays, la ville et l’adresse de livraison.',
        'Palier de réduction ou prix de l’œuvre invalide.'
      ];
      const isValidation = isKnownValidation || validationMessages.includes(rawMessage);
      return send(res, isValidation ? 400 : 500, {
        error: isValidation ? rawMessage : 'Impossible d’enregistrer votre demande. Veuillez réessayer.'
      });
    }
  }

  if (!isValidSession(req)) return send(res, 401, { error: 'Non connecté.' });

  if (req.method === 'GET') {
    try {
      const result = await queryDb(
        `SELECT id, request_type, artwork_id, exhibition_slug, artwork_title, artist_name,
                artwork_price_info, customer_name, customer_phone, customer_email,
                country, city, delivery_address, proposed_price, proposed_currency,
                customer_message, status, created_at, updated_at
         FROM sales_requests
         ORDER BY created_at DESC
         LIMIT 250`
      );
      return send(res, 200, { requests: result.rows || [] });
    } catch {
      return send(res, 500, { error: 'Impossible de charger les demandes.' });
    }
  }

  if (req.method === 'PATCH') {
    try {
      const body = await readBody(req);
      const id = clean(body.id, 40);
      const status = clean(body.status, 20);
      if (!/^[0-9a-f-]{36}$/i.test(id) || !STATUSES.includes(status)) {
        return send(res, 400, { error: 'Demande ou statut invalide.' });
      }
      const result = await queryDb(
        `UPDATE sales_requests
         SET status = $2, updated_at = NOW()
         WHERE id = $1
         RETURNING id, status`,
        [id, status]
      );
      if (!result.rows || !result.rows[0]) return send(res, 404, { error: 'Demande introuvable.' });
      return send(res, 200, { success: true, request: result.rows[0] });
    } catch {
      return send(res, 500, { error: 'Impossible de mettre à jour cette demande.' });
    }
  }

  res.setHeader('Allow', 'GET, POST, PATCH');
  return send(res, 405, { error: 'Méthode non autorisée.' });
};
    ? 'USD'
    : (rawCurrency.toUpperCase() === 'TL' ? 'TRY' : rawCurrency.toUpperCase());
  return { amount, currency };
}

function validDateRange(exhibition) {
  const pattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!pattern.test(exhibition.date_start || '') || !pattern.test(exhibition.date_end || '')) return false;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const part = type => parts.find(item => item.type === type).value;
  const today = part('year') + '-' + part('month') + '-' + part('day');
  return today >= exhibition.date_start && today <= exhibition.date_end;
}

async function getPublishedArtwork(artworkId, slug) {
  const [exhibition, placementData, artwork] = await Promise.all([
    githubGetFile('content/exhibitions/' + slug + '/exhibition.json'),
    githubGetFile('content/exhibitions/' + slug + '/placement.json'),
    githubGetFile('content/artworks/' + artworkId + '.json')
  ]);
  if (!exhibition || exhibition.slug !== slug || exhibition.status !== 'en_ligne' || !validDateRange(exhibition)) {
    throw new Error('Cette exposition n’est plus disponible.');
  }
  if (!artwork || artwork.id !== artworkId || artwork.draft === true || (artwork.status && artwork.status !== 'disponible')) {
    throw new Error('Cette œuvre n’est pas disponible à la demande.');
  }
  const placements = placementData && Array.isArray(placementData.placements) ? placementData.placements : [];
  if (!placements.some(p => p && p.artwork_id === artworkId)) {
    throw new Error('Cette œuvre ne fait pas partie de cette exposition.');
  }
  return artwork;
}

module.exports = async function handleSalesRequests(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  if (req.method === 'POST') {
    try {
      const body = await readBody(req);
      // Champ piège anti-spam, invisible pour les visiteurs légitimes.
      if (clean(body.website || '', 200)) return send(res, 400, { error: 'Demande invalide.' });

      const type = clean(body.type, 20);
      const artworkId = clean(body.artwork_id, 80);
      const slug = clean(body.exhibition_slug, 100);
      if (!['commande', 'offre'].includes(type)) return send(res, 400, { error: 'Type de demande invalide.' });
      if (!/^art-[a-z0-9-]+$/.test(artworkId) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
        return send(res, 400, { error: 'Référence de l’œuvre invalide.' });
      }

      const customerName = clean(body.customer_name, 160);
      const customerPhone = clean(body.customer_phone, 40);
      const customerEmail = clean(body.customer_email, 254);
      const country = clean(body.country, 100);
      const city = clean(body.city, 100);
      const deliveryAddress = clean(body.delivery_address, 500);
      const customerMessage = clean(body.customer_message, 2000);

      if (!customerName || !customerPhone) return send(res, 400, { error: 'Votre nom et votre numéro de téléphone sont obligatoires.' });
      if (!/^\+?[0-9\s().-]{7,25}$/.test(customerPhone)) return send(res, 400, { error: 'Numéro de téléphone invalide. Indiquez l’indicatif du pays, par exemple +90.' });
      if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
        return send(res, 400, { error: 'Adresse e-mail invalide.' });
      }
      if (type === 'commande' && (!country || !city || !deliveryAddress)) {
        return send(res, 400, { error: 'Pour une commande, indiquez le pays, la ville et l’adresse de livraison.' });
      }

      const artwork = await getPublishedArtwork(artworkId, slug);
      let proposedPrice = null;
      let proposedCurrency = '';
      if (type === 'offre') {
        const discountPercent = Number(body.discount_percent);
        const basePrice = parsePriceInfo(artwork.price_info);
        if (![10, 20, 30].includes(discountPercent) || !basePrice) {
          return send(res, 400, { error: 'Palier de réduction ou prix de l’œuvre invalide.' });
        }
        proposedPrice = Math.round(basePrice.amount * (1 - discountPercent / 100) * 100) / 100;
        proposedCurrency = basePrice.currency;
      }
      const id = randomUUID();
      await queryDb(
        `INSERT INTO sales_requests (
          id, request_type, artwork_id, exhibition_slug, artwork_title, artist_name,
          artwork_price_info, customer_name, customer_phone, customer_email,
          country, city, delivery_address, proposed_price, proposed_currency,
          customer_message, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
          $11, $12, $13, $14, $15, $16, 'nouvelle', NOW(), NOW()
        )`,
        [
          id, type, artworkId, slug, artwork.title_fr || '', artwork.artist || '',
          artwork.price_info || '', customerName, customerPhone, customerEmail,
          country, city, deliveryAddress, proposedPrice, proposedCurrency,
          customerMessage
        ]
      );

      return send(res, 201, {
        success: true,
        requestId: id,
        message: type === 'commande'
          ? 'Votre demande de commande a bien été transmise à Signature Art Gallery.'
          : 'Votre offre a bien été transmise à Signature Art Gallery.'
      });
    } catch (error) {
      const knownMessages = [
        'Requête trop volumineuse.',
        'Format de requête invalide.',
        'Un champ dépasse la longueur autorisée.',
        'Cette exposition n’est plus disponible.',
        'Cette œuvre n’est pas disponible à la demande.',
        'Cette œuvre ne fait pas partie de cette exposition.'
      ];
      const rawMessage = error && typeof error.message === 'string' ? error.message : '';
      const isKnownValidation = knownMessages.includes(rawMessage);
      const validationMessages = [
        'Demande invalide.',
        'Type de demande invalide.',
        'Référence de l’œuvre invalide.',
        'Votre nom et votre numéro de téléphone sont obligatoires.',
        'Numéro de téléphone invalide. Indiquez l’indicatif du pays, par exemple +90.',
        'Adresse e-mail invalide.',
        'Pour une commande, indiquez le pays, la ville et l’adresse de livraison.',
        'Palier de réduction ou prix de l’œuvre invalide.'
      ];
      const isValidation = isKnownValidation || validationMessages.includes(rawMessage);
      return send(res, isValidation ? 400 : 500, {
        error: isValidation ? rawMessage : 'Impossible d’enregistrer votre demande. Veuillez réessayer.'
      });
    }
  }

  if (!isValidSession(req)) return send(res, 401, { error: 'Non connecté.' });

  if (req.method === 'GET') {
    try {
      const result = await queryDb(
        `SELECT id, request_type, artwork_id, exhibition_slug, artwork_title, artist_name,
                artwork_price_info, customer_name, customer_phone, customer_email,
                country, city, delivery_address, proposed_price, proposed_currency,
                customer_message, status, created_at, updated_at
         FROM sales_requests
         ORDER BY created_at DESC
         LIMIT 250`
      );
      return send(res, 200, { requests: result.rows || [] });
    } catch {
      return send(res, 500, { error: 'Impossible de charger les demandes.' });
    }
  }

  if (req.method === 'PATCH') {
    try {
      const body = await readBody(req);
      const id = clean(body.id, 40);
      const status = clean(body.status, 20);
      if (!/^[0-9a-f-]{36}$/i.test(id) || !STATUSES.includes(status)) {
        return send(res, 400, { error: 'Demande ou statut invalide.' });
      }
      const result = await queryDb(
        `UPDATE sales_requests
         SET status = $2, updated_at = NOW()
         WHERE id = $1
         RETURNING id, status`,
        [id, status]
      );
      if (!result.rows || !result.rows[0]) return send(res, 404, { error: 'Demande introuvable.' });
      return send(res, 200, { success: true, request: result.rows[0] });
    } catch {
      return send(res, 500, { error: 'Impossible de mettre à jour cette demande.' });
    }
  }

  res.setHeader('Allow', 'GET, POST, PATCH');
  return send(res, 405, { error: 'Méthode non autorisée.' });
};