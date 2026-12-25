// api/public-gallery.js — Données publiques en lecture seule d'une exposition publiée et dans ses dates.
const { githubGetFile } = require('./_github');

module.exports = async (req, res) => {
  if (req.query && ['shop-dashboard', 'shop-artists', 'shop-collectors'].includes(req.query.action)) {
    return require('./_shop-dashboard')(req, res);
  }

  // Les demandes de commande/offre partagent cette route pour respecter la limite Hobby de Vercel.
  if (req.method !== 'GET' || (req.query && req.query.action === 'sales')) {
    const handleSalesRequests = require('./_sales-requests');
    return handleSalesRequests(req, res);
  }

  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Méthode non autorisée.' });
    return;
  }

  const slug = req.query && req.query.slug;
  if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    res.status(400).json({ error: 'Identifiant d’exposition invalide.' });
    return;
  }

  try {
    const exhibition = await githubGetFile('content/exhibitions/' + slug + '/exhibition.json');
    if (!exhibition || exhibition.slug !== slug || exhibition.status !== 'en_ligne' || exhibition.type === 'physique') {
      res.status(404).json({ error: 'Cette exposition n’est pas disponible.' });
      return;
    }

    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    if (!datePattern.test(exhibition.date_start || '') || !datePattern.test(exhibition.date_end || '')) {
      res.status(404).json({ error: 'Les dates de cette exposition ne sont pas valides.' });
      return;
    }
    const dateParts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const datePart = type => dateParts.find(part => part.type === type).value;
    const today = datePart('year') + '-' + datePart('month') + '-' + datePart('day');
    if (today < exhibition.date_start) {
      res.status(404).json({ error: "Cette exposition n'a pas encore commencé. Merci de consulter ses détails et sa date d'ouverture." });
      return;
    }
    if (today > exhibition.date_end) {
      res.status(404).json({ error: "La date de cette exposition a expiré. Merci de consulter les détails de cette exposition ou de découvrir une autre exposition actuellement publique." });
      return;
    }

    const placementData = await githubGetFile('content/exhibitions/' + slug + '/placement.json');
    const sourcePlacements = Array.isArray(placementData && placementData.placements) ? placementData.placements : [];
    const ids = [...new Set(sourcePlacements.map(p => p && p.artwork_id).filter(id => typeof id === 'string' && /^art-[a-z0-9-]+$/.test(id)))];
    const records = await Promise.all(ids.map(id => githubGetFile('content/artworks/' + id + '.json')));
    const artworks = [];
    const allowedIds = new Set();

    for (const artwork of records) {
      if (!artwork || !artwork.id || artwork.draft === true) continue;
      allowedIds.add(artwork.id);
      artworks.push({
        id: artwork.id,
        artist: artwork.artist || '',
        title_fr: artwork.title_fr || '',
        title_tr: artwork.title_tr || '',
        desc_fr: artwork.desc_fr || '',
        desc_tr: artwork.desc_tr || '',
        shape: artwork.shape || 'rectangulaire',
        height_cm: artwork.height_cm || null,
        width_cm: artwork.width_cm || null,
        diameter_cm: artwork.diameter_cm || null,
        orientation: artwork.orientation || '',
        category: artwork.category || 'moyen',
        technique: artwork.technique || '',
        technique_tr: artwork.technique_tr || '',
        year: artwork.year || '',
        price_info: artwork.price_info || '',
        status: artwork.status || 'disponible',
        image: artwork.image || ''
      });
    }

    const placements = sourcePlacements.filter(p => p && allowedIds.has(p.artwork_id) &&
      ['room1', 'room2'].includes(p.room) &&
      ['south', 'west', 'east', 'north'].includes(p.wall) &&
      Number.isFinite(Number(p.position_m)));

    res.status(200).json({
      exhibition: {
        slug: exhibition.slug,
        title: exhibition.title || '',
        title_tr: exhibition.title_tr || '',
        artists: Array.isArray(exhibition.artists) ? exhibition.artists : [],
        curatorial_text_fr: exhibition.curatorial_text_fr || '',
        curatorial_text_tr: exhibition.curatorial_text_tr || '',
        date_start: exhibition.date_start,
        date_end: exhibition.date_end,
        cover_image: exhibition.cover_image || ''
      },
      artworks,
      placements
    });
  } catch (err) {
    res.status(500).json({ error: 'Impossible de charger cette exposition.' });
  }
};
