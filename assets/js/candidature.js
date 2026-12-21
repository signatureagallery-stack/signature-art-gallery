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
  const successDialog = document.getElementById('success-dialog');
  const successTitle = document.getElementById('success-dialog-title');
  const successMessage = document.getElementById('success-dialog-message');
  const successReference = document.getElementById('success-dialog-reference');
  const successFee = document.getElementById('success-dialog-fee');
  const successClose = document.getElementById('success-dialog-close');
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
    popupTitle: 'Başvurunuz Alındı!',
    popupMessage: 'Başvurunuz Signature Art Gallery tarafından başarıyla alınmıştır. Katılım ücretini henüz ödemediyseniz, başvuru sürecinizi tamamlamak için lütfen küratörünüzle iletişime geçiniz.',
    referenceLabel: 'Takip numarası',
    feeLabel: 'Katılım ücreti',
    close: 'Kapat',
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
    popupTitle: 'Votre candidature a bien été reçue !',
    popupMessage: 'Votre candidature a bien été reçue par Signature Art Gallery. Si vous n’avez pas encore effectué le paiement des frais de participation, veuillez contacter votre curateur afin de finaliser votre dossier.',
    referenceLabel: 'Numéro de dossier à conserver pour le suivi',
    feeLabel: 'Frais de participation',
    close: 'Fermer',
    fee: n => n <= 3 ? '1 à 3 œuvres · 2 500 TL' : '4 à 6 œuvres · 4 800 TL',
    error: 'La candidature n’a pas pu être envoyée. Veuillez réessayer.',
    removeButton: 'Supprimer'
  };

  if (successTitle) successTitle.textContent = messages.popupTitle;
  if (successMessage) successMessage.textContent = messages.popupMessage;
  if (successClose) {
    successClose.textContent = messages.close;
    successClose.addEventListener('click', () => successDialog.close());
  }

  function artworkCards() {
    return Array.from(list.querySelectorAll('.artwork-card'));
  }

  function field(card, name) {
    return card.querySelector('[data-field="' + name + '"]');
  }

  function updateShape(card) {
    const shape = card.querySelector('[data-field="shape"]:checked')?.value || 'rectangulaire';
    const rect = card.querySelector('.shape-rect');
    const round = card.querySelector('.shape-round');
    const height = field(card, 'height_cm');
    const width = field(card, 'width_cm');
    const diameter = field(card, 'diameter_cm');
    const isRound = shape === 'ronde';
    rect.hidden = isRound;
    round.hidden = !isRound;
    height.required = !isRound;
    width.required = !isRound;
    diameter.required = isRound;
    height.disabled = isRound;
    width.disabled = isRound;
    diameter.disabled = !isRound;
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
      const name = input.dataset.field;
      input.name = 'artwork-' + artworkCards().length + '-' + name;
      if (name === 'shape') input.name = 'artwork-' + artworkCards().length + '-shape';
    });
    card.querySelectorAll('[data-field="shape"]').forEach(radio => {
      radio.addEventListener('change', () => updateShape(card));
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
    updateShape(card);
    refresh();
  }

  function selectedFiles() {
    const files = [];
    const pdf = document.getElementById('c-pdf').files[0];
    if (pdf) files.push(pdf);
    artworkCards().forEach(card => {
      const file = field(card, 'image').files[0];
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

    try {
      validateUploads();
      const cards = artworkCards();
      const artworks = cards.map(card => ({
        title: field(card, 'title').value.trim(),
        title_tr: field(card, 'title_tr').value.trim(),
        desc_fr: field(card, 'desc_fr').value.trim(),
        desc_tr: field(card, 'desc_tr').value.trim(),
        shape: card.querySelector('[data-field="shape"]:checked').value,
        height_cm: field(card, 'height_cm').value,
        width_cm: field(card, 'width_cm').value,
        diameter_cm: field(card, 'diameter_cm').value,
        technique: field(card, 'technique').value.trim(),
        technique_tr: field(card, 'technique_tr').value.trim(),
        year: field(card, 'year').value.trim(),
        price: field(card, 'price').value.trim()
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
      cards.forEach((card, index) => body.append('artwork_' + index, field(card, 'image').files[0]));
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
      if (!response.ok || !result.success) throw new Error(result.error || messages.error);

      form.querySelectorAll('input, textarea, button').forEach(el => { el.disabled = true; });
      status.textContent = messages.success + result.candidatureId + ' · ' + result.feeTl.toLocaleString(isTr ? 'tr-TR' : 'fr-FR') + ' TL';
      status.className = 'form-status success';
      submitButton.textContent = isTr ? 'Başvuru alındı' : 'Candidature reçue';
      if (successReference) successReference.textContent = result.candidatureId;
      if (successFee) successFee.textContent = messages.feeLabel + ': ' + result.feeTl.toLocaleString(isTr ? 'tr-TR' : 'fr-FR') + ' TL';
      if (successDialog && typeof successDialog.showModal === 'function') successDialog.showModal();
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
