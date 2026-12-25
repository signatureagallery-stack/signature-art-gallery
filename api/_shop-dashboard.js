const { isValidSession } = require('./_auth');
const { queryDb } = require('./_db-candidatures');
const { githubListFiles, githubGetFile } = require('./_github');
function send(res, status, payload) { return res.status(status).json(payload); }
async function getProducts() {
  const files = await githubListFiles('content/products');
  const jsonFiles = (Array.isArray(files) ? files : []).filter(file => file && file.name && file.name.endsWith('.json'));
  const products = await Promise.all(jsonFiles.map(file => githubGetFile('content/products/' + file.name)));
  return products.filter(Boolean);
}
module.exports = async function shopDashboard(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (!isValidSession(req)) return send(res, 401, { error: 'Non connecté.' });
  if (req.method !== 'GET') return send(res, 405, { error: 'Méthode non autorisée.' });
  const action = String((req.query && req.query.action) || '');
  try {
    if (action === 'shop-dashboard') {
      const [artistResult, salesResult, products] = await Promise.all([
        queryDb(\`SELECT COUNT(*)::integer AS count FROM candidatures WHERE status = 'submitted'\`),
        queryDb(\`SELECT
          COUNT(*) FILTER (WHERE request_type = 'commande')::integer AS purchase_requests,
          COUNT(*) FILTER (WHERE request_type = 'offre')::integer AS offers,
          COUNT(*) FILTER (WHERE status = 'terminee')::integer AS completed_sales,
          COUNT(DISTINCT COALESCE(NULLIF(LOWER(TRIM(customer_email)), ''), NULLIF(regexp_replace(customer_phone, '[^0-9]', '', 'g'), '')))::integer AS collector_contacts
          FROM sales_requests\`),
        getProducts()
      ]);
      const sales = (salesResult.rows && salesResult.rows[0]) || {};
      return send(res, 200, { stats: {
        artists: Number((artistResult.rows && artistResult.rows[0] && artistResult.rows[0].count) || 0),
        collectors: Number(sales.collector_contacts || 0),
        available: products.filter(p => String(p.status || 'disponible').toLowerCase() === 'disponible').length,
        sold: products.filter(p => String(p.status || '').toLowerCase() === 'vendu').length,
        purchaseRequests: Number(sales.purchase_requests || 0),
        offers: Number(sales.offers || 0),
        sales: Number(sales.completed_sales || 0),
        salesAmount: null
      }});
    }
    if (action === 'shop-artists') {
      const result = await queryDb(\`SELECT id, lang, full_name, phone, email, instagram, payment_status, payment_confirmed, submitted_at
        FROM candidatures WHERE status = 'submitted'
        ORDER BY submitted_at DESC NULLS LAST LIMIT 1000\`);
      return send(res, 200, { artists: result.rows || [] });
    }
    if (action === 'shop-collectors') {
      const result = await queryDb(\`WITH ranked AS (
        SELECT id, customer_name, customer_phone, customer_email, country, city, created_at,
          COALESCE(NULLIF(LOWER(TRIM(customer_email)), ''),
          NULLIF(regexp_replace(customer_phone, '[^0-9]', '', 'g'), ''), id::text) AS contact_key,
          ROW_NUMBER() OVER (PARTITION BY COALESCE(NULLIF(LOWER(TRIM(customer_email)), ''),
          NULLIF(regexp_replace(customer_phone, '[^0-9]', '', 'g'), ''), id::text)
          ORDER BY created_at DESC) AS row_number
        FROM sales_requests
      )
      SELECT id, customer_name, customer_phone, customer_email, country, city, created_at
      FROM ranked WHERE row_number = 1 ORDER BY created_at DESC LIMIT 1000\`);
      return send(res, 200, { collectors: result.rows || [] });
    }
    return send(res, 400, { error: 'Action inconnue.' });
  } catch (error) {
    console.error('[shop-dashboard] Lecture des données impossible.');
    return send(res, 500, { error: 'Impossible de charger les données de Signature Art Shop.' });
  }
};
