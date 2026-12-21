document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('candidature-form');
  if (!form) return;

  const list = document.getElementById('artworks-list');
  const template = document.getElementById('artwork-template');
  const addButton = document.getElementById('add-artwork');
  const feeValue = document.getElementById('fee-value');
  const feeNote = document.getElementById('fee-note');
  const status = document.getElementById('form-status');
  const submitButton = document.getElementById('submit-btn');
  const lang = form.querySelector('[name="lang"]').value;
  const isTr = lang === 'tr';
  const MAX_ARTWORKS = 6;
  const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
  const MAX_FILE_BYTES = Math.floor(3.5 * 1024 * 1024);
  let submitted = false;

  const messages = isTr ? {
    add: 'En fazla 6 eser ekleyebilirsiniz.',
    remove: 'En az 1 eser eklemelisiniz.',
    size: 'Tüm dosyaların toplam boyutu 4 MB’ı aşmamalıdır.',
    oneSize: 'Her dosya en fazla 3,5 MB olabilir.',
    required: 'Lütfen zorunlu alanları ve her eser görselini kontrol edin.',
    sending: 'Başvurunuz gönderiliyor…',
    success: 'Başvurunuz alındı. Başvuru numaranız: ',
    fee: n => n <= 3 ? '1–3 eser · 2.500 TL' : '4–6 eser · 4.800 TL',
    error: 'Başvuru gönderilemedi. Lütfen tekrar deneyin.',
    removeButton: 'Sil'
  } : {
    add: 'Vous pouvez ajouter 6 œuvres au maximum.',
    remove: 'Vous devez présenter au moins 1 œuvre.',
    size: 'La taille cumulée de tous les fichiers ne doit pas dépasser 4 Mo.',
    oneSize: 'Chaque fichier doit peser 3,5 Mo maximum.',
    required: 'Vérifiez les champs obligatoires et l’image de chaque œuvre.',
    sending: 'Envoi de votre candidature…',
    success: 'Votre candidature a été reçue. Numéro de dossier : ',
    fee: n => n <= 3 ? '1 à 3 œuvres · 2 500 TL' : '4 à 6 œuvres · 4 800 TL',
    error: 'La candidature n’a pas pu être envoyée. Veuillez réessayer.',
    removeButton: 'Supprimer'
  };

  function artworkCards() {
    return Array.from(list.querySelectorAll('.artwork-card'));
  }

  function refresh() {
    const cards = artworkCards();
    cards.forEach((card, index) => {
      card.querySelector('.artwork-number').textContent = String(index + 1);
      card.querySelector('.remove-artwork').disabled = cards.length === 1;
      card.querySelector('.remove-artwork').textContent = messages.removeButton;
    });
    addButton.disabled = cards.length >= MAX_ARTWORKS;
    const fee = cards.length <= 3 ? 2500 : 4800;
    feeValue.textContent = fee.toLocaleString(isTr ? 'tr-TR' : 'fr-FR') + ' TL';
    feeNote.textContent = messages.fee(cards.length);
  }

  function addArtwork() {
    if (artworkCards().length >= MAX_ARTWORKS) {
      status.textContent = messages.add;
      status.className = 'form-status error';
      return;
    }
    const fragment = template.content.cloneNode(true);
    const card = fragment.querySelector('.artwork-card');
    card.querySelectorAll('[data-field]').forEach(input => {
      input.dataset.fieldName = input.dataset.field;
      input.name = 'artwork-field-' + input.dataset.field;
    });
    card.querySelector('.remove-artwork').addEventListener('click', () => {
      if (artworkCards().length <= 1) {
        status.textContent = messages.remove;
        status.className = 'form-status error';
        return;
      }
      card.remove();
      refresh();
    });
    list.appendChild(fragment);
    refresh();
  }

  function selectedFiles() {
    const files = [];
    const pdf = document.getElementById('c-pdf').files[0];
    if (pdf) files.push(pdf);
    artworkCards().forEach(card => {
      const file = card.querySelector('[data-field="image"]').files[0];
      if (file) files.push(file);
    });
    return files;
  }

  function validateUploads() {
    let total = 0;
    for (const file of selectedFiles()) {
      if (file.size > MAX_FILE_BYTES) throw new Error(messages.oneSize);
      total += file.size;
    }
    if (total > MAX_TOTAL_BYTES) throw new Error(messages.size);
  }

  addButton.addEventListener('click', addArtwork);
  addArtwork();

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submitted) return;
    status.textContent = '';
    status.className = 'form-status';

    if (!form.reportValidity()) {
      status.textContent = messages.required;
      status.classList.add('error');
      return;
    }

    let total = 0;
    try {
      validateUploads();
      const cards = artworkCards();
      const artworks = cards.map(card => ({
        title: card.querySelector('[data-field="title"]').value.trim(),
        dimensions: card.querySelector('[data-field="dimensions"]').value.trim(),
        technique: card.querySelector('[data-field="technique"]').value.trim(),
        year: card.querySelector('[data-field="year"]').value.trim(),
        price: card.querySelector('[data-field="price"]').value.trim()
      }));
      const body = new FormData();
      body.append('lang', lang);
      body.append('full_name', document.getElementById('c-nom').value.trim());
      body.append('phone', document.getElementById('c-tel').value.trim());
      body.append('email', document.getElementById('c-email').value.trim());
      body.append('instagram', document.getElementById('c-insta').value.trim());
      body.append('portfolio_url', document.getElementById('c-portfolio').value.trim());
      body.append('cv_narrative', document.getElementById('c-cv').value.trim());
      body.append('manifesto', document.getElementById('c-manifeste').value.trim());
      body.append('artworks', JSON.stringify(artworks));
      body.append('submission_id', crypto.randomUUID());
      cards.forEach((card, index) => {
        body.append('artwork_' + index, card.querySelector('[data-field="image"]').files[0]);
      });
      const pdf = document.getElementById('c-pdf').files[0];
      if (pdf) body.append('portfolio_pdf', pdf);

      submitted = true;
      submitButton.disabled = true;
      addButton.disabled = true;
      submitButton.textContent = messages.sending;
      status.textContent = messages.sending;
      status.classList.add('sending');

      const response = await fetch('/api/candidatures', {
        method: 'POST',
        body,
        headers: { Accept: 'application/json' }
      });
      let result = {};
      try { result = await response.json(); } catch (_) {}
      if (!response.ok || !result.success) {
        throw new Error(result.error || messages.error);
      }

      form.querySelectorAll('input, textarea, button').forEach(el => { el.disabled = true; });
      status.textContent = messages.success + result.candidatureId + ' · ' + result.feeTl.toLocaleString(isTr ? 'tr-TR' : 'fr-FR') + ' TL';
      status.className = 'form-status success';
      submitButton.textContent = isTr ? 'Başvuru alındı' : 'Candidature reçue';
    } catch (error) {
      submitted = false;
      submitButton.disabled = false;
      addButton.disabled = false;
      submitButton.textContent = isTr ? 'Başvurumu gönder →' : 'Envoyer ma candidature →';
      status.textContent = error && error.message ? error.message : messages.error;
      status.className = 'form-status error';
      refresh();
    }
  });
});