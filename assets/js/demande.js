document.addEventListener('DOMContentLoaded', async () => {
  const tr = document.documentElement.lang === 'tr';
  const params = new URLSearchParams(location.search);
  const type = params.get('type');
  const artworkId = params.get('artwork');
  const exhibitionSlug = params.get('exhibition');
  const form = document.getElementById('sales-form');
  const status = document.getElementById('status');
  const button = document.getElementById('submit-button');
  const text = tr ? {
    order:'Sipariş talebi', offer:'Teklif ver', orderIntro:'Sipariş talebiniz Signature Art Gallery ekibine iletilecektir.', offerIntro:'Teklifiniz doğrudan Signature Art Gallery ekibine iletilecektir.',
    details:'İletişim bilgileriniz', delivery:'Teslimat bilgileri', proposal:'Fiyat teklifiniz', name:'Ad soyad *', phone:'Ülke koduyla telefon *', email:'E-posta (isteğe bağlı)',
    country:'Ülke *', city:'Şehir *', address:'Teslimat adresi *', amount:'Teklif tutarı', currency:'Para birimi', discount:'İndirim oranı *', message:'Ek mesaj (isteğe bağlı)',
    sendOrder:'Sipariş talebini gönder', sendOffer:'Teklifimi gönder', sending:'Gönderiliyor…', success:'Talebiniz Signature Art Gallery’ye iletildi. İlginiz için teşekkür ederiz.',
    error:'Talebiniz gönderilemedi. Lütfen tekrar deneyin.', unavailable:'Bu eser artık talep edilemiyor.', invalid:'Talep bağlantısı geçersiz.',
    price:'Fiyat / ticari bilgi', back:'← Galeriye dön', technique:'Teknik', dimensions:'Ölçüler'
  } : {
    order:'Demande de commande', offer:'Faire une offre', orderIntro:'Votre demande de commande sera transmise à Signature Art Gallery.', offerIntro:'Votre proposition sera transmise directement à Signature Art Gallery.',
    details:'Vos coordonnées', delivery:'Informations de livraison', proposal:'Votre proposition', name:'Nom complet *', phone:'Téléphone avec indicatif *', email:'E-mail (facultatif)',
    country:'Pays *', city:'Ville *', address:'Adresse de livraison *', amount:'Montant proposé', currency:'Devise', discount:'Palier de réduction *', message:'Message complémentaire (facultatif)',
    sendOrder:'Envoyer ma demande', sendOffer:'Envoyer mon offre', sending:'Envoi en cours…', success:'Votre demande a bien été transmise à Signature Art Gallery. Merci pour votre intérêt.',
    error:'Votre demande n’a pas pu être envoyée. Veuillez réessayer.', unavailable:'Cette œuvre ne peut plus faire l’objet d’une demande.', invalid:'Le lien de demande est invalide.',
    price:'Prix / information commerciale', back:'← Retour à la galerie', technique:'Technique', dimensions:'Dimensions'
  };
  if (!['commande','offre'].includes(type) || !artworkId || !exhibitionSlug) {
    document.getElementById('page-title').textContent = text.invalid;
    document.getElementById('page-intro').textContent = '';
    return;
  }
  document.getElementById('page-title').textContent = type === 'commande' ? text.order : text.offer;
  document.getElementById('page-intro').textContent = type === 'commande' ? text.orderIntro : text.offerIntro;
  document.getElementById('back-link').textContent = text.back;
  document.getElementById('back-link').href = '/galerie-virtuelle.html?slug=' + encodeURIComponent(exhibitionSlug) + '&lang=' + (tr ? 'tr' : 'fr');
  document.getElementById('form-heading').textContent = text.details;
  document.getElementById('delivery-heading').textContent = text.delivery;
  document.getElementById('offer-heading').textContent = text.proposal;
  document.getElementById('label-name').textContent = text.name;
  document.getElementById('label-phone').textContent = text.phone;
  document.getElementById('label-email').textContent = text.email;
  document.getElementById('label-country').textContent = text.country;
  document.getElementById('label-city').textContent = text.city;
  document.getElementById('label-address').textContent = text.address;
  document.getElementById('label-proposed-price').textContent = text.amount;
  document.getElementById('label-currency').textContent = text.currency;
  document.getElementById('label-discount').textContent = text.discount;
  document.getElementById('label-message').textContent = text.message;
  document.getElementById('submit-button').textContent = type === 'commande' ? text.sendOrder : text.sendOffer;
  document.getElementById('delivery-fields').style.display = type === 'commande' ? 'block' : 'none';
  document.getElementById('offer-fields').style.display = type === 'offre' ? 'block' : 'none';
  ['country','city','delivery-address'].forEach(id => document.getElementById(id).required = type === 'commande');
  document.getElementById('discount-tier').required = type === 'offre';
  document.getElementById('proposed-price').readOnly = true;
  document.getElementById('proposed-currency').disabled = true;

  try {
    const response = await fetch('/api/public-gallery?slug=' + encodeURIComponent(exhibitionSlug));
    const data = await response.json();
    if (!response.ok) throw new Error(text.unavailable);
    const artwork = (data.artworks || []).find(item => item.id === artworkId && item.status === 'disponible');
    if (!artwork) throw new Error(text.unavailable);
    document.getElementById('art-image').src = artwork.image ? '/assets/images/artworks/' + encodeURIComponent(artwork.image) : '';
    document.getElementById('art-image').alt = artwork.title_fr || '';
    document.getElementById('art-artist').textContent = artwork.artist || '';
    document.getElementById('art-title').textContent = tr ? (artwork.title_tr || artwork.title_fr || '') : (artwork.title_fr || '');
    const dims = artwork.shape === 'ronde' ? '⌀ ' + artwork.diameter_cm + ' cm' : artwork.width_cm + ' × ' + artwork.height_cm + ' cm';
    document.getElementById('art-dimensions').textContent = text.dimensions + ' : ' + dims;
    const artworkTechnique = tr ? (artwork.technique_tr || artwork.technique || '') : (artwork.technique || '');
    document.getElementById('art-technique').textContent = artworkTechnique ? text.technique + ' : ' + artworkTechnique : '';
    const artworkPrice = String(artwork.price_info || '').trim();
    const priceCurrencyMatch = artworkPrice.match(/\b(USD|EUR|TRY|TL)\b|\$/i);
    const priceCurrency = priceCurrencyMatch ? (priceCurrencyMatch[1] === '$' ? 'USD' : (priceCurrencyMatch[1].toUpperCase() === 'TL' ? 'TRY' : priceCurrencyMatch[1].toUpperCase())) : 'TRY';
    const currencySelect = document.getElementById('proposed-currency');
    currencySelect.innerHTML = '';
    const currencyOption = document.createElement('option');
    currencyOption.value = priceCurrency;
    currencyOption.textContent = priceCurrency === 'TRY' ? 'TRY — Türk lirası' : priceCurrency;
    currencySelect.append(currencyOption);
    function parseArtworkPrice(value) {
      let raw = (String(value || '').match(/[0-9][0-9.,\\s]*/)?.[0] || '').replace(/\\s/g, '');
      if (!raw) return null;
      if (raw.includes('.') && raw.includes(',')) {
        raw = raw.lastIndexOf(',') > raw.lastIndexOf('.') ? raw.replace(/\\./g, '').replace(',', '.') : raw.replace(/,/g, '');
      } else if (/[.,]\\d{3}$/.test(raw)) {
        raw = raw.replace(/[.,]/g, '');
      } else {
        raw = raw.replace(',', '.');
      }
      const amount = Number(raw);
      return Number.isFinite(amount) && amount > 0 ? amount : null;
    }
    const basePrice = parseArtworkPrice(artworkPrice);
    const discountSelect = document.getElementById('discount-tier');
    const proposedInput = document.getElementById('proposed-price');
    function updateOfferAmount() {
      const rate = Number(discountSelect.value);
      proposedInput.value = basePrice && [10, 20, 30].includes(rate)
        ? (basePrice * (1 - rate / 100)).toLocaleString(tr ? 'tr-TR' : 'fr-FR', { maximumFractionDigits: 2 })
        : '';
    }
    discountSelect.addEventListener('change', updateOfferAmount);
    updateOfferAmount();
    if (!basePrice && type === 'offre') {
      discountSelect.disabled = true;
      document.getElementById('page-intro').textContent = tr
        ? 'Bu eser için çevrimiçi teklif verilemiyor. Lütfen Signature Art Gallery ile iletişime geçin.'
        : 'Une offre en ligne n’est pas disponible pour cette œuvre. Veuillez contacter Signature Art Gallery.';
    }
    const displayedPrice = artworkPrice
      ? (/^[\d\s.,]+$/.test(artworkPrice) ? artworkPrice + ' TL' : artworkPrice)
      : (tr ? 'Talep üzerine' : 'Sur demande');
    document.getElementById('art-price').textContent = text.price + ' : ' + displayedPrice;
    document.getElementById('artwork-card').style.display = 'grid';
    form.style.display = 'block';
  } catch (error) {
    document.getElementById('page-title').textContent = text.unavailable;
    document.getElementById('page-intro').textContent = error.message || text.unavailable;
    return;
  }

  function showSuccessModal() {
    const overlay = document.createElement('div');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'sales-success-title');
    Object.assign(overlay.style, {
      position:'fixed', inset:'0', zIndex:'9999', display:'flex',
      alignItems:'center', justifyContent:'center', padding:'22px',
      background:'rgba(11,11,12,.72)', backdropFilter:'blur(4px)'
    });
    const panel = document.createElement('div');
    Object.assign(panel.style, {
      width:'100%', maxWidth:'480px', padding:'38px 30px',
      background:'#fff', textAlign:'center', boxShadow:'0 20px 70px rgba(0,0,0,.25)'
    });
    const mark = document.createElement('div');
    mark.textContent = '✓';
    Object.assign(mark.style, {fontSize:'34px', color:'#e2087a', marginBottom:'14px'});
    const title = document.createElement('h2');
    title.id = 'sales-success-title';
    title.textContent = tr ? 'Talebiniz iletildi' : 'Demande transmise';
    Object.assign(title.style, {font:'500 27px Georgia,serif', marginBottom:'14px'});
    const message = document.createElement('p');
    message.textContent = tr
      ? 'Talebiniz Signature Art Gallery’ye iletildi. Ekibimiz, detayları teyit etmek için sizinle iletişime geçecektir.'
      : 'Votre demande a été transmise. Signature Art Gallery vous contactera pour confirmer les modalités.';
    Object.assign(message.style, {font:'14px/1.7 Arial,sans-serif', color:'#555', marginBottom:'26px'});
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = tr ? 'Kapat' : 'Fermer';
    Object.assign(close.style, {background:'#e2087a', color:'#fff', border:'0', padding:'13px 28px', cursor:'pointer', font:'11px Arial,sans-serif', letterSpacing:'1px', textTransform:'uppercase'});
    close.addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', event => { if (event.target === overlay) overlay.remove(); });
    panel.append(mark,title,message,close);
    overlay.append(panel);
    document.body.append(overlay);
    close.focus();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    button.disabled = true;
    button.textContent = text.sending;
    status.className = '';
    status.textContent = text.sending;
    const payload = {
      type, artwork_id: artworkId, exhibition_slug: exhibitionSlug,
      customer_name: document.getElementById('customer-name').value.trim(),
      customer_phone: document.getElementById('customer-phone').value.trim(),
      customer_email: document.getElementById('customer-email').value.trim(),
      country: document.getElementById('country').value.trim(),
      city: document.getElementById('city').value.trim(),
      delivery_address: document.getElementById('delivery-address').value.trim(),
      discount_percent: document.getElementById('discount-tier').value,
      customer_message: document.getElementById('customer-message').value.trim(),
      website: document.getElementById('website').value
    };
    try {
      const response = await fetch('/api/public-gallery', {
        method:'POST', headers:{'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify(payload)
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error || text.error);
      status.textContent = '';
      form.querySelectorAll('input,textarea,select,button').forEach(el => el.disabled = true);
      showSuccessModal();
    } catch (error) {
      status.className = 'error';
      status.textContent = error.message || text.error;
      button.disabled = false;
      button.textContent = type === 'commande' ? text.sendOrder : text.sendOffer;
    }
  });
}); ? 'USD' : (priceCurrencyMatch[1].toUpperCase() === 'TL' ? 'TRY' : priceCurrencyMatch[1].toUpperCase())) : 'TRY';
    const currencySelect = document.getElementById('proposed-currency');
    currencySelect.innerHTML = '';
    const currencyOption = document.createElement('option');
    currencyOption.value = priceCurrency;
    currencyOption.textContent = priceCurrency === 'TRY' ? 'TRY — Türk lirası' : priceCurrency;
    currencySelect.append(currencyOption);
    function parseArtworkPrice(value) {
      let raw = (String(value || '').match(/[0-9][0-9.,\\s]*/)?.[0] || '').replace(/\\s/g, '');
      if (!raw) return null;
      if (raw.includes('.') && raw.includes(',')) {
        raw = raw.lastIndexOf(',') > raw.lastIndexOf('.') ? raw.replace(/\\./g, '').replace(',', '.') : raw.replace(/,/g, '');
      } else if (/[.,]\\d{3}$/.test(raw)) {
        raw = raw.replace(/[.,]/g, '');
      } else {
        raw = raw.replace(',', '.');
      }
      const amount = Number(raw);
      return Number.isFinite(amount) && amount > 0 ? amount : null;
    }
    const basePrice = parseArtworkPrice(artworkPrice);
    const discountSelect = document.getElementById('discount-tier');
    const proposedInput = document.getElementById('proposed-price');
    function updateOfferAmount() {
      const rate = Number(discountSelect.value);
      proposedInput.value = basePrice && [10, 20, 30].includes(rate)
        ? (basePrice * (1 - rate / 100)).toLocaleString(tr ? 'tr-TR' : 'fr-FR', { maximumFractionDigits: 2 })
        : '';
    }
    discountSelect.addEventListener('change', updateOfferAmount);
    updateOfferAmount();
    if (!basePrice && type === 'offre') {
      discountSelect.disabled = true;
      document.getElementById('page-intro').textContent = tr
        ? 'Bu eser için çevrimiçi teklif verilemiyor. Lütfen Signature Art Gallery ile iletişime geçin.'
        : 'Une offre en ligne n’est pas disponible pour cette œuvre. Veuillez contacter Signature Art Gallery.';
    }
    const displayedPrice = artworkPrice
      ? (/^[\d\s.,]+$/.test(artworkPrice) ? artworkPrice + ' TL' : artworkPrice)
      : (tr ? 'Talep üzerine' : 'Sur demande');
    document.getElementById('art-price').textContent = text.price + ' : ' + displayedPrice;
    document.getElementById('artwork-card').style.display = 'grid';
    form.style.display = 'block';
  } catch (error) {
    document.getElementById('page-title').textContent = text.unavailable;
    document.getElementById('page-intro').textContent = error.message || text.unavailable;
    return;
  }

  function showSuccessModal() {
    const overlay = document.createElement('div');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'sales-success-title');
    Object.assign(overlay.style, {
      position:'fixed', inset:'0', zIndex:'9999', display:'flex',
      alignItems:'center', justifyContent:'center', padding:'22px',
      background:'rgba(11,11,12,.72)', backdropFilter:'blur(4px)'
    });
    const panel = document.createElement('div');
    Object.assign(panel.style, {
      width:'100%', maxWidth:'480px', padding:'38px 30px',
      background:'#fff', textAlign:'center', boxShadow:'0 20px 70px rgba(0,0,0,.25)'
    });
    const mark = document.createElement('div');
    mark.textContent = '✓';
    Object.assign(mark.style, {fontSize:'34px', color:'#e2087a', marginBottom:'14px'});
    const title = document.createElement('h2');
    title.id = 'sales-success-title';
    title.textContent = tr ? 'Talebiniz iletildi' : 'Demande transmise';
    Object.assign(title.style, {font:'500 27px Georgia,serif', marginBottom:'14px'});
    const message = document.createElement('p');
    message.textContent = tr
      ? 'Talebiniz Signature Art Gallery’ye iletildi. Ekibimiz, detayları teyit etmek için sizinle iletişime geçecektir.'
      : 'Votre demande a été transmise. Signature Art Gallery vous contactera pour confirmer les modalités.';
    Object.assign(message.style, {font:'14px/1.7 Arial,sans-serif', color:'#555', marginBottom:'26px'});
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = tr ? 'Kapat' : 'Fermer';
    Object.assign(close.style, {background:'#e2087a', color:'#fff', border:'0', padding:'13px 28px', cursor:'pointer', font:'11px Arial,sans-serif', letterSpacing:'1px', textTransform:'uppercase'});
    close.addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', event => { if (event.target === overlay) overlay.remove(); });
    panel.append(mark,title,message,close);
    overlay.append(panel);
    document.body.append(overlay);
    close.focus();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    button.disabled = true;
    button.textContent = text.sending;
    status.className = '';
    status.textContent = text.sending;
    const payload = {
      type, artwork_id: artworkId, exhibition_slug: exhibitionSlug,
      customer_name: document.getElementById('customer-name').value.trim(),
      customer_phone: document.getElementById('customer-phone').value.trim(),
      customer_email: document.getElementById('customer-email').value.trim(),
      country: document.getElementById('country').value.trim(),
      city: document.getElementById('city').value.trim(),
      delivery_address: document.getElementById('delivery-address').value.trim(),
      discount_percent: document.getElementById('discount-tier').value,
      customer_message: document.getElementById('customer-message').value.trim(),
      website: document.getElementById('website').value
    };
    try {
      const response = await fetch('/api/public-gallery', {
        method:'POST', headers:{'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify(payload)
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error || text.error);
      status.textContent = '';
      form.querySelectorAll('input,textarea,select,button').forEach(el => el.disabled = true);
      showSuccessModal();
    } catch (error) {
      status.className = 'error';
      status.textContent = error.message || text.error;
      button.disabled = false;
      button.textContent = type === 'commande' ? text.sendOrder : text.sendOffer;
    }
  });
});