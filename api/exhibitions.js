// api/exhibitions.js — Liste et suppression des expositions. Auth requise.
const { isValidSession } = require('./_auth');
const { githubListFiles, githubGetFile, githubDeleteFile } = require('./_github');

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

module.exports = async (req, res) => {
  if (!isValidSession(req)) {
    res.status(401).json({ error: 'Non connecté.' });
    return;
  }

  if (req.method === 'GET') {
    try {
      const dirs = await githubListFiles('content/exhibitions');
      const exhibitions = [];
      for (const d of dirs) {
        if (d.type !== 'dir') continue;
        const data = await githubGetFile(`content/exhibitions/${d.name}/exhibition.json`);
        if (data) exhibitions.push(data);
      }
      exhibitions.sort((a, b) => new Date(b.date_start || 0) - new Date(a.date_start || 0));
      res.status(200).json({ exhibitions });
    } catch (err) {
      res.status(500).json({ error: 'Erreur serveur : ' + err.message });
    }
    return;
  }

  if (req.method === 'DELETE') {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
      const confirmation = typeof body.confirmSlug === 'string' ? body.confirmSlug.trim() : '';

      if (!SLUG_REGEX.test(slug) || confirmation !== slug) {
        res.status(400).json({ error: 'Confirmation invalide. Le slug exact de l’exposition est requis.' });
        return;
      }

      const jsonPath = `content/exhibitions/${slug}/exhibition.json`;
      const exhibition = await githubGetFile(jsonPath);
      if (!exhibition || exhibition.slug !== slug) {
        res.status(404).json({ error: 'Exposition introuvable ou slug incohérent.' });
        return;
      }

      // Suppression ciblée : les œuvres du catalogue ne sont jamais touchées.
      // On retire d'abord les données de placement et les pages/données générées,
      // puis la couverture et enfin le fichier maître de l'exposition.
      const paths = [
        `content/exhibitions/${slug}/placement.json`,
        `assets/data/expositions/${slug}.json`,
        `expositions/${slug}.html`,
        `tr/expositions/${slug}.html`,
      ];

      const cover = typeof exhibition.cover_image === 'string' ? exhibition.cover_image : '';
      if (cover && !cover.includes('/') && !cover.includes('\\') && cover !== '.' && cover !== '..') {
        const base = cover.replace(/\.[^.]+$/, '');
        paths.push(
          `assets/images/expositions/optimized/${base}.webp`,
          `assets/images/expositions/optimized/${base}-thumb.webp`,
          `assets/images/expositions/${cover}`
        );
      }

      for (const path of paths) {
        await githubDeleteFile(path, `Suppression exposition ${slug} — nettoyage des données associées`);
      }
      await githubDeleteFile(jsonPath, `Suppression définitive exposition : ${slug}`);

      res.status(200).json({
        ok: true,
        slug,
        message: 'Exposition supprimée. Les œuvres du catalogue ont été conservées.'
      });
    } catch (err) {
      res.status(500).json({ error: 'Suppression incomplète : ' + err.message });
    }
    return;
  }

  res.setHeader('Allow', 'GET, DELETE');
  res.status(405).json({ error: 'Méthode non autorisée' });
};
