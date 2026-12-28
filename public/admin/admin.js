/* ==========================================================================
   SyncPage Admin JavaScript - Interactive UI Utilities
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  // 1. Drag & Drop File Upload Handler
  const zipInput = document.getElementById('zip-upload');
  const uploadArea = document.querySelector('.upload-area');

  if (zipInput && uploadArea) {
    const textTarget = uploadArea.querySelector('p');
    const subTextTarget = uploadArea.querySelector('.sub-text');

    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach((eventName) => {
      uploadArea.addEventListener(eventName, preventDefaults, false);
      document.body.addEventListener(eventName, preventDefaults, false);
    });

    ['dragenter', 'dragover'].forEach((eventName) => {
      uploadArea.addEventListener(
        eventName,
        () => uploadArea.classList.add('drag-over'),
        false,
      );
    });

    ['dragleave', 'drop'].forEach((eventName) => {
      uploadArea.addEventListener(
        eventName,
        () => uploadArea.classList.remove('drag-over'),
        false,
      );
    });

    uploadArea.addEventListener('drop', (e) => {
      const dt = e.dataTransfer;
      const files = dt?.files;
      if (files && files.length > 0) {
        /** @type {HTMLInputElement} */ (zipInput).files = files;
        updateFileName(files[0]);
      }
    });

    zipInput.addEventListener('change', () => {
      const files = /** @type {HTMLInputElement} */ (zipInput).files;
      if (files && files[0]) {
        updateFileName(files[0]);
      }
    });

    function updateFileName(file) {
      if (textTarget) {
        textTarget.textContent = `فایل انتخاب شده: ${file.name}`;
      }
      if (subTextTarget) {
        const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
        subTextTarget.textContent = `حجم فایل: ${sizeMb} MB`;
      }
      showToast(`فایل ${file.name} انتخاب شد.`, 'success');
    }
  }

  function preventDefaults(e) {
    e.preventDefault();
    e.stopPropagation();
  }

  // 2. Mobile Navigation Sidebar Toggle
  const toggleBtn = document.getElementById('mobile-nav-toggle');
  const sidebar = document.querySelector('.sidebar');
  if (toggleBtn && sidebar) {
    toggleBtn.addEventListener('click', () => {
      sidebar.classList.toggle('open');
    });
  }

  // 3. کپی متن از data-copy
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sel = btn.getAttribute('data-copy');
      const el = sel ? document.querySelector(sel) : null;
      const text = el?.textContent?.trim() || '';
      if (!text) return;
      const okMsg = btn.getAttribute('data-copy-toast') || 'متن کپی شد.';
      try {
        await navigator.clipboard.writeText(text);
        showToast(okMsg, 'success');
      } catch {
        showToast('کپی نشد — دستی انتخاب کنید.', 'danger');
      }
    });
  });

  // ===================================================================
  //  FORM-EDIT: Tab System
  // ===================================================================
  const tabContainer = document.getElementById('form-tabs');
  if (tabContainer) {
    tabContainer.addEventListener('click', (e) => {
      const btn = /** @type {HTMLElement} */ (e.target).closest(
        '.form-tab-btn',
      );
      if (!btn) return;
      const targetId = btn.getAttribute('data-tab');
      if (!targetId) return;

      // deactivate all
      tabContainer
        .querySelectorAll('.form-tab-btn')
        .forEach((b) => b.classList.remove('active'));
      document
        .querySelectorAll('.form-tab-panel')
        .forEach((p) => p.classList.remove('active'));

      // activate clicked
      btn.classList.add('active');
      const panel = document.getElementById(targetId);
      if (panel) panel.classList.add('active');

      // refresh snippets or integrations readiness when switching tabs
      if (targetId === 'tab-snippets') refreshLandingSnippets();
      if (targetId === 'tab-integrations' && window.__refreshIntegrationsUi) {
        window.__refreshIntegrationsUi();
      }
    });
  }

  // ===================================================================
  //  FORM-EDIT: OTP & Payment toggles
  // ===================================================================
  const otpCheckbox = document.getElementById('otpEnabled');
  if (otpCheckbox) {
    otpCheckbox.addEventListener('change', function () {
      const settings = document.getElementById('otp-settings');
      if (settings)
        settings.style.display = /** @type {HTMLInputElement} */ (this).checked
          ? 'block'
          : 'none';
      refreshLandingSnippets();
    });
  }

  const paymentCheckbox = document.getElementById('paymentEnabled');
  const paymentSettings = document.getElementById('payment-settings');
  const abandonedHint = document.getElementById('abandoned-cart-integ-hint');
  if (paymentCheckbox) {
    paymentCheckbox.addEventListener('change', function () {
      const checked = /** @type {HTMLInputElement} */ (this).checked;
      if (paymentSettings)
        paymentSettings.style.display = checked ? 'block' : 'none';
      if (abandonedHint)
        abandonedHint.style.display = checked ? 'flex' : 'none';
      refreshLandingSnippets();
      if (window.__refreshIntegrationsUi) window.__refreshIntegrationsUi();
    });
  }

  document.querySelectorAll('.product-item-checkbox').forEach((cb) => {
    cb.addEventListener('change', () => {
      refreshLandingSnippets();
      if (window.__refreshIntegrationsUi) window.__refreshIntegrationsUi();
    });
  });

  const clearProductBtn = document.getElementById('btn-clear-product');
  if (clearProductBtn) {
    clearProductBtn.addEventListener('click', () => {
      document.querySelectorAll('.product-item-checkbox').forEach((cb) => {
        /** @type {HTMLInputElement} */ (cb).checked = false;
      });
      refreshLandingSnippets();
      if (window.__refreshIntegrationsUi) window.__refreshIntegrationsUi();
    });
  }

  // ===================================================================
  //  FORM-EDIT: Visual Field Builder
  // ===================================================================
  const fieldList = document.getElementById('field-list');
  const addFieldBtn = document.getElementById('add-field-btn');
  const bodyTextarea = /** @type {HTMLTextAreaElement} */ (
    document.getElementById('body')
  );
  const bodyHidden = /** @type {HTMLTextAreaElement} */ (
    document.getElementById('body-hidden')
  );
  const jsonRawToggle = /** @type {HTMLInputElement} */ (
    document.getElementById('json-raw-toggle')
  );
  const builderView = document.getElementById('field-builder-view');
  const jsonRawView = document.getElementById('json-raw-view');

  if (fieldList) {
    // Initialize from seed data
    const seedFields = window.__FORM_BODY_JSON || [];
    if (Array.isArray(seedFields)) {
      seedFields.forEach((f) => addFieldRow(f));
    }
    updateFieldCountBadge();
    syncBuilderToHidden();

    // Add field button
    if (addFieldBtn) {
      addFieldBtn.addEventListener('click', () => {
        addFieldRow({ type: 'text', name: '', label: '', required: false });
        updateFieldCountBadge();
        syncBuilderToHidden();
        // focus the name input of the new row
        const rows = fieldList.querySelectorAll('.field-row');
        const last = rows[rows.length - 1];
        if (last) {
          const nameInput = last.querySelector('[data-field="name"]');
          if (nameInput) /** @type {HTMLInputElement} */ (nameInput).focus();
        }
      });
    }

    // JSON raw toggle
    if (jsonRawToggle && builderView && jsonRawView) {
      jsonRawToggle.addEventListener('change', () => {
        if (jsonRawToggle.checked) {
          // switching to raw: sync builder → textarea
          syncBuilderToTextarea();
          builderView.style.display = 'none';
          jsonRawView.style.display = 'block';
          // enable the visible textarea, disable hidden
          if (bodyTextarea) bodyTextarea.removeAttribute('disabled');
          if (bodyHidden) bodyHidden.setAttribute('disabled', 'true');
        } else {
          // switching to builder: parse textarea → rebuild
          if (bodyTextarea) {
            try {
              const parsed = JSON.parse(bodyTextarea.value);
              if (Array.isArray(parsed)) {
                fieldList.innerHTML = '';
                parsed.forEach((f) => addFieldRow(f));
                updateFieldCountBadge();
              }
            } catch {
              showToast('JSON نامعتبر — ابتدا فرمت را اصلاح کنید.', 'danger');
              jsonRawToggle.checked = true;
              return;
            }
          }
          builderView.style.display = 'block';
          jsonRawView.style.display = 'none';
          if (bodyTextarea) bodyTextarea.setAttribute('disabled', 'true');
          if (bodyHidden) bodyHidden.removeAttribute('disabled');
          syncBuilderToHidden();
        }
      });
      // initial state: builder active, raw hidden textarea disabled
      if (bodyTextarea) bodyTextarea.setAttribute('disabled', 'true');
      if (bodyHidden) bodyHidden.removeAttribute('disabled');
    }

    // JSON format button
    const formatJsonBtn = document.getElementById('format-json-btn');
    if (formatJsonBtn && bodyTextarea) {
      formatJsonBtn.addEventListener('click', () => {
        try {
          const parsed = JSON.parse(bodyTextarea.value);
          bodyTextarea.value = JSON.stringify(parsed, null, 2);
          showToast('فرمت JSON مرتب شد.', 'success');
        } catch {
          showToast('JSON نامعتبر!', 'danger');
        }
      });
    }

    // Form submit: sync builder to hidden before submit
    const formEl = document.getElementById('form-edit-form');
    if (formEl) {
      formEl.addEventListener('submit', () => {
        if (jsonRawToggle && jsonRawToggle.checked) {
          // raw mode: copy visible textarea to hidden
          if (bodyHidden && bodyTextarea) {
            bodyHidden.value = bodyTextarea.value;
            bodyHidden.removeAttribute('disabled');
          }
          if (bodyTextarea) bodyTextarea.setAttribute('disabled', 'true');
        } else {
          syncBuilderToHidden();
          if (bodyHidden) bodyHidden.removeAttribute('disabled');
        }
      });
    }

    // Delegate events on field-list
    fieldList.addEventListener('input', () => {
      syncBuilderToHidden();
      if (window.__refreshIntegrationsUi) window.__refreshIntegrationsUi();
    });
    fieldList.addEventListener('change', () => {
      syncBuilderToHidden();
      updateFieldCountBadge();
      if (window.__refreshIntegrationsUi) window.__refreshIntegrationsUi();
    });

    // Drag & drop reorder
    let dragSrcRow = null;
    fieldList.addEventListener('dragstart', (e) => {
      const row = /** @type {HTMLElement} */ (e.target).closest('.field-row');
      if (!row) return;
      dragSrcRow = row;
      row.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });
    fieldList.addEventListener('dragend', (e) => {
      const row = /** @type {HTMLElement} */ (e.target).closest('.field-row');
      if (row) row.classList.remove('dragging');
      fieldList.querySelectorAll('.field-row').forEach((r) => {
        r.classList.remove('drag-over-above', 'drag-over-below');
      });
      dragSrcRow = null;
      syncBuilderToHidden();
    });
    fieldList.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const row = /** @type {HTMLElement} */ (e.target).closest('.field-row');
      if (!row || row === dragSrcRow) return;
      fieldList.querySelectorAll('.field-row').forEach((r) => {
        r.classList.remove('drag-over-above', 'drag-over-below');
      });
      const rect = row.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if (e.clientY < midY) {
        row.classList.add('drag-over-above');
      } else {
        row.classList.add('drag-over-below');
      }
    });
    fieldList.addEventListener('drop', (e) => {
      e.preventDefault();
      const row = /** @type {HTMLElement} */ (e.target).closest('.field-row');
      if (!row || !dragSrcRow || row === dragSrcRow) return;
      const rect = row.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if (e.clientY < midY) {
        fieldList.insertBefore(dragSrcRow, row);
      } else {
        fieldList.insertBefore(dragSrcRow, row.nextSibling);
      }
    });

    // Remove field (delegated)
    fieldList.addEventListener('click', (e) => {
      const removeBtn = /** @type {HTMLElement} */ (e.target).closest(
        '.field-remove-btn',
      );
      if (removeBtn) {
        const row = removeBtn.closest('.field-row');
        if (row) {
          row.remove();
          updateFieldCountBadge();
          syncBuilderToHidden();
          if (window.__refreshIntegrationsUi) window.__refreshIntegrationsUi();
        }
        return;
      }
      // Options toggle
      const optionsBtn = /** @type {HTMLElement} */ (e.target).closest(
        '.field-options-btn',
      );
      if (optionsBtn) {
        const row = optionsBtn.closest('.field-row');
        if (!row) return;
        let panel = row.querySelector('.field-options-panel');
        if (panel) {
          panel.remove();
          const hasOpts =
            Array.isArray(row.__fieldOptions) && row.__fieldOptions.length > 0;
          const hasVal =
            row.__fieldValidation &&
            Object.values(row.__fieldValidation).some(
              (v) => v != null && String(v) !== '',
            );
          optionsBtn.classList.toggle(
            'has-options',
            Boolean(hasOpts || hasVal),
          );
        } else {
          panel = createOptionsPanel(row);
          row.appendChild(panel);
          optionsBtn.classList.add('has-options');
          const input = panel.querySelector('input');
          if (input) input.focus();
        }
      }
    });
  }

  // ===================================================================
  //  INTEGRATIONS: Guided UX (Forms Tab 3 + Profile Editor)
  // ===================================================================
  initIntegrationsExperience();
  initAbandonedCartWebhookUi();

  // ===================================================================
  //  FORM-EDIT: Landing Snippets
  // ===================================================================
  const snippetsRoot = document.querySelector('[data-form-snippets]');
  if (snippetsRoot) {
    const refreshBtn = document.getElementById('refresh-snippets-btn');
    const keyInput = /** @type {HTMLInputElement} */ (
      document.getElementById('key')
    );
    refreshLandingSnippets();
    refreshBtn?.addEventListener('click', () => {
      refreshLandingSnippets();
      showToast('اسنیپت‌ها بروزرسانی شد.', 'success');
    });
    keyInput?.addEventListener('input', refreshLandingSnippets);
  }

  // صفحه مدیریت لندینگ، پاسخ redirect سرور را دنبال می‌کند تا مودال پیگیری
  // عملیات (پارامتر operation) بلافاصله پس از سینک نمایش داده شود.
  document
    .querySelectorAll('form[action*="/landings/sync/"]')
    .forEach((form) => {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const button = form.querySelector('button');
        if (button) button.disabled = true;
        form.submit();
      });
    });

  document
    .querySelectorAll('form[action$="/landings/sync-all"]')
    .forEach((form) => {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const button = form.querySelector('button');
        if (button) button.disabled = true;
        form.submit();
      });
    });

  // ===================================================================
  //  FILE MANAGER: مرور، ویرایش و دانلود فایل‌های لندینگ
  // ===================================================================
  const fileManager = document.getElementById('file-manager');
  if (fileManager) {
    initFileManager(fileManager);
  }
});

// =====================================================================
//  Field Builder Helpers
// =====================================================================

const FIELD_TYPES = [
  { value: 'text', label: 'متن (text)' },
  { value: 'email', label: 'ایمیل (email)' },
  { value: 'tel', label: 'تلفن (tel)' },
  { value: 'number', label: 'عدد (number)' },
  { value: 'textarea', label: 'متن بلند (textarea)' },
  { value: 'select', label: 'لیست انتخاب (select)' },
  { value: 'checkbox', label: 'چک‌باکس (checkbox)' },
  { value: 'date', label: 'تاریخ (date)' },
  { value: 'url', label: 'لینک (url)' },
  { value: 'password', label: 'رمز عبور (password)' },
  { value: 'hidden', label: 'مخفی (hidden)' },
];

/**
 * @param {Record<string, unknown>} field
 */
function addFieldRow(field) {
  const fieldList = document.getElementById('field-list');
  if (!fieldList) return;

  const row = document.createElement('div');
  row.className = 'field-row';
  row.draggable = true;

  const type = String(field.type || 'text');
  const name = String(field.name || '');
  const label = String(field.label || '');
  const required = !!field.required;
  const options = Array.isArray(field.options) ? field.options : [];
  const validation = {
    placeholder: field.placeholder != null ? String(field.placeholder) : '',
    defaultValue: field.defaultValue != null ? String(field.defaultValue) : '',
    minLength: field.minLength != null ? String(field.minLength) : '',
    maxLength: field.maxLength != null ? String(field.maxLength) : '',
    min: field.min != null ? String(field.min) : '',
    max: field.max != null ? String(field.max) : '',
    pattern: field.pattern != null ? String(field.pattern) : '',
  };
  const hasValidation = Object.values(validation).some((v) => v !== '');
  const hasOptions = type === 'select' && options.length > 0;

  // drag handle
  const dragHandle = document.createElement('div');
  dragHandle.className = 'drag-handle';
  dragHandle.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></svg>';

  // name input
  const nameInput = document.createElement('input');
  nameInput.className = 'field-input';
  nameInput.type = 'text';
  nameInput.placeholder = 'نام فیلد (name)';
  nameInput.value = name;
  nameInput.setAttribute('data-field', 'name');
  nameInput.dir = 'ltr';

  // type select
  const typeSelect = document.createElement('select');
  typeSelect.className = 'field-input';
  typeSelect.setAttribute('data-field', 'type');
  FIELD_TYPES.forEach((ft) => {
    const opt = document.createElement('option');
    opt.value = ft.value;
    opt.textContent = ft.label;
    if (ft.value === type) opt.selected = true;
    typeSelect.appendChild(opt);
  });

  // required toggle
  const reqLabel = document.createElement('label');
  reqLabel.className = 'field-req-toggle';
  const reqCb = document.createElement('input');
  reqCb.type = 'checkbox';
  reqCb.checked = required;
  reqCb.setAttribute('data-field', 'required');
  reqLabel.appendChild(reqCb);
  reqLabel.appendChild(document.createTextNode('اجباری'));

  // options button (for select / validation rules)
  const optionsBtn = document.createElement('button');
  optionsBtn.type = 'button';
  optionsBtn.className =
    'field-options-btn' + (hasOptions || hasValidation ? ' has-options' : '');
  optionsBtn.title = 'تنظیم لیبل، گزینه‌ها و اعتبارسنجی (Validation)';
  optionsBtn.innerHTML =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

  // remove button
  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'field-remove-btn';
  removeBtn.title = 'حذف فیلد';
  removeBtn.innerHTML =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';

  row.appendChild(dragHandle);
  row.appendChild(nameInput);
  row.appendChild(typeSelect);
  row.appendChild(reqLabel);
  row.appendChild(optionsBtn);
  row.appendChild(removeBtn);

  // store options & validation data on row element
  row.__fieldOptions = options;
  row.__fieldLabel = label;
  row.__fieldValidation = validation;

  // label stored as data attribute for builder → JSON sync
  const labelInput = document.createElement('input');
  labelInput.type = 'hidden';
  labelInput.value = label;
  labelInput.setAttribute('data-field', 'label');
  row.appendChild(labelInput);

  // if options exist and type is select, auto-open panel
  if (hasOptions) {
    const panel = createOptionsPanel(row);
    row.appendChild(panel);
  }

  fieldList.appendChild(row);
}

/**
 * Create inline options editing panel
 * @param {HTMLElement} row
 * @returns {HTMLElement}
 */
function createOptionsPanel(row) {
  const panel = document.createElement('div');
  panel.className = 'field-options-panel';

  const currentOptions = row.__fieldOptions || [];
  const optStr = currentOptions
    .map((o) => {
      if (o && typeof o === 'object') {
        const val = String(o.value ?? '');
        const lab = String(o.label ?? '');
        if (val && lab && val !== lab) return `${val}:${lab}`;
        return lab || val;
      }
      return String(o);
    })
    .join(', ');

  const validation = row.__fieldValidation || {};
  const setValidation = (key, value) => {
    row.__fieldValidation = row.__fieldValidation || {};
    row.__fieldValidation[key] = value;
    const hasAny = Object.values(row.__fieldValidation).some(
      (v) => v != null && String(v) !== '',
    );
    const btn = row.querySelector('.field-options-btn');
    if (btn) {
      btn.classList.toggle(
        'has-options',
        hasAny || (row.__fieldOptions && row.__fieldOptions.length > 0),
      );
    }
    syncBuilderToHidden();
  };

  const labelEl = document.createElement('label');
  labelEl.textContent = 'لیبل (نمایش فارسی فیلد)';
  const labelInput = document.createElement('input');
  labelInput.type = 'text';
  labelInput.placeholder = 'مثلاً: نام کامل';
  labelInput.dir = 'rtl';
  const hiddenLabel = row.querySelector('[data-field="label"]');
  labelInput.value = hiddenLabel
    ? /** @type {HTMLInputElement} */ (hiddenLabel).value
    : row.__fieldLabel || '';
  labelInput.addEventListener('input', () => {
    if (hiddenLabel)
      /** @type {HTMLInputElement} */ (hiddenLabel).value = labelInput.value;
    row.__fieldLabel = labelInput.value;
    syncBuilderToHidden();
  });

  const optLabel = document.createElement('label');
  optLabel.textContent =
    'گزینه‌های select — با کاما جدا کنید (فرمت مقدار:برچسب هم مجاز است، مثل female:زن, male:مرد)';
  optLabel.style.marginTop = '0.75rem';
  const optInput = document.createElement('input');
  optInput.type = 'text';
  optInput.placeholder = 'مثلاً: female:زن, male:مرد';
  optInput.value = optStr;
  optInput.dir = 'rtl';
  optInput.addEventListener('input', () => {
    const parts = optInput.value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((part) => {
        const colonMatch = part.match(/^([A-Za-z0-9_.-]+):(.+)$/);
        if (colonMatch) {
          return { value: colonMatch[1].trim(), label: colonMatch[2].trim() };
        }
        return part;
      });
    row.__fieldOptions = parts;
    syncBuilderToHidden();
  });

  const metaGrid = document.createElement('div');
  metaGrid.className = 'grid-2';
  metaGrid.style.marginTop = '0.75rem';
  metaGrid.style.gap = '0.75rem';

  const makeSubInput = (title, key, inputType, dir, placeholder) => {
    const wrap = document.createElement('div');
    const lbl = document.createElement('label');
    lbl.textContent = title;
    const inp = document.createElement('input');
    inp.type = inputType;
    inp.dir = dir;
    inp.placeholder = placeholder || '';
    inp.value = validation[key] ?? '';
    inp.addEventListener('input', () => setValidation(key, inp.value));
    wrap.appendChild(lbl);
    wrap.appendChild(inp);
    return { wrap, inp };
  };

  const phField = makeSubInput(
    'راهنما (Placeholder)',
    'placeholder',
    'text',
    'rtl',
    'مثلاً: 09123456789',
  );
  const defField = makeSubInput(
    'مقدار پیش‌فرض (Default)',
    'defaultValue',
    'text',
    'ltr',
    '',
  );
  const minLenField = makeSubInput(
    'حداقل طول (minLength)',
    'minLength',
    'number',
    'ltr',
    'مثلاً: 2',
  );
  const maxLenField = makeSubInput(
    'حداکثر طول (maxLength)',
    'maxLength',
    'number',
    'ltr',
    'مثلاً: 50',
  );
  const minField = makeSubInput(
    'حداقل عدد (min)',
    'min',
    'number',
    'ltr',
    'مثلاً: 1',
  );
  const maxField = makeSubInput(
    'حداکثر عدد (max)',
    'max',
    'number',
    'ltr',
    'مثلاً: 100',
  );

  metaGrid.appendChild(phField.wrap);
  metaGrid.appendChild(defField.wrap);
  metaGrid.appendChild(minLenField.wrap);
  metaGrid.appendChild(maxLenField.wrap);
  metaGrid.appendChild(minField.wrap);
  metaGrid.appendChild(maxField.wrap);

  const patWrap = document.createElement('div');
  patWrap.style.marginTop = '0.75rem';
  const patField = makeSubInput(
    'الگوی اعتبارسنجی (Regex Pattern)',
    'pattern',
    'text',
    'ltr',
    'مثلاً: ^09[0-9]{9}$',
  );
  patWrap.appendChild(patField.wrap);

  const presetRow = document.createElement('div');
  presetRow.style.display = 'flex';
  presetRow.style.gap = '0.4rem';
  presetRow.style.flexWrap = 'wrap';
  presetRow.style.marginTop = '0.4rem';
  [
    { label: 'موبایل ایران', pattern: '^09[0-9]{9}$' },
    { label: 'کد پستی ۱۰ رقمی', pattern: '^[0-9]{10}$' },
    { label: 'فقط عدد', pattern: '^[0-9]+$' },
  ].forEach((preset) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-subtle btn-sm';
    btn.textContent = preset.label;
    btn.addEventListener('click', () => {
      patField.inp.value = preset.pattern;
      setValidation('pattern', preset.pattern);
    });
    presetRow.appendChild(btn);
  });
  patWrap.appendChild(presetRow);

  panel.appendChild(labelEl);
  panel.appendChild(labelInput);
  panel.appendChild(optLabel);
  panel.appendChild(optInput);
  panel.appendChild(metaGrid);
  panel.appendChild(patWrap);

  return panel;
}

function getFieldsFromBuilder() {
  const fieldList = document.getElementById('field-list');
  if (!fieldList) return [];
  const rows = fieldList.querySelectorAll('.field-row');
  const fields = [];
  rows.forEach((row) => {
    const name =
      /** @type {HTMLInputElement} */ (
        row.querySelector('[data-field="name"]')
      )?.value?.trim() || '';
    const type =
      /** @type {HTMLSelectElement} */ (
        row.querySelector('[data-field="type"]')
      )?.value || 'text';
    const required =
      /** @type {HTMLInputElement} */ (
        row.querySelector('[data-field="required"]')
      )?.checked || false;
    const label =
      /** @type {HTMLInputElement} */ (
        row.querySelector('[data-field="label"]')
      )?.value?.trim() || name;
    const options = /** @type {any} */ (row).__fieldOptions || [];
    const validation = /** @type {any} */ (row).__fieldValidation || {};

    if (!name) return; // skip empty rows

    const fieldObj = { type, name, label, required };
    if (type === 'select' && options.length > 0) {
      fieldObj.options = options;
    }
    if (validation.placeholder) fieldObj.placeholder = validation.placeholder;
    if (
      validation.defaultValue !== undefined &&
      validation.defaultValue !== ''
    ) {
      fieldObj.defaultValue = validation.defaultValue;
    }
    if (validation.minLength !== undefined && validation.minLength !== '') {
      fieldObj.minLength = Number(validation.minLength);
    }
    if (validation.maxLength !== undefined && validation.maxLength !== '') {
      fieldObj.maxLength = Number(validation.maxLength);
    }
    if (validation.min !== undefined && validation.min !== '') {
      fieldObj.min = Number(validation.min);
    }
    if (validation.max !== undefined && validation.max !== '') {
      fieldObj.max = Number(validation.max);
    }
    if (validation.pattern) fieldObj.pattern = validation.pattern;
    fields.push(fieldObj);
  });
  return fields;
}

function syncBuilderToHidden() {
  const bodyHidden = /** @type {HTMLTextAreaElement} */ (
    document.getElementById('body-hidden')
  );
  if (!bodyHidden) return;
  const fields = getFieldsFromBuilder();
  bodyHidden.value = JSON.stringify(fields, null, 2);
}

function syncBuilderToTextarea() {
  const bodyTextarea = /** @type {HTMLTextAreaElement} */ (
    document.getElementById('body')
  );
  if (!bodyTextarea) return;
  const fields = getFieldsFromBuilder();
  bodyTextarea.value = JSON.stringify(fields, null, 2);
}

function updateFieldCountBadge() {
  const badge = document.getElementById('field-count-badge');
  const fieldList = document.getElementById('field-list');
  if (badge && fieldList) {
    badge.textContent = String(fieldList.querySelectorAll('.field-row').length);
  }
}

// =====================================================================
//  Profile Change Handler
// =====================================================================
function syncWebhookHeaders() {
  const input = document.getElementById('webhookHeaderRows');
  if (!input) return;
  const rows = Array.from(document.querySelectorAll('.webhook-header-row'));
  input.value = JSON.stringify(
    rows.map((row) => ({
      name: row.querySelector('.webhook-header-name').value,
      value: row.querySelector('.webhook-header-value').value,
    })),
  );
  const countPill = document.getElementById('headers-count-pill');
  if (countPill) {
    const activeCount = rows.filter(
      (r) => r.querySelector('.webhook-header-name').value.trim() !== '',
    ).length;
    countPill.textContent = `${activeCount} هدر`;
  }
}

function removeWebhookHeader(button) {
  button.closest('.webhook-header-row').remove();
  syncWebhookHeaders();
}

function addWebhookHeader(presetName = '', presetValue = '') {
  const list = document.getElementById('webhook-header-list');
  if (!list || list.children.length >= 32) return;
  const row = document.createElement('div');
  row.className = 'grid-2 webhook-header-row';
  row.style.marginTop = '.5rem';

  const nameInp = document.createElement('input');
  nameInp.className = 'form-control webhook-header-name';
  nameInp.dir = 'ltr';
  nameInp.setAttribute('aria-label', 'نام هدر');
  nameInp.maxLength = 128;
  nameInp.placeholder = 'Authorization';
  nameInp.value = presetName;

  const valWrap = document.createElement('div');
  valWrap.style.cssText =
    'display:flex; gap:.5rem; min-width:0; align-items:center;';

  const valInp = document.createElement('input');
  valInp.type = 'text';
  valInp.className = 'form-control webhook-header-value webhook-target-input';
  valInp.dir = 'ltr';
  valInp.setAttribute('aria-label', 'مقدار هدر');
  valInp.autocomplete = 'new-password';
  valInp.maxLength = 4096;
  valInp.value = presetValue;

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'btn btn-secondary btn-sm';
  delBtn.textContent = 'حذف';
  delBtn.addEventListener('click', () => removeWebhookHeader(delBtn));

  valWrap.appendChild(valInp);
  valWrap.appendChild(delBtn);
  row.appendChild(nameInp);
  row.appendChild(valWrap);
  list.appendChild(row);
  syncWebhookHeaders();
  if (!presetName) nameInp.focus();
  else valInp.focus();
}

document.addEventListener('input', (event) => {
  if (event.target.closest('#webhook-header-editor')) syncWebhookHeaders();
});
document.addEventListener('click', (event) => {
  const eyeBtn = /** @type {HTMLElement} */ (event.target).closest(
    '.btn-toggle-secret',
  );
  if (eyeBtn) {
    const inp = eyeBtn
      .closest('.webhook-header-row')
      ?.querySelector('.webhook-header-value');
    if (inp) {
      inp.type = inp.type === 'password' ? 'text' : 'password';
    }
  }
});
document.addEventListener('submit', syncWebhookHeaders, true);
document.addEventListener('DOMContentLoaded', syncWebhookHeaders);

function buildCrmWebhookTemplate(useRial) {
  const discVar = useRial
    ? '$discount_products_toRial_json$'
    : '$discount_products_json$';
  return `{
  "products": [
    {
      "price_id": $product_sku$,
      "quantity": $quantity$
    }
  ],
  "shipping_info": {
    "cost": 0
  },
  "discount_value": 0,
  "discount_details": {
    "products": ${discVar}
  },
  "city_id": $city_id$,
  "fname": "$fname$",
  "lname": "$lname$",
  "tel": "$mobile$",
  "force_posting": "no",
  "description": "invoice_id : $invoice_id$",
  "mobile": "$mobile$",
  "paid": "$payment_paid$",
  "gender": "$gender$",
  "address": "$address$",
  "postal_code": "$postal_code$",
  "gateway_name": "sikaap_com"
}`;
}

const KNOWN_FIELD_PRESETS = {
  fname: {
    type: 'text',
    name: 'fname',
    label: 'نام',
    required: true,
    minLength: 2,
  },
  lname: {
    type: 'text',
    name: 'lname',
    label: 'نام خانوادگی',
    required: true,
    minLength: 2,
  },
  fullname: {
    type: 'text',
    name: 'fullName',
    label: 'نام و نام خانوادگی',
    required: true,
    minLength: 3,
  },
  mobile: {
    type: 'tel',
    name: 'mobile',
    label: 'شماره موبایل',
    required: true,
    pattern: '^09[0-9]{9}$',
    placeholder: '09123456789',
  },
  tel: {
    type: 'tel',
    name: 'tel',
    label: 'تلفن',
    required: true,
    placeholder: '09123456789',
  },
  phone: { type: 'tel', name: 'phone', label: 'شماره تماس', required: true },
  city_id: {
    type: 'number',
    name: 'city_id',
    label: 'شناسه شهر',
    required: true,
    min: 1,
  },
  gender: {
    type: 'select',
    name: 'gender',
    label: 'جنسیت',
    required: true,
    options: [
      { value: 'female', label: 'زن' },
      { value: 'male', label: 'مرد' },
    ],
  },
  address: {
    type: 'textarea',
    name: 'address',
    label: 'آدرس پستی',
    required: true,
    minLength: 5,
  },
  postal_code: {
    type: 'text',
    name: 'postal_code',
    label: 'کد پستی',
    required: true,
    pattern: '^[0-9]{10}$',
    placeholder: '1234567890',
  },
  national_code: {
    type: 'text',
    name: 'national_code',
    label: 'کد ملی',
    required: true,
    pattern: '^[0-9]{10}$',
  },
  email: { type: 'email', name: 'email', label: 'ایمیل', required: false },
  description: {
    type: 'textarea',
    name: 'description',
    label: 'توضیحات',
    required: false,
  },
};

const KNOWN_SYSTEM_VARS = new Set([
  'form_key',
  'form_title',
  'form_slug',
  'submission_id',
  'created_at',
  'webhook_event',
  'invoice_id',
  'payment_invoice_id',
  'payment_id',
  'payment_product_id',
  'product_id',
  'product_title',
  'product_sku',
  'quantity',
  'payment_quantity',
  'payment_status',
  'payment_paid',
  'payment_error',
  'payment_ref_id',
  'payment_card_number',
  'payment_verified_at',
  'payment_settled_at',
  'payment_amount',
  'product_price',
  'product_special_price',
  'product_final_price',
  'product_discount',
  'unit_discount',
  'total_discount',
  'payment_total_discount',
  'order_products_json',
  'products_json',
  'discount_products_json',
  'discount_products_torial_json',
  'discount_products_rial_json',
]);

const PAYMENT_ONLY_VARS = new Set([
  'invoice_id',
  'payment_invoice_id',
  'payment_id',
  'payment_product_id',
  'product_id',
  'product_title',
  'product_sku',
  'payment_quantity',
  'payment_status',
  'payment_paid',
  'payment_error',
  'payment_ref_id',
  'payment_card_number',
  'payment_verified_at',
  'payment_settled_at',
  'payment_amount',
  'product_price',
  'product_special_price',
  'product_final_price',
  'product_discount',
  'unit_discount',
  'total_discount',
  'payment_total_discount',
  'order_products_json',
  'products_json',
  'discount_products_json',
  'discount_products_torial_json',
  'discount_products_rial_json',
]);

const SKU_ONLY_VARS = new Set([
  'product_sku',
  'order_products_json',
  'products_json',
  'discount_products_json',
  'discount_products_torial_json',
  'discount_products_rial_json',
]);

function dryRunJsonTemplate(template) {
  let out = '';
  let i = 0;
  let inString = false;
  const tokenRe =
    /^(?:(?:toRial|toNumber|toString)\s*\(\s*(?:\$([A-Za-z0-9_]+)\$|\{([A-Za-z0-9_]+)\}|([A-Za-z0-9_.-]+))\s*\)|\$([A-Za-z0-9_]+)\$|\{([A-Za-z0-9_]+)\})/i;

  while (i < template.length) {
    const ch = template[i];
    if (!inString) {
      if (ch === '"') {
        inString = true;
        out += '"';
        i++;
        continue;
      }
      const m = template.slice(i).match(tokenRe);
      if (m) {
        const varName = (
          m[1] ||
          m[2] ||
          m[3] ||
          m[4] ||
          m[5] ||
          ''
        ).toLowerCase();
        out += varName.endsWith('_json') ? '[]' : '100';
        i += m[0].length;
        continue;
      }
      out += ch;
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < template.length) {
      out += ch + template[i + 1];
      i += 2;
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += '"';
      i++;
      continue;
    }
    const m = template.slice(i).match(tokenRe);
    if (m) {
      out += '100';
      i += m[0].length;
      continue;
    }
    out += ch;
    i++;
  }
  return JSON.parse(out);
}

function collectTemplateVarsInUi(text) {
  const vars = [];
  const seen = new Set();
  const re =
    /(?:(?:toRial|toNumber|toString)\s*\(\s*(?:\$([A-Za-z0-9_]+)\$|\{([A-Za-z0-9_]+)\}|([A-Za-z0-9_.-]+))\s*\)|\$([A-Za-z0-9_]+)\$|\{([A-Za-z0-9_]+)\})/gi;
  let match;
  while ((match = re.exec(text || '')) !== null) {
    let raw = match[1] || match[2] || match[4] || match[5];
    if (!raw && match[3]) {
      const bare = match[3];
      if (!/^-?\d+(\.\d+)?$/.test(bare)) raw = bare;
    }
    if (!raw) continue;
    const lower = raw.toLowerCase();
    const normalized =
      lower.endsWith('_torial') && !lower.endsWith('_json') && raw.length > 7
        ? raw.slice(0, -7)
        : raw;
    const normLower = normalized.toLowerCase();
    if (!seen.has(normLower)) {
      seen.add(normLower);
      vars.push(normalized);
    }
  }
  return vars;
}

function tokenizeCurlArgs(input) {
  const normalized = String(input || '').replace(/\\\r?\n/g, ' ');
  const tokens = [];
  let i = 0;
  while (i < normalized.length) {
    while (i < normalized.length && /\s/.test(normalized[i])) i++;
    if (i >= normalized.length) break;
    let tok = '';
    while (i < normalized.length && !/\s/.test(normalized[i])) {
      const ch = normalized[i];
      if (ch === "'" || (ch === '$' && normalized[i + 1] === "'")) {
        if (ch === '$') i++;
        i++;
        while (i < normalized.length && normalized[i] !== "'") {
          if (
            ch === '$' &&
            normalized[i] === '\\' &&
            i + 1 < normalized.length
          ) {
            i++;
          }
          tok += normalized[i++];
        }
        if (normalized[i] === "'") i++;
      } else if (ch === '"') {
        i++;
        while (i < normalized.length && normalized[i] !== '"') {
          if (normalized[i] === '\\' && i + 1 < normalized.length) {
            const next = normalized[i + 1];
            if (next === '"' || next === '\\' || next === '$') {
              tok += next;
              i += 2;
              continue;
            }
          }
          tok += normalized[i++];
        }
        if (normalized[i] === '"') i++;
      } else if (ch === '\\' && i + 1 < normalized.length) {
        tok += normalized[i + 1];
        i += 2;
      } else {
        tok += ch;
        i++;
      }
    }
    if (tok) tokens.push(tok);
  }
  return tokens;
}

function parseCurlCommand(rawCmd) {
  const tokens = tokenizeCurlArgs(rawCmd);
  if (!tokens.length) throw new Error('دستور cURL خالی است');
  let method = '';
  let url = '';
  const headers = [];
  const dataParts = [];

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (i === 0 && t.toLowerCase() === 'curl') continue;
    if (t === '-X' || t === '--request') {
      method = (tokens[++i] || '').toUpperCase();
    } else if (t.startsWith('--request=')) {
      method = t.slice('--request='.length).toUpperCase();
    } else if (t === '-G' || t === '--get') {
      method = 'GET';
    } else if (t === '-H' || t === '--header') {
      const h = tokens[++i] || '';
      const sep = h.indexOf(':');
      if (sep > 0) {
        const name = h.slice(0, sep).trim();
        const value = h.slice(sep + 1).trim();
        if (
          !['host', 'content-length', 'connection', 'accept-encoding'].includes(
            name.toLowerCase(),
          )
        ) {
          headers.push({ name, value });
        }
      }
    } else if (t.startsWith('--header=')) {
      const h = t.slice('--header='.length);
      const sep = h.indexOf(':');
      if (sep > 0) {
        headers.push({
          name: h.slice(0, sep).trim(),
          value: h.slice(sep + 1).trim(),
        });
      }
    } else if (
      [
        '-d',
        '--data',
        '--data-raw',
        '--data-binary',
        '--data-urlencode',
      ].includes(t)
    ) {
      dataParts.push(tokens[++i] || '');
    } else if (t === '--url') {
      url = tokens[++i] || '';
    } else if (t.startsWith('--url=')) {
      url = t.slice('--url='.length);
    } else if (
      [
        '-u',
        '--user',
        '-A',
        '--user-agent',
        '-e',
        '--referer',
        '--connect-timeout',
        '-m',
        '--max-time',
      ].includes(t)
    ) {
      i++;
    } else if (!t.startsWith('-') && !url && /^https?:\/\//i.test(t)) {
      url = t;
    } else if (
      !t.startsWith('-') &&
      !url &&
      /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(t)
    ) {
      url = 'https://' + t;
    }
  }

  if (!url) throw new Error('آدرس URL در دستور cURL یافت نشد');
  let body = dataParts.join('&').trim();
  if (!method) method = body ? 'POST' : 'GET';
  if (!['GET', 'POST', 'PUT'].includes(method)) method = 'POST';
  if (body) {
    try {
      body = JSON.stringify(JSON.parse(body), null, 2);
    } catch {}
  }
  return { method, url, headers, body };
}

function renderSampleLiveRequest(
  urlTemplate,
  bodyTemplate,
  method,
  sampleOverrides,
) {
  const sample = {
    form_key: 'landing_order',
    form_title: 'فرم سفارش',
    form_slug: 'order',
    submission_id: '628811cf-f8f2-4c33-be02-96db4aa6b8bf',
    created_at: '2026-12-13T10:00:00.000Z',
    webhook_event: 'payment_completed',
    invoice_id: 1001,
    payment_invoice_id: 1001,
    payment_id: '7ef7a2eb-ef53-4cf5-b79b-d1651faa36d2',
    payment_product_id: '5c70fc53-9249-4005-8e5c-1d114720b037',
    product_id: '5c70fc53-9249-4005-8e5c-1d114720b037',
    product_title: 'محصول نمونه',
    product_sku: 490,
    quantity: 2,
    payment_quantity: 2,
    payment_status: 'COMPLETED',
    payment_paid: 'yes',
    payment_error: '',
    payment_ref_id: '123456789',
    payment_card_number: '603799******1234',
    payment_verified_at: '2026-12-13T10:01:00.000Z',
    payment_settled_at: '2026-12-13T10:02:00.000Z',
    payment_amount: 550000,
    product_price: 500000,
    product_special_price: 275000,
    product_final_price: 275000,
    product_discount: 225000,
    unit_discount: 225000,
    total_discount: 450000,
    payment_total_discount: 450000,
    order_products_json: [{ price_id: 490, quantity: 2 }],
    products_json: [{ price_id: 490, quantity: 2 }],
    discount_products_json: [{ price_id: 490, total_discount: 450000 }],
    discount_products_torial_json: [{ price_id: 490, total_discount: 4500000 }],
    discount_products_rial_json: [{ price_id: 490, total_discount: 4500000 }],
    fname: 'رامین',
    lname: 'فیروز',
    fullName: 'رامین فیروز',
    mobile: '09358829048',
    tel: '09358829048',
    city_id: '1243',
    gender: 'female',
    address: 'تهران، خیابان آزادی',
    postal_code: '1234567890',
    ...(sampleOverrides || {}),
  };
  if (typeof getFieldsFromBuilder === 'function') {
    getFieldsFromBuilder().forEach((f) => {
      const k = String(f.name);
      if (sample[k] === undefined && sample[k.toLowerCase()] === undefined) {
        sample[k] = f.type === 'number' ? '10' : 'نمونه';
      }
    });
  }
  const resolveVal = (rawName) => {
    const lower = rawName.toLowerCase();
    for (const [k, v] of Object.entries(sample)) {
      if (k.toLowerCase() === lower) return v;
    }
    if (lower.endsWith('_torial') && rawName.length > 7) {
      const base = resolveVal(rawName.slice(0, -7));
      const n = Number(base);
      return Number.isFinite(n) ? Math.round(n * 10) : 0;
    }
    return 'نمونه';
  };
  const evalToken = (m) => {
    const fn = (m[1] || '').toLowerCase();
    const varName = m[2] || m[3] || m[5] || m[6];
    const bare = m[4];
    if (fn) {
      const raw = varName
        ? resolveVal(varName)
        : /^-?\d+(\.\d+)?$/.test(bare || '')
          ? bare
          : resolveVal(bare || '');
      if (fn === 'torial') {
        const n = Number(raw);
        return {
          forceStr: false,
          val: Number.isFinite(n) ? Math.round(n * 10) : 0,
        };
      }
      if (fn === 'tonumber') {
        const n = Number(raw);
        return { forceStr: false, val: Number.isFinite(n) ? n : 0 };
      }
      return { forceStr: true, val: String(raw ?? '') };
    }
    return { forceStr: false, val: resolveVal(varName) };
  };
  const tokenRe =
    /^(?:(toRial|toNumber|toString)\s*\(\s*(?:\$([A-Za-z0-9_]+)\$|\{([A-Za-z0-9_]+)\}|([A-Za-z0-9_.-]+))\s*\)|\$([A-Za-z0-9_]+)\$|\{([A-Za-z0-9_]+)\})/i;

  let resolvedUrl = '';
  for (let i = 0; i < (urlTemplate || '').length;) {
    const m = urlTemplate.slice(i).match(tokenRe);
    if (m) {
      const res = evalToken(m);
      resolvedUrl += encodeURIComponent(String(res.val ?? ''));
      i += m[0].length;
    } else {
      resolvedUrl += urlTemplate[i++];
    }
  }

  if (method === 'GET') {
    return {
      url: resolvedUrl || 'https://example.com/...',
      jsonText: '(در متد GET بدنه ارسال نمی‌شود)',
    };
  }
  if (!bodyTemplate || !bodyTemplate.trim()) {
    const isAbandonedPreview = sample.webhook_event === 'abandoned_cart';
    return {
      url: resolvedUrl || 'https://example.com/...',
      jsonText: JSON.stringify(
        {
          ...(isAbandonedPreview ? { event: 'abandoned_cart' } : {}),
          formKey: sample.form_key,
          formTitle: sample.form_title,
          submissionId: sample.submission_id,
          payload: {
            fname: sample.fname,
            lname: sample.lname,
            mobile: sample.mobile,
          },
          createdAt: sample.created_at,
          payment: {
            id: sample.payment_id,
            invoiceNumber: sample.invoice_id,
            productId: sample.product_id,
            productSku: String(sample.product_sku),
            quantity: sample.quantity,
            totalDiscount: sample.total_discount,
            amount: sample.payment_amount,
            status: sample.payment_status,
            ...(isAbandonedPreview ? { paid: false, errorMessage: null } : {}),
            refId: isAbandonedPreview ? null : sample.payment_ref_id,
          },
        },
        null,
        2,
      ),
    };
  }

  let out = '';
  let i = 0;
  let inString = false;
  while (i < bodyTemplate.length) {
    const ch = bodyTemplate[i];
    if (!inString) {
      if (ch === '"') {
        inString = true;
        out += '"';
        i++;
        continue;
      }
      const m = bodyTemplate.slice(i).match(tokenRe);
      if (m) {
        const res = evalToken(m);
        if (res.forceStr) out += JSON.stringify(String(res.val));
        else if (typeof res.val === 'object' && res.val !== null)
          out += JSON.stringify(res.val);
        else if (typeof res.val === 'number') out += String(res.val);
        else if (
          typeof res.val === 'string' &&
          /^-?(0|[1-9]\d*)(\.\d+)?$/.test(res.val)
        )
          out += res.val;
        else out += JSON.stringify(res.val);
        i += m[0].length;
        continue;
      }
      out += ch;
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < bodyTemplate.length) {
      out += ch + bodyTemplate[i + 1];
      i += 2;
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += '"';
      i++;
      continue;
    }
    const m = bodyTemplate.slice(i).match(tokenRe);
    if (m) {
      const res = evalToken(m);
      const str =
        typeof res.val === 'object' && res.val !== null
          ? JSON.stringify(res.val)
          : String(res.val ?? '');
      out += JSON.stringify(str).slice(1, -1);
      i += m[0].length;
      continue;
    }
    out += ch;
    i++;
  }
  try {
    return {
      url: resolvedUrl || 'https://example.com/...',
      jsonText: JSON.stringify(JSON.parse(out), null, 2),
    };
  } catch {
    return {
      url: resolvedUrl || 'https://example.com/...',
      jsonText: '⚠️ خطا در ساختار JSON قالب — لطفاً سینتکس را اصلاح کنید.',
    };
  }
}

function initIntegrationsExperience() {
  const profileIdInput = /** @type {HTMLInputElement} */ (
    document.getElementById('profileId')
  );
  const modeGrid = document.getElementById('integ-mode-grid');
  const profilePanel = document.getElementById('integ-mode-profile-panel');
  const manualPanel = document.getElementById('integ-mode-manual-panel');
  const profileCards = Array.from(document.querySelectorAll('.profile-card'));
  const readinessCard = document.getElementById('profile-readiness-card');

  const webhookToggle = /** @type {HTMLInputElement} */ (
    document.getElementById('toggle-webhook-channel')
  );
  const webhookCard = document.getElementById('channel-card-webhook');
  const webhookBody = document.getElementById('webhook-channel-body');
  const sheetToggle = /** @type {HTMLInputElement} */ (
    document.getElementById('toggle-sheet-channel')
  );
  const sheetCard = document.getElementById('channel-card-sheet');
  const sheetBody = document.getElementById('sheet-channel-body');

  const methodInput = /** @type {HTMLInputElement} */ (
    document.getElementById('webhookMethod')
  );
  const urlInput = /** @type {HTMLInputElement} */ (
    document.getElementById('webhookUrl')
  );
  const bodyEl = /** @type {HTMLTextAreaElement} */ (
    document.getElementById('webhookBodyTemplate')
  );
  const sheetUrlInput = /** @type {HTMLInputElement} */ (
    document.getElementById('googleSheetUrl')
  );
  const startRowInput = /** @type {HTMLInputElement} */ (
    document.getElementById('startRow')
  );
  const colMappingEl = /** @type {HTMLTextAreaElement} */ (
    document.getElementById('columnMapping')
  );

  if (!webhookCard && !profileIdInput) return;

  let currentVarCat = 'form';
  let currentVarUnit = 'toman';
  let currentCrmUnit = 'rial';
  let currentBodyMode = 'standard';
  let lastFocusedTarget = bodyEl || urlInput;

  const isFormEditor =
    document
      .querySelector('.integration-builder-stack')
      ?.getAttribute('data-is-form-editor') === '1' ||
    Boolean(document.getElementById('field-list'));

  function getFormState() {
    const fields =
      typeof getFieldsFromBuilder === 'function' ? getFieldsFromBuilder() : [];
    const fieldSet = new Set(fields.map((f) => String(f.name).toLowerCase()));
    const paymentEnabled = Boolean(
      /** @type {HTMLInputElement} */ (
        document.getElementById('paymentEnabled')
      )?.checked,
    );
    const selectedProducts = Array.from(
      document.querySelectorAll('.product-item-checkbox:checked'),
    ).map((el) => ({
      id: /** @type {HTMLInputElement} */ (el).value,
      title: el.getAttribute('data-title')?.trim() || '',
      sku: el.getAttribute('data-sku')?.trim() || '',
    }));
    const selectedProduct = selectedProducts[0] || null;
    const productSku = selectedProduct?.sku || '';
    const missingSkuProducts = selectedProducts.filter((p) => !p.sku);
    return {
      fields,
      fieldSet,
      paymentEnabled,
      selectedProduct,
      selectedProducts,
      productSku,
      missingSkuProducts,
    };
  }

  function autoAddMissingFields(missingNames) {
    if (!missingNames.length || typeof addFieldRow !== 'function') return;
    const { fieldSet } = getFormState();
    let added = 0;
    missingNames.forEach((rawName) => {
      const lower = String(rawName).toLowerCase();
      if (fieldSet.has(lower)) return;
      const preset = KNOWN_FIELD_PRESETS[lower];
      addFieldRow(
        preset
          ? { ...preset }
          : { type: 'text', name: rawName, label: rawName, required: true },
      );
      fieldSet.add(lower);
      added++;
    });
    if (added > 0) {
      updateFieldCountBadge();
      syncBuilderToHidden();
      refreshLandingSnippets();
      renderVarChips();
      renderSheetSuggestions();
      showToast(
        `${added} فیلد موردنیاز با موفقیت به تب «فیلدها» اضافه شد.`,
        'success',
      );
    }
    refreshAllStatus();
  }

  // ---- Channel Toggles ----
  function applyChannelStates() {
    if (webhookToggle && webhookBody && webhookCard) {
      webhookBody.style.display = webhookToggle.checked ? 'flex' : 'none';
      webhookCard.classList.toggle('is-active', webhookToggle.checked);
    }
    if (sheetToggle && sheetBody && sheetCard) {
      sheetBody.style.display = sheetToggle.checked ? 'block' : 'none';
      sheetCard.classList.toggle('is-active', sheetToggle.checked);
    }
  }

  if (webhookToggle) {
    const hasExistingWebhook = Boolean(
      urlInput?.value.trim() ||
      bodyEl?.value.trim() ||
      document.querySelectorAll('.webhook-header-row').length > 0,
    );
    const isNewProfile = Boolean(
      document.getElementById('profile-edit-form') &&
      !hasExistingWebhook &&
      !sheetUrlInput?.value.trim(),
    );
    webhookToggle.checked = hasExistingWebhook || isNewProfile;
    webhookToggle.addEventListener('change', () => {
      applyChannelStates();
      refreshAllStatus();
    });
  }

  if (sheetToggle) {
    const hasExistingSheet = Boolean(sheetUrlInput?.value.trim());
    sheetToggle.checked = hasExistingSheet;
    sheetToggle.addEventListener('change', applyChannelStates);
  }
  applyChannelStates();

  // ---- Mode Switcher (Profile vs Manual on Form Editor) ----
  let currentIntegMode =
    profileIdInput && profileIdInput.value
      ? 'profile'
      : modeGrid &&
          !urlInput?.value.trim() &&
          !bodyEl?.value.trim() &&
          !sheetUrlInput?.value.trim() &&
          profileCards.length > 0
        ? 'profile'
        : 'manual';

  function setIntegMode(mode) {
    currentIntegMode = mode;
    modeGrid?.querySelectorAll('.integ-mode-card').forEach((card) => {
      card.classList.toggle(
        'active',
        card.getAttribute('data-integ-mode') === mode,
      );
    });
    if (profilePanel)
      profilePanel.style.display = mode === 'profile' ? 'block' : 'none';
    if (manualPanel)
      manualPanel.style.display = mode === 'manual' ? 'block' : 'none';
    if (mode === 'manual' && profileIdInput) {
      profileIdInput.value = '';
      profileCards.forEach((c) => c.classList.remove('selected'));
    }
    refreshAllStatus();
  }

  modeGrid?.querySelectorAll('.integ-mode-card').forEach((card) => {
    card.addEventListener('click', () => {
      const targetMode = card.getAttribute('data-integ-mode');
      if (
        targetMode === 'profile' &&
        profileIdInput &&
        !profileIdInput.value &&
        profileCards.length > 0
      ) {
        selectProfileCard(profileCards[0]);
      }
      setIntegMode(targetMode);
    });
  });

  document
    .getElementById('btn-switch-to-manual-empty')
    ?.addEventListener('click', () => setIntegMode('manual'));

  function getSelectedProfileData() {
    if (!profileIdInput?.value) return null;
    const card = profileCards.find(
      (c) => c.getAttribute('data-profile-id') === profileIdInput.value,
    );
    if (!card) return null;
    try {
      return JSON.parse(card.getAttribute('data-profile') || '{}');
    } catch {
      return null;
    }
  }

  function selectProfileCard(card) {
    const pid = card.getAttribute('data-profile-id') || '';
    if (profileIdInput) profileIdInput.value = pid;
    profileCards.forEach((c) => c.classList.toggle('selected', c === card));
    evaluateProfileReadiness();
  }

  profileCards.forEach((card) => {
    card.addEventListener('click', () => selectProfileCard(card));
  });

  let pendingMissingProfileFields = [];
  function evaluateProfileReadiness() {
    if (!readinessCard) return;
    const p = getSelectedProfileData();
    if (!p) {
      readinessCard.style.display = 'none';
      return;
    }
    readinessCard.style.display = 'block';
    const titleEl = document.getElementById('readiness-profile-title');
    const subEl = document.getElementById('readiness-profile-subtitle');
    const summaryEl = document.getElementById('readiness-status-summary');
    const listEl = document.getElementById('readiness-list');
    const autoBtn = document.getElementById('btn-autoadd-missing-profile');

    if (titleEl) titleEl.textContent = `بررسی آمادگی فرم برای قالب «${p.name}»`;
    const parts = [];
    if (p.hasWebhook) {
      parts.push(
        `وب‌هوک ${p.webhookMethod || 'POST'} (${p.hasBodyTemplate ? 'قالب JSON سفارشی' : 'استاندارد'})`,
      );
    }
    if (p.hasSheet) parts.push('گوگل شیت متصل');
    if (p.hasWebhookHeaders)
      parts.push(`${(p.webhookHeaderNames || []).length} هدر امنیتی`);
    if (subEl) subEl.textContent = parts.join(' • ') || 'بدون کانال فعال';

    const state = getFormState();
    const required = [...(p.requiredFormFields || [])];
    if (
      p.usesQuantity &&
      !p.usesPaymentVars &&
      !state.fieldSet.has('quantity')
    ) {
      required.push('quantity');
    }

    const pills = [];
    const missing = [];
    required.forEach((fieldName) => {
      const ok = state.fieldSet.has(fieldName.toLowerCase());
      if (!ok) missing.push(fieldName);
      pills.push({
        ok,
        text: ok ? `✓ فیلد ${fieldName}` : `⚠ فیلد ${fieldName} در فرم نیست`,
      });
    });

    let blockingIssues = missing.length;
    if (p.usesPaymentVars) {
      if (state.paymentEnabled) {
        pills.push({ ok: true, text: '✓ پرداخت آنلاین فعال است' });
        if (!state.selectedProducts.length) {
          blockingIssues++;
          pills.push({ ok: false, text: '⚠ محصولی در تب پرداخت انتخاب نشده' });
        } else if (p.requiresSku && state.missingSkuProducts.length > 0) {
          blockingIssues++;
          pills.push({
            ok: false,
            text:
              state.selectedProducts.length > 1
                ? '⚠ یکی از محصولات انتخابی کد SKU ندارد'
                : '⚠ محصول انتخابی کد SKU ندارد',
          });
        } else if (p.requiresSku) {
          const skus = state.selectedProducts
            .map((item) => item.sku)
            .join('، ');
          pills.push({ ok: true, text: `✓ SKU محصول: ${skus}` });
        }
      } else {
        blockingIssues++;
        pills.push({
          ok: false,
          text: '⚠ این قالب نیازمند فعال‌سازی «پرداخت آنلاین» است',
        });
      }
    }

    pendingMissingProfileFields = missing;
    if (autoBtn) {
      autoBtn.style.display = missing.length > 0 ? 'inline-flex' : 'none';
      autoBtn.textContent = `+ افزودن خودکار ${missing.length} فیلد ناقص به فرم`;
    }
    if (listEl) {
      listEl.innerHTML = pills
        .map(
          (pill) =>
            `<span class="readiness-pill ${pill.ok ? 'ok' : 'warn'}">${escapeHtml(pill.text)}</span>`,
        )
        .join('');
    }
    if (summaryEl) {
      summaryEl.className =
        'readiness-status-summary ' +
        (blockingIssues === 0 ? 'is-ok' : 'is-warn');
      summaryEl.textContent =
        blockingIssues === 0
          ? 'همه چیز آماده است! این فرم بدون هیچ خطایی با قالب انتخابی هماهنگ است.'
          : missing.length > 0
            ? 'برخی فیلدهای موردنیاز این قالب در فرم وجود ندارند. با یک کلیک دکمهٔ «افزودن خودکار» همه را اضافه کنید.'
            : 'تنظیمات پرداخت یا SKU محصول در تب «پرداخت آنلاین» نیاز به بررسی دارد.';
    }
  }

  document
    .getElementById('btn-autoadd-missing-profile')
    ?.addEventListener('click', () =>
      autoAddMissingFields(pendingMissingProfileFields),
    );

  document
    .getElementById('btn-detach-profile')
    ?.addEventListener('click', () => {
      const p = getSelectedProfileData();
      if (!p) return;
      if (urlInput) urlInput.value = p.webhookUrl || '';
      setMethod(p.webhookMethod || 'POST');
      if (bodyEl) bodyEl.value = p.webhookBodyTemplate || '';
      if (sheetUrlInput) sheetUrlInput.value = p.googleSheetUrl || '';
      const meta = p.googleSheetMeta || {};
      if (startRowInput) startRowInput.value = meta.startRow || 2;
      if (colMappingEl) {
        colMappingEl.value = meta.columns
          ? JSON.stringify(meta.columns, null, 2)
          : '';
      }
      if (webhookToggle)
        webhookToggle.checked = Boolean(p.hasWebhook || p.hasBodyTemplate);
      if (sheetToggle) sheetToggle.checked = Boolean(p.hasSheet);
      applyChannelStates();
      detectInitialBodyMode();
      initSheetMapperFromJson();
      setIntegMode('manual');
      showToast(
        p.hasWebhookHeaders
          ? 'تنظیمات کپی شد. توجه: هدرهای امنیتی قالب را در صورت نیاز مجدد وارد کنید.'
          : 'تنظیمات قالب برای ویرایش اختصاصی کپی شد.',
        'success',
      );
    });

  // ---- Segmented Method & Body Mode ----
  function setMethod(method) {
    const normalized = ['GET', 'POST', 'PUT'].includes(
      String(method).toUpperCase(),
    )
      ? String(method).toUpperCase()
      : 'POST';
    if (methodInput) methodInput.value = normalized;
    document.querySelectorAll('.method-btn').forEach((btn) => {
      btn.classList.toggle(
        'active',
        btn.getAttribute('data-method') === normalized,
      );
    });
    const bodyGroup = document.getElementById('webhook-body-template-group');
    if (bodyGroup)
      bodyGroup.style.display = normalized === 'GET' ? 'none' : 'flex';
    const hint = document.getElementById('webhook-method-hint');
    if (hint) {
      hint.innerHTML =
        normalized === 'GET'
          ? 'در روش <strong>GET</strong> بدنه‌ای ارسال نمی‌شود و متغیرها در آدرس وب‌هوک جایگذاری می‌شوند.'
          : 'در روش <strong>' +
            normalized +
            '</strong> اطلاعات در بدنهٔ درخواست (JSON) ارسال می‌شوند. روی هر متغیر پایین کلیک کنید تا درج شود.';
    }
    refreshAllStatus();
  }

  document.querySelectorAll('.method-btn').forEach((btn) => {
    btn.addEventListener('click', () =>
      setMethod(btn.getAttribute('data-method')),
    );
  });

  function applyBodyMode(mode, preserveExisting = false) {
    currentBodyMode = mode;
    document.querySelectorAll('.body-mode-card').forEach((c) => {
      c.classList.toggle('active', c.getAttribute('data-body-mode') === mode);
    });
    const crmUnitWrap = document.getElementById('crm-discount-unit-wrap');
    const crmSummary = document.getElementById('crm-mode-summary');
    const editorWrap = document.getElementById('webhook-body-editor-wrap');
    const palette = document.getElementById('var-palette');

    if (mode === 'standard') {
      if (!preserveExisting && bodyEl) bodyEl.value = '';
      if (crmUnitWrap) crmUnitWrap.style.display = 'none';
      if (crmSummary) crmSummary.style.display = 'none';
      if (editorWrap) editorWrap.style.display = 'none';
      if (palette) palette.style.display = 'none';
    } else if (mode === 'crm') {
      if (!preserveExisting && bodyEl) {
        bodyEl.value = buildCrmWebhookTemplate(currentCrmUnit === 'rial');
      }
      if (crmUnitWrap) crmUnitWrap.style.display = 'inline-flex';
      if (crmSummary) crmSummary.style.display = 'flex';
      if (editorWrap) editorWrap.style.display = 'none';
      if (palette) palette.style.display = 'none';
    } else {
      if (crmUnitWrap) crmUnitWrap.style.display = 'none';
      if (crmSummary) crmSummary.style.display = 'none';
      if (editorWrap) editorWrap.style.display = 'block';
      if (palette) palette.style.display = 'block';
    }
    refreshAllStatus();
  }

  function detectInitialBodyMode() {
    const val = (bodyEl?.value || '').trim();
    if (!val) {
      applyBodyMode('standard', true);
    } else if (val === buildCrmWebhookTemplate(true).trim()) {
      currentCrmUnit = 'rial';
      syncCrmUnitButtons();
      applyBodyMode('crm', true);
    } else if (val === buildCrmWebhookTemplate(false).trim()) {
      currentCrmUnit = 'toman';
      syncCrmUnitButtons();
      applyBodyMode('crm', true);
    } else {
      applyBodyMode('custom', true);
    }
  }

  function syncCrmUnitButtons() {
    document.querySelectorAll('[data-crm-unit]').forEach((b) => {
      b.classList.toggle(
        'active',
        b.getAttribute('data-crm-unit') === currentCrmUnit,
      );
    });
  }

  document.querySelectorAll('.body-mode-card').forEach((card) => {
    card.addEventListener('click', () => {
      applyBodyMode(card.getAttribute('data-body-mode'), false);
    });
  });

  document
    .getElementById('btn-edit-crm-json')
    ?.addEventListener('click', () => {
      applyBodyMode('custom', true);
      bodyEl?.focus();
    });

  document.querySelectorAll('[data-crm-unit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentCrmUnit = btn.getAttribute('data-crm-unit') || 'rial';
      syncCrmUnitButtons();
      if (bodyEl)
        bodyEl.value = buildCrmWebhookTemplate(currentCrmUnit === 'rial');
      refreshAllStatus();
    });
  });

  // ---- Format JSON Button ----
  document
    .getElementById('btn-format-webhook-body')
    ?.addEventListener('click', () => {
      const raw = (bodyEl?.value || '').trim();
      if (!raw) {
        showToast('قالب بدنه خالی است.', 'danger');
        return;
      }
      try {
        dryRunJsonTemplate(raw);
        showToast('ساختار JSON قالب معتبر است.', 'success');
      } catch {
        showToast(
          'ساختار JSON معتبر نیست؛ کوتیشن‌ها و کاماها را بررسی کنید.',
          'danger',
        );
      }
      refreshAllStatus();
    });

  // ---- Interactive Variable Chips Palette ----
  document.addEventListener('focusin', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    if (target?.classList?.contains('webhook-target-input')) {
      lastFocusedTarget = target;
      const badge = document.getElementById('var-target-badge');
      if (badge) {
        if (target.id === 'webhookUrl')
          badge.textContent = 'مقصد درج: آدرس وب‌هوک';
        else if (target.id === 'webhookBodyTemplate')
          badge.textContent = 'مقصد درج: بدنه JSON';
        else badge.textContent = 'مقصد درج: مقدار هدر';
      }
    }
  });

  document.querySelectorAll('[data-var-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentVarCat = btn.getAttribute('data-var-cat') || 'form';
      document
        .querySelectorAll('[data-var-cat]')
        .forEach((b) => b.classList.toggle('active', b === btn));
      renderVarChips();
    });
  });

  document.querySelectorAll('[data-var-unit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentVarUnit = btn.getAttribute('data-var-unit') || 'toman';
      document
        .querySelectorAll('[data-var-unit]')
        .forEach((b) => b.classList.toggle('active', b === btn));
      renderVarChips();
    });
  });

  function isInsideJsonQuotes(text, pos) {
    let inStr = false;
    for (let i = 0; i < pos; i++) {
      if (text[i] === '\\') {
        i++;
        continue;
      }
      if (text[i] === '"') inStr = !inStr;
    }
    return inStr;
  }

  function insertChipToken(token, preferStringInJson) {
    const target =
      lastFocusedTarget && document.contains(lastFocusedTarget)
        ? lastFocusedTarget
        : bodyEl || urlInput;
    if (!target) return;

    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    let insertion = token;

    if (
      target.id === 'webhookBodyTemplate' &&
      preferStringInJson &&
      !isInsideJsonQuotes(target.value, start)
    ) {
      insertion = `"${token}"`;
    }

    target.value =
      target.value.slice(0, start) + insertion + target.value.slice(end);
    target.focus();
    const nextPos = start + insertion.length;
    target.setSelectionRange(nextPos, nextPos);
    refreshAllStatus();
  }

  function renderVarChips() {
    const grid = document.getElementById('var-chips-grid');
    if (!grid) return;
    const rial = currentVarUnit === 'rial';
    let items = [];

    if (currentVarCat === 'form') {
      const formFields =
        isFormEditor && typeof getFieldsFromBuilder === 'function'
          ? getFieldsFromBuilder()
          : [
              { name: 'fname', label: 'نام', type: 'text' },
              { name: 'lname', label: 'نام خانوادگی', type: 'text' },
              { name: 'mobile', label: 'موبایل', type: 'tel' },
              { name: 'city_id', label: 'شناسه شهر', type: 'number' },
              { name: 'gender', label: 'جنسیت', type: 'select' },
              { name: 'address', label: 'آدرس', type: 'textarea' },
              { name: 'postal_code', label: 'کد پستی', type: 'text' },
            ];
      items = formFields.map((f) => ({
        title: f.label || f.name,
        token: `$${f.name}$`,
        quoteInJson: f.type !== 'number',
      }));
    } else if (currentVarCat === 'payment') {
      items = [
        { title: 'شماره فاکتور', token: '$invoice_id$', quoteInJson: false },
        { title: 'کد محصول (SKU)', token: '$product_sku$', quoteInJson: false },
        { title: 'تعداد سفارش', token: '$quantity$', quoteInJson: false },
        {
          title: 'وضعیت پرداخت (yes/no)',
          token: '$payment_paid$',
          quoteInJson: true,
        },
        {
          title: 'کد پیگیری درگاه',
          token: '$payment_ref_id$',
          quoteInJson: true,
        },
        {
          title: rial ? 'مبلغ پرداختی (ریال)' : 'مبلغ پرداختی (تومان)',
          token: rial ? 'toRial($payment_amount$)' : '$payment_amount$',
          quoteInJson: false,
        },
        {
          title: rial ? 'جمع تخفیف (ریال)' : 'جمع تخفیف (تومان)',
          token: rial ? '$total_discount_toRial$' : '$total_discount$',
          quoteInJson: false,
        },
        {
          title: 'آرایه محصولات CRM',
          token: '$order_products_json$',
          quoteInJson: false,
        },
        {
          title: rial ? 'آرایه تخفیف CRM (ریال)' : 'آرایه تخفیف CRM (تومان)',
          token: rial
            ? '$discount_products_toRial_json$'
            : '$discount_products_json$',
          quoteInJson: false,
        },
      ];
    } else {
      items = [
        { title: 'کلید فرم', token: '$form_key$', quoteInJson: true },
        { title: 'عنوان فرم', token: '$form_title$', quoteInJson: true },
        { title: 'شناسه ثبت', token: '$submission_id$', quoteInJson: true },
        { title: 'زمان ثبت (ISO)', token: '$created_at$', quoteInJson: true },
      ];
    }

    grid.innerHTML = '';
    if (!items.length) {
      grid.innerHTML =
        '<span style="font-size:0.8rem; color:var(--text-muted);">هنوز فیلدی در تب «فیلدها» تعریف نشده است.</span>';
      return;
    }
    items.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'var-chip';
      btn.innerHTML = `<span>${escapeHtml(item.title)}</span><code dir="ltr">${escapeHtml(item.token)}</code>`;
      btn.addEventListener('click', () =>
        insertChipToken(item.token, item.quoteInJson),
      );
      grid.appendChild(btn);
    });
  }

  // ---- Header Presets ----
  document.querySelectorAll('[data-preset-header]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.getAttribute('data-preset-header') || '';
      const prefix = btn.getAttribute('data-preset-prefix') || '';
      addWebhookHeader(name, prefix);
      const acc = document.getElementById('webhook-headers-accordion');
      if (acc) acc.setAttribute('open', '');
    });
  });

  // ---- Manual Validation & Live Preview ----
  let pendingMissingManualFields = [];
  function evaluateManualStatus() {
    const box = document.getElementById('webhook-template-validation-box');
    const msgEl = document.getElementById('webhook-template-validation-msg');
    const autoBtn = document.getElementById('btn-autoadd-missing-manual');
    const method = (methodInput?.value || 'POST').toUpperCase();
    const rawBody = method === 'GET' ? '' : (bodyEl?.value || '').trim();
    const urlVal = (urlInput?.value || '').trim();

    if (webhookToggle && !webhookToggle.checked) {
      if (box) box.style.display = 'none';
      return;
    }

    const preview = renderSampleLiveRequest(urlVal, rawBody, method);
    const previewUrlEl = document.getElementById('live-preview-url');
    const previewJsonEl = document.getElementById('live-preview-json');
    if (previewUrlEl) previewUrlEl.textContent = `${method} ${preview.url}`;
    if (previewJsonEl) previewJsonEl.textContent = preview.jsonText;

    let jsonErr = false;
    if (rawBody) {
      try {
        dryRunJsonTemplate(rawBody);
      } catch {
        jsonErr = true;
      }
    }

    if (jsonErr) {
      if (box && msgEl) {
        box.style.display = 'flex';
        box.className = 'validation-banner is-err';
        msgEl.textContent =
          'ساختار JSON بدنه معتبر نیست؛ کوتیشن‌ها، کاماها و آکولادها را بررسی کنید.';
      }
      if (autoBtn) autoBtn.style.display = 'none';
      return;
    }

    if (!isFormEditor) {
      if (box && msgEl) {
        if (rawBody || urlVal) {
          box.style.display = 'flex';
          box.className = 'validation-banner is-ok';
          msgEl.textContent =
            'ساختار قالب معتبر است و آمادهٔ ذخیره روی فرم‌ها می‌باشد.';
        } else {
          box.style.display = 'none';
        }
      }
      return;
    }

    const headerValues = Array.from(
      document.querySelectorAll('.webhook-header-value'),
    )
      .map((el) => /** @type {HTMLInputElement} */ (el).value)
      .join(' ');
    const usedVars = collectTemplateVarsInUi(
      `${urlVal} ${headerValues} ${rawBody}`,
    );
    const state = getFormState();
    const missing = [];
    let paymentError = '';

    usedVars.forEach((v) => {
      const lower = v.toLowerCase();
      if (
        KNOWN_SYSTEM_VARS.has(lower) ||
        lower.startsWith('utm_') ||
        lower.startsWith('sp_utm_')
      ) {
        if (PAYMENT_ONLY_VARS.has(lower) && !state.paymentEnabled) {
          paymentError = `متغیر «${v}» استفاده شده ولی «پرداخت آنلاین» فرم خاموش است.`;
        } else if (
          SKU_ONLY_VARS.has(lower) &&
          state.paymentEnabled &&
          state.selectedProducts.length > 0 &&
          state.missingSkuProducts.length > 0
        ) {
          paymentError =
            state.selectedProducts.length > 1
              ? 'در قالب از کد محصول (SKU) استفاده شده ولی یکی از محصولات انتخاب‌شده SKU ندارد.'
              : 'در قالب از کد محصول (SKU) استفاده شده ولی محصول انتخاب‌شده SKU ندارد.';
        }
        return;
      }
      if (!state.fieldSet.has(lower)) missing.push(v);
    });

    pendingMissingManualFields = missing;
    if (autoBtn) {
      autoBtn.style.display = missing.length > 0 ? 'inline-flex' : 'none';
      autoBtn.textContent = `+ افزودن خودکار ${missing.length} فیلد ناقص به فرم`;
    }

    if (box && msgEl) {
      if (missing.length > 0 || paymentError) {
        box.style.display = 'flex';
        box.className = 'validation-banner is-warn';
        msgEl.textContent =
          missing.length > 0
            ? `فیلدهای زیر در تب «فیلدها» تعریف نشده‌اند: ${missing.join('، ')}`
            : paymentError;
      } else if (rawBody || urlVal) {
        box.style.display = 'flex';
        box.className = 'validation-banner is-ok';
        msgEl.textContent =
          'همهٔ متغیرها با فیلدهای فرم هماهنگ و آمادهٔ ارسال هستند.';
      } else {
        box.style.display = 'none';
      }
    }
  }

  document
    .getElementById('btn-autoadd-missing-manual')
    ?.addEventListener('click', () =>
      autoAddMissingFields(pendingMissingManualFields),
    );

  [urlInput, bodyEl].forEach((el) => {
    el?.addEventListener('input', refreshAllStatus);
  });
  document.addEventListener('input', (e) => {
    if (
      /** @type {HTMLElement} */ (e.target)?.closest?.('#webhook-header-editor')
    ) {
      refreshAllStatus();
    }
  });

  // ---- Visual Google Sheet Column Mapper ----
  const mapperRowsEl = document.getElementById('sheet-mapper-rows');
  const rawJsonToggle = /** @type {HTMLInputElement} */ (
    document.getElementById('sheet-raw-json-toggle')
  );
  const rawJsonWrap = document.getElementById('sheet-raw-json-wrap');

  function sheetColLetters(count = 52) {
    const cols = [];
    for (let i = 0; i < count; i++) {
      let n = i;
      let s = '';
      while (n >= 0) {
        s = String.fromCharCode((n % 26) + 65) + s;
        n = Math.floor(n / 26) - 1;
      }
      cols.push(s);
    }
    return cols;
  }
  const SHEET_COLS = sheetColLetters(52);

  function renderSheetSuggestions() {
    const dl = document.getElementById('sheet-field-suggestions');
    if (!dl || !isFormEditor || typeof getFieldsFromBuilder !== 'function')
      return;
    dl.innerHTML = '';
    getFieldsFromBuilder().forEach((f) => {
      const opt = document.createElement('option');
      opt.value = f.name;
      opt.label = f.label || f.name;
      dl.appendChild(opt);
    });
  }

  function syncMapperToColumnJson() {
    if (!colMappingEl || !mapperRowsEl) return;
    if (rawJsonToggle?.checked) return;
    const obj = {};
    mapperRowsEl.querySelectorAll('.sheet-mapper-row').forEach((row) => {
      const f = row.querySelector('.sheet-col-field')?.value?.trim();
      const c = row.querySelector('.sheet-col-letter')?.value?.trim();
      if (f && c) obj[f] = c;
    });
    colMappingEl.value = Object.keys(obj).length
      ? JSON.stringify(obj, null, 2)
      : '';
  }

  function addSheetMapperRow(fieldName = '', colLetter = '') {
    if (!mapperRowsEl) return;
    const row = document.createElement('div');
    row.className = 'sheet-mapper-row';

    const fieldInp = document.createElement('input');
    fieldInp.type = 'text';
    fieldInp.className = 'form-control sheet-col-field';
    fieldInp.dir = 'ltr';
    fieldInp.placeholder = 'نام فیلد (مثلاً mobile)';
    fieldInp.setAttribute('list', 'sheet-field-suggestions');
    fieldInp.value = fieldName;

    const arrow = document.createElement('span');
    arrow.className = 'sheet-mapper-arrow';
    arrow.textContent = '←';

    const colSel = document.createElement('select');
    colSel.className = 'form-control sheet-col-letter';
    colSel.dir = 'ltr';
    colSel.setAttribute('data-tom-select-off', 'true');
    const nextLetter =
      colLetter ||
      SHEET_COLS[mapperRowsEl.querySelectorAll('.sheet-mapper-row').length] ||
      'A';
    if (!SHEET_COLS.includes(nextLetter)) {
      const customOpt = document.createElement('option');
      customOpt.value = nextLetter;
      customOpt.textContent = `ستون ${nextLetter}`;
      colSel.appendChild(customOpt);
    }
    SHEET_COLS.forEach((col) => {
      const opt = document.createElement('option');
      opt.value = col;
      opt.textContent = `ستون ${col}`;
      if (col === nextLetter) opt.selected = true;
      colSel.appendChild(opt);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-secondary btn-sm';
    delBtn.textContent = 'حذف';
    delBtn.addEventListener('click', () => {
      row.remove();
      syncMapperToColumnJson();
    });

    fieldInp.addEventListener('input', syncMapperToColumnJson);
    colSel.addEventListener('change', syncMapperToColumnJson);

    row.appendChild(fieldInp);
    row.appendChild(arrow);
    row.appendChild(colSel);
    row.appendChild(delBtn);
    mapperRowsEl.appendChild(row);
    syncMapperToColumnJson();
  }

  function initSheetMapperFromJson() {
    if (!mapperRowsEl || !colMappingEl) return;
    mapperRowsEl.innerHTML = '';
    let parsed = {};
    try {
      const raw = colMappingEl.value.trim();
      if (raw) parsed = JSON.parse(raw);
    } catch {
      parsed = {};
    }
    const entries = Object.entries(parsed || {});
    if (entries.length > 0) {
      entries.forEach(([fieldName, col]) =>
        addSheetMapperRow(fieldName, String(col)),
      );
    }
  }

  document
    .getElementById('btn-add-sheet-col')
    ?.addEventListener('click', () => addSheetMapperRow());

  document
    .getElementById('btn-autofill-sheet-cols')
    ?.addEventListener('click', () => {
      if (typeof getFieldsFromBuilder !== 'function' || !mapperRowsEl) return;
      const fields = getFieldsFromBuilder();
      if (!fields.length) {
        showToast('ابتدا در تب «فیلدها» فیلدهای فرم را اضافه کنید.', 'danger');
        return;
      }
      mapperRowsEl.innerHTML = '';
      fields.forEach((f, idx) => {
        addSheetMapperRow(f.name, SHEET_COLS[idx] || 'Z');
      });
      showToast(
        'تمام فیلدهای فرم به‌ترتیب به ستون‌های A, B, C... متصل شدند.',
        'success',
      );
    });

  rawJsonToggle?.addEventListener('change', () => {
    if (!rawJsonWrap) return;
    if (rawJsonToggle.checked) {
      syncMapperToColumnJson();
      rawJsonWrap.style.display = 'block';
      if (mapperRowsEl) mapperRowsEl.style.display = 'none';
    } else {
      initSheetMapperFromJson();
      rawJsonWrap.style.display = 'none';
      if (mapperRowsEl) mapperRowsEl.style.display = 'flex';
    }
  });

  // ---- cURL Importer Modal ----
  const curlDialog = /** @type {HTMLDialogElement} */ (
    document.getElementById('curl-import-dialog')
  );
  const curlInput = /** @type {HTMLTextAreaElement} */ (
    document.getElementById('curl-import-input')
  );
  const curlErrEl = document.getElementById('curl-import-error');

  document
    .getElementById('btn-open-curl-modal')
    ?.addEventListener('click', () => {
      if (curlErrEl) curlErrEl.style.display = 'none';
      curlDialog?.showModal();
    });
  ['btn-close-curl-modal', 'btn-cancel-curl-modal'].forEach((id) => {
    document
      .getElementById(id)
      ?.addEventListener('click', () => curlDialog?.close());
  });
  curlDialog?.addEventListener('click', (e) => {
    if (e.target === curlDialog) curlDialog.close();
  });

  document.getElementById('btn-apply-curl')?.addEventListener('click', () => {
    try {
      const parsed = parseCurlCommand(curlInput?.value || '');
      if (webhookToggle) webhookToggle.checked = true;
      applyChannelStates();
      if (urlInput) urlInput.value = parsed.url;
      setMethod(parsed.method);
      if (parsed.headers.length > 0) {
        const headerList = document.getElementById('webhook-header-list');
        if (headerList) headerList.innerHTML = '';
        parsed.headers.forEach((h) => addWebhookHeader(h.name, h.value));
        document
          .getElementById('webhook-headers-accordion')
          ?.setAttribute('open', '');
      }
      if (parsed.body && bodyEl) {
        bodyEl.value = parsed.body;
        applyBodyMode('custom', true);
      } else if (parsed.method !== 'GET') {
        applyBodyMode('standard', false);
      }
      curlDialog?.close();
      showToast('دستور cURL با موفقیت روی فرم اعمال شد.', 'success');
    } catch (err) {
      if (curlErrEl) {
        curlErrEl.style.display = 'block';
        curlErrEl.textContent =
          err instanceof Error ? err.message : 'خواندن دستور cURL ناموفق بود';
      }
    }
  });

  // ---- Form Submit Cleanup ----
  const parentForm =
    document.getElementById('form-edit-form') ||
    document.getElementById('profile-edit-form');
  parentForm?.addEventListener('submit', () => {
    syncWebhookHeaders();
    syncMapperToColumnJson();
    if (!profileIdInput || currentIntegMode === 'manual') {
      if (webhookToggle && !webhookToggle.checked) {
        if (urlInput) urlInput.value = '';
        if (bodyEl) bodyEl.value = '';
        const hInput = /** @type {HTMLInputElement} */ (
          document.getElementById('webhookHeaderRows')
        );
        if (hInput) hInput.value = '[]';
      }
      if (sheetToggle && !sheetToggle.checked) {
        if (sheetUrlInput) sheetUrlInput.value = '';
        if (colMappingEl) colMappingEl.value = '';
      }
    }
  });

  function refreshAllStatus() {
    renderVarChips();
    renderSheetSuggestions();
    if (profileIdInput && currentIntegMode === 'profile') {
      evaluateProfileReadiness();
    } else {
      evaluateManualStatus();
    }
    if (window.__refreshAbandonedCartUi) {
      window.__refreshAbandonedCartUi();
    }
  }

  window.__refreshIntegrationsUi = refreshAllStatus;

  // Initial setup
  initSheetMapperFromJson();
  setMethod(methodInput?.value || 'POST');
  detectInitialBodyMode();
  if (modeGrid) {
    setIntegMode(currentIntegMode);
    if (
      currentIntegMode === 'profile' &&
      profileIdInput &&
      !profileIdInput.value &&
      profileCards.length > 0
    ) {
      selectProfileCard(profileCards[0]);
    }
  } else {
    refreshAllStatus();
  }
}

// =====================================================================
//  Abandoned Cart Webhook Builder (Payment Tab)
// =====================================================================

function syncAbandonedWebhookHeaders() {
  const input = /** @type {HTMLInputElement | null} */ (
    document.getElementById('abandonedWebhookHeaderRows')
  );
  if (!input) return;
  const rows = Array.from(
    document.querySelectorAll('.abandoned-webhook-header-row'),
  );
  input.value = JSON.stringify(
    rows.map((row) => ({
      name: row.querySelector('.abandoned-webhook-header-name')?.value || '',
      value: row.querySelector('.abandoned-webhook-header-value')?.value || '',
    })),
  );
  const countPill = document.getElementById('abandoned-headers-count-pill');
  if (countPill) {
    const activeCount = rows.filter(
      (r) =>
        (r.querySelector('.abandoned-webhook-header-name')?.value || '').trim() !==
        '',
    ).length;
    countPill.textContent = `${activeCount} هدر`;
  }
}

function addAbandonedWebhookHeader(presetName = '', presetValue = '') {
  const list = document.getElementById('abandoned-webhook-header-list');
  if (!list || list.children.length >= 32) return;
  const row = document.createElement('div');
  row.className = 'grid-2 abandoned-webhook-header-row';
  row.style.marginTop = '.5rem';

  const nameInp = document.createElement('input');
  nameInp.className = 'form-control abandoned-webhook-header-name';
  nameInp.dir = 'ltr';
  nameInp.setAttribute('aria-label', 'نام هدر');
  nameInp.maxLength = 128;
  nameInp.placeholder = 'Authorization';
  nameInp.value = presetName;

  const valWrap = document.createElement('div');
  valWrap.style.cssText =
    'display:flex; gap:.5rem; min-width:0; align-items:center;';

  const valInp = document.createElement('input');
  valInp.type = 'text';
  valInp.className =
    'form-control abandoned-webhook-header-value abandoned-webhook-target-input';
  valInp.dir = 'ltr';
  valInp.setAttribute('aria-label', 'مقدار هدر');
  valInp.autocomplete = 'new-password';
  valInp.maxLength = 4096;
  valInp.value = presetValue;

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'btn btn-secondary btn-sm btn-remove-abandoned-header';
  delBtn.textContent = 'حذف';

  valWrap.appendChild(valInp);
  valWrap.appendChild(delBtn);
  row.appendChild(nameInp);
  row.appendChild(valWrap);
  list.appendChild(row);
  syncAbandonedWebhookHeaders();
  if (!presetName) nameInp.focus();
  else valInp.focus();
}

function initAbandonedCartWebhookUi() {
  const enabledCheckbox = /** @type {HTMLInputElement | null} */ (
    document.getElementById('abandonedCartEnabled')
  );
  const settingsEl = document.getElementById('abandoned-cart-settings');
  const profileIdInput = /** @type {HTMLInputElement | null} */ (
    document.getElementById('abandonedProfileId')
  );
  const modeGrid = document.getElementById('abandoned-integ-mode-grid');
  const profilePanel = document.getElementById('abandoned-mode-profile-panel');
  const manualPanel = document.getElementById('abandoned-mode-manual-panel');
  const profileCards = Array.from(
    document.querySelectorAll('.abandoned-profile-card'),
  );
  const readinessCard = document.getElementById(
    'abandoned-profile-readiness-card',
  );
  const methodInput = /** @type {HTMLInputElement | null} */ (
    document.getElementById('abandonedWebhookMethod')
  );
  const urlInput = /** @type {HTMLInputElement | null} */ (
    document.getElementById('abandonedWebhookUrl')
  );
  const bodyEl = /** @type {HTMLTextAreaElement | null} */ (
    document.getElementById('abandonedWebhookBodyTemplate')
  );

  if (!enabledCheckbox || !settingsEl || !profileIdInput) return;

  let currentVarCat = 'form';
  let currentVarUnit = 'toman';
  let currentCrmUnit = 'rial';
  let currentMode = profileIdInput.value
    ? 'profile'
    : !urlInput?.value.trim() &&
        !bodyEl?.value.trim() &&
        document.querySelectorAll('.abandoned-webhook-header-row').length === 0 &&
        profileCards.length > 0
      ? 'profile'
      : 'manual';
  let lastFocusedTarget = bodyEl || urlInput;

  const abandonedSampleOverrides = {
    webhook_event: 'abandoned_cart',
    payment_status: 'PENDING',
    payment_paid: 'no',
    payment_error: 'پرداخت در درگاه موفق نبوده است.',
    payment_ref_id: '',
    payment_card_number: '',
    payment_verified_at: '',
    payment_settled_at: '',
  };

  function getFormState() {
    const fields =
      typeof getFieldsFromBuilder === 'function' ? getFieldsFromBuilder() : [];
    const fieldSet = new Set(fields.map((f) => String(f.name).toLowerCase()));
    const paymentEnabled = Boolean(
      /** @type {HTMLInputElement | null} */ (
        document.getElementById('paymentEnabled')
      )?.checked,
    );
    const selectedProducts = Array.from(
      document.querySelectorAll('.product-item-checkbox:checked'),
    ).map((el) => ({
      id: /** @type {HTMLInputElement} */ (el).value,
      sku: el.getAttribute('data-sku')?.trim() || '',
    }));
    const missingSkuProducts = selectedProducts.filter((p) => !p.sku);
    return {
      fields,
      fieldSet,
      paymentEnabled,
      selectedProducts,
      missingSkuProducts,
    };
  }

  function autoAddMissingFields(missingNames) {
    if (!missingNames.length || typeof addFieldRow !== 'function') return;
    const { fieldSet } = getFormState();
    let added = 0;
    missingNames.forEach((rawName) => {
      const lower = String(rawName).toLowerCase();
      if (fieldSet.has(lower)) return;
      const preset = KNOWN_FIELD_PRESETS[lower];
      addFieldRow(
        preset
          ? { ...preset }
          : { type: 'text', name: rawName, label: rawName, required: true },
      );
      fieldSet.add(lower);
      added++;
    });
    if (added > 0) {
      updateFieldCountBadge();
      syncBuilderToHidden();
      refreshLandingSnippets();
      showToast(
        `${added} فیلد موردنیاز با موفقیت به تب «فیلدها» اضافه شد.`,
        'success',
      );
    }
    if (window.__refreshIntegrationsUi) window.__refreshIntegrationsUi();
    else refreshAll();
  }

  function setMode(mode) {
    currentMode = mode;
    modeGrid?.querySelectorAll('.integ-mode-card').forEach((card) => {
      card.classList.toggle(
        'active',
        card.getAttribute('data-abandoned-integ-mode') === mode,
      );
    });
    if (profilePanel)
      profilePanel.style.display = mode === 'profile' ? 'block' : 'none';
    if (manualPanel)
      manualPanel.style.display = mode === 'manual' ? 'block' : 'none';
    if (mode === 'manual') {
      profileIdInput.value = '';
      profileCards.forEach((c) => c.classList.remove('selected'));
    }
    refreshAll();
  }

  modeGrid?.querySelectorAll('.integ-mode-card').forEach((card) => {
    card.addEventListener('click', () => {
      const targetMode = card.getAttribute('data-abandoned-integ-mode');
      if (
        targetMode === 'profile' &&
        !profileIdInput.value &&
        profileCards.length > 0
      ) {
        selectProfileCard(profileCards[0]);
      }
      setMode(targetMode);
    });
  });

  document
    .getElementById('btn-abandoned-switch-to-manual-empty')
    ?.addEventListener('click', () => setMode('manual'));

  function getSelectedProfileData() {
    if (!profileIdInput.value) return null;
    const card = profileCards.find(
      (c) => c.getAttribute('data-abandoned-profile-id') === profileIdInput.value,
    );
    if (!card) return null;
    try {
      return JSON.parse(card.getAttribute('data-profile') || '{}');
    } catch {
      return null;
    }
  }

  function selectProfileCard(card) {
    profileIdInput.value =
      card.getAttribute('data-abandoned-profile-id') || '';
    profileCards.forEach((c) => c.classList.toggle('selected', c === card));
    evaluateProfileReadiness();
  }

  profileCards.forEach((card) => {
    card.addEventListener('click', () => selectProfileCard(card));
  });

  let pendingMissingProfileFields = [];
  function evaluateProfileReadiness() {
    if (!readinessCard) return;
    const p = getSelectedProfileData();
    if (!p) {
      readinessCard.style.display = 'none';
      return;
    }
    readinessCard.style.display = 'block';
    const titleEl = document.getElementById('abandoned-readiness-profile-title');
    const subEl = document.getElementById(
      'abandoned-readiness-profile-subtitle',
    );
    const summaryEl = document.getElementById(
      'abandoned-readiness-status-summary',
    );
    const listEl = document.getElementById('abandoned-readiness-list');
    const autoBtn = document.getElementById(
      'btn-autoadd-missing-abandoned-profile',
    );

    if (titleEl) {
      titleEl.textContent = `بررسی آمادگی فرم برای قالب سبد رهاشده «${p.name}»`;
    }
    const parts = [];
    if (p.hasWebhook) {
      parts.push(
        `وب‌هوک ${p.webhookMethod || 'POST'} (${p.hasBodyTemplate ? 'قالب JSON سفارشی' : 'استاندارد'})`,
      );
    } else {
      parts.push('فاقد آدرس وب‌هوک');
    }
    if (p.hasWebhookHeaders) {
      parts.push(`${(p.webhookHeaderNames || []).length} هدر امنیتی`);
    }
    if (subEl) subEl.textContent = parts.join(' • ');

    const state = getFormState();
    const required = [...(p.requiredFormFields || [])];
    const pills = [];
    const missing = [];
    required.forEach((fieldName) => {
      const ok = state.fieldSet.has(fieldName.toLowerCase());
      if (!ok) missing.push(fieldName);
      pills.push({
        ok,
        text: ok ? `✓ فیلد ${fieldName}` : `⚠ فیلد ${fieldName} در فرم نیست`,
      });
    });

    let blockingIssues = missing.length;
    if (!p.hasWebhook) {
      blockingIssues++;
      pills.push({ ok: false, text: '⚠ این قالب آدرس وب‌هوک ندارد' });
    }
    if (p.requiresSku && state.missingSkuProducts.length > 0) {
      blockingIssues++;
      pills.push({
        ok: false,
        text: '⚠ یکی از محصولات انتخابی کد SKU ندارد',
      });
    }

    pendingMissingProfileFields = missing;
    if (autoBtn) {
      autoBtn.style.display = missing.length > 0 ? 'inline-flex' : 'none';
      autoBtn.textContent = `+ افزودن خودکار ${missing.length} فیلد ناقص به فرم`;
    }
    if (listEl) {
      listEl.innerHTML = pills
        .map(
          (pill) =>
            `<span class="readiness-pill ${pill.ok ? 'ok' : 'warn'}">${escapeHtml(pill.text)}</span>`,
        )
        .join('');
    }
    if (summaryEl) {
      summaryEl.className =
        'readiness-status-summary ' +
        (blockingIssues === 0 ? 'is-ok' : 'is-warn');
      summaryEl.textContent =
        blockingIssues === 0
          ? 'همه چیز آماده است! قالب انتخابی با این فرم هماهنگ است.'
          : 'موارد علامت‌گذاری‌شده را برای اجرای بدون خطای وب‌هوک سبد رهاشده بررسی کنید.';
    }
  }

  document
    .getElementById('btn-autoadd-missing-abandoned-profile')
    ?.addEventListener('click', () =>
      autoAddMissingFields(pendingMissingProfileFields),
    );

  document
    .getElementById('btn-detach-abandoned-profile')
    ?.addEventListener('click', () => {
      const p = getSelectedProfileData();
      if (!p) return;
      if (urlInput) urlInput.value = p.webhookUrl || '';
      setMethod(p.webhookMethod || 'POST');
      if (bodyEl) bodyEl.value = p.webhookBodyTemplate || '';
      detectInitialBodyMode();
      setMode('manual');
      showToast(
        p.hasWebhookHeaders
          ? 'تنظیمات کپی شد. توجه: هدرهای امنیتی قالب را در صورت نیاز مجدد وارد کنید.'
          : 'تنظیمات قالب برای ویرایش اختصاصی سبد رهاشده کپی شد.',
        'success',
      );
    });

  function setMethod(method) {
    const normalized = ['GET', 'POST', 'PUT'].includes(
      String(method).toUpperCase(),
    )
      ? String(method).toUpperCase()
      : 'POST';
    if (methodInput) methodInput.value = normalized;
    document.querySelectorAll('.abandoned-method-btn').forEach((btn) => {
      btn.classList.toggle(
        'active',
        btn.getAttribute('data-abandoned-method') === normalized,
      );
    });
    const bodyGroup = document.getElementById(
      'abandoned-webhook-body-template-group',
    );
    if (bodyGroup)
      bodyGroup.style.display = normalized === 'GET' ? 'none' : 'flex';
    const hint = document.getElementById('abandoned-webhook-method-hint');
    if (hint) {
      hint.innerHTML =
        normalized === 'GET'
          ? 'در روش <strong>GET</strong> بدنه‌ای ارسال نمی‌شود و متغیرها در آدرس وب‌هوک جایگذاری می‌شوند.'
          : 'در روش <strong>' +
            normalized +
            '</strong> اطلاعات در بدنهٔ درخواست (JSON) ارسال می‌شوند. روی هر متغیر پایین کلیک کنید تا درج شود.';
    }
    refreshAll();
  }

  document.querySelectorAll('.abandoned-method-btn').forEach((btn) => {
    btn.addEventListener('click', () =>
      setMethod(btn.getAttribute('data-abandoned-method')),
    );
  });

  function applyBodyMode(mode, preserveExisting = false) {
    document.querySelectorAll('.abandoned-body-mode-card').forEach((c) => {
      c.classList.toggle(
        'active',
        c.getAttribute('data-abandoned-body-mode') === mode,
      );
    });
    const crmUnitWrap = document.getElementById(
      'abandoned-crm-discount-unit-wrap',
    );
    const crmSummary = document.getElementById('abandoned-crm-mode-summary');
    const editorWrap = document.getElementById(
      'abandoned-webhook-body-editor-wrap',
    );
    const palette = document.getElementById('abandoned-var-palette');

    if (mode === 'standard') {
      if (!preserveExisting && bodyEl) bodyEl.value = '';
      if (crmUnitWrap) crmUnitWrap.style.display = 'none';
      if (crmSummary) crmSummary.style.display = 'none';
      if (editorWrap) editorWrap.style.display = 'none';
      if (palette) palette.style.display = 'none';
    } else if (mode === 'crm') {
      if (!preserveExisting && bodyEl) {
        bodyEl.value = buildCrmWebhookTemplate(currentCrmUnit === 'rial');
      }
      if (crmUnitWrap) crmUnitWrap.style.display = 'inline-flex';
      if (crmSummary) crmSummary.style.display = 'flex';
      if (editorWrap) editorWrap.style.display = 'none';
      if (palette) palette.style.display = 'none';
    } else {
      if (crmUnitWrap) crmUnitWrap.style.display = 'none';
      if (crmSummary) crmSummary.style.display = 'none';
      if (editorWrap) editorWrap.style.display = 'block';
      if (palette) palette.style.display = 'block';
    }
    refreshAll();
  }

  function syncCrmUnitButtons() {
    document.querySelectorAll('[data-abandoned-crm-unit]').forEach((b) => {
      b.classList.toggle(
        'active',
        b.getAttribute('data-abandoned-crm-unit') === currentCrmUnit,
      );
    });
  }

  function detectInitialBodyMode() {
    const val = (bodyEl?.value || '').trim();
    if (!val) {
      applyBodyMode('standard', true);
    } else if (val === buildCrmWebhookTemplate(true).trim()) {
      currentCrmUnit = 'rial';
      syncCrmUnitButtons();
      applyBodyMode('crm', true);
    } else if (val === buildCrmWebhookTemplate(false).trim()) {
      currentCrmUnit = 'toman';
      syncCrmUnitButtons();
      applyBodyMode('crm', true);
    } else {
      applyBodyMode('custom', true);
    }
  }

  document.querySelectorAll('.abandoned-body-mode-card').forEach((card) => {
    card.addEventListener('click', () => {
      applyBodyMode(card.getAttribute('data-abandoned-body-mode'), false);
    });
  });

  document
    .getElementById('btn-edit-abandoned-crm-json')
    ?.addEventListener('click', () => {
      applyBodyMode('custom', true);
      bodyEl?.focus();
    });

  document.querySelectorAll('[data-abandoned-crm-unit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentCrmUnit = btn.getAttribute('data-abandoned-crm-unit') || 'rial';
      syncCrmUnitButtons();
      if (bodyEl) {
        bodyEl.value = buildCrmWebhookTemplate(currentCrmUnit === 'rial');
      }
      refreshAll();
    });
  });

  document
    .getElementById('btn-format-abandoned-webhook-body')
    ?.addEventListener('click', () => {
      const raw = (bodyEl?.value || '').trim();
      if (!raw) {
        showToast('قالب بدنه خالی است.', 'danger');
        return;
      }
      try {
        dryRunJsonTemplate(raw);
        showToast('ساختار JSON قالب معتبر است.', 'success');
      } catch {
        showToast(
          'ساختار JSON معتبر نیست؛ کوتیشن‌ها و کاماها را بررسی کنید.',
          'danger',
        );
      }
      refreshAll();
    });

  document.addEventListener('focusin', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    if (target?.classList?.contains('abandoned-webhook-target-input')) {
      lastFocusedTarget = target;
      const badge = document.getElementById('abandoned-var-target-badge');
      if (badge) {
        if (target.id === 'abandonedWebhookUrl') {
          badge.textContent = 'مقصد درج: آدرس وب‌هوک';
        } else if (target.id === 'abandonedWebhookBodyTemplate') {
          badge.textContent = 'مقصد درج: بدنه JSON';
        } else {
          badge.textContent = 'مقصد درج: مقدار هدر';
        }
      }
    }
  });

  document.querySelectorAll('[data-abandoned-var-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentVarCat = btn.getAttribute('data-abandoned-var-cat') || 'form';
      document
        .querySelectorAll('[data-abandoned-var-cat]')
        .forEach((b) => b.classList.toggle('active', b === btn));
      renderVarChips();
    });
  });

  document.querySelectorAll('[data-abandoned-var-unit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentVarUnit = btn.getAttribute('data-abandoned-var-unit') || 'toman';
      document
        .querySelectorAll('[data-abandoned-var-unit]')
        .forEach((b) => b.classList.toggle('active', b === btn));
      renderVarChips();
    });
  });

  function isInsideJsonQuotes(text, pos) {
    let inStr = false;
    for (let i = 0; i < pos; i++) {
      if (text[i] === '\\') {
        i++;
        continue;
      }
      if (text[i] === '"') inStr = !inStr;
    }
    return inStr;
  }

  function insertChipToken(token, preferStringInJson) {
    const target =
      lastFocusedTarget && document.contains(lastFocusedTarget)
        ? lastFocusedTarget
        : bodyEl || urlInput;
    if (!target) return;
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    let insertion = token;
    if (
      target.id === 'abandonedWebhookBodyTemplate' &&
      preferStringInJson &&
      !isInsideJsonQuotes(target.value, start)
    ) {
      insertion = `"${token}"`;
    }
    target.value =
      target.value.slice(0, start) + insertion + target.value.slice(end);
    target.focus();
    const nextPos = start + insertion.length;
    target.setSelectionRange(nextPos, nextPos);
    refreshAll();
  }

  function renderVarChips() {
    const grid = document.getElementById('abandoned-var-chips-grid');
    if (!grid) return;
    const rial = currentVarUnit === 'rial';
    let items = [];
    if (currentVarCat === 'form') {
      const formFields =
        typeof getFieldsFromBuilder === 'function'
          ? getFieldsFromBuilder()
          : [];
      items = formFields.map((f) => ({
        title: f.label || f.name,
        token: `$${f.name}$`,
        quoteInJson: f.type !== 'number',
      }));
    } else if (currentVarCat === 'payment') {
      items = [
        { title: 'شماره فاکتور', token: '$invoice_id$', quoteInJson: false },
        { title: 'کد محصول (SKU)', token: '$product_sku$', quoteInJson: false },
        { title: 'تعداد سفارش', token: '$quantity$', quoteInJson: false },
        {
          title: 'وضعیت پرداخت (no)',
          token: '$payment_paid$',
          quoteInJson: true,
        },
        {
          title: 'وضعیت تراکنش',
          token: '$payment_status$',
          quoteInJson: true,
        },
        {
          title: 'متن خطای پرداخت',
          token: '$payment_error$',
          quoteInJson: true,
        },
        {
          title: rial ? 'مبلغ سفارش (ریال)' : 'مبلغ سفارش (تومان)',
          token: rial ? 'toRial($payment_amount$)' : '$payment_amount$',
          quoteInJson: false,
        },
        {
          title: rial ? 'جمع تخفیف (ریال)' : 'جمع تخفیف (تومان)',
          token: rial ? '$total_discount_toRial$' : '$total_discount$',
          quoteInJson: false,
        },
        {
          title: 'آرایه محصولات CRM',
          token: '$order_products_json$',
          quoteInJson: false,
        },
        {
          title: rial ? 'آرایه تخفیف CRM (ریال)' : 'آرایه تخفیف CRM (تومان)',
          token: rial
            ? '$discount_products_toRial_json$'
            : '$discount_products_json$',
          quoteInJson: false,
        },
      ];
    } else {
      items = [
        { title: 'نوع رویداد', token: '$webhook_event$', quoteInJson: true },
        { title: 'کلید فرم', token: '$form_key$', quoteInJson: true },
        { title: 'عنوان فرم', token: '$form_title$', quoteInJson: true },
        { title: 'شناسه ثبت', token: '$submission_id$', quoteInJson: true },
        { title: 'زمان ثبت (ISO)', token: '$created_at$', quoteInJson: true },
      ];
    }
    grid.innerHTML = '';
    if (!items.length) {
      grid.innerHTML =
        '<span style="font-size:0.8rem; color:var(--text-muted);">هنوز فیلدی در تب «فیلدها» تعریف نشده است.</span>';
      return;
    }
    items.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'var-chip';
      btn.innerHTML = `<span>${escapeHtml(item.title)}</span><code dir="ltr">${escapeHtml(item.token)}</code>`;
      btn.addEventListener('click', () =>
        insertChipToken(item.token, item.quoteInJson),
      );
      grid.appendChild(btn);
    });
  }

  let pendingMissingManualFields = [];
  function evaluateManualStatus() {
    const box = document.getElementById('abandoned-template-validation-box');
    const msgEl = document.getElementById('abandoned-template-validation-msg');
    const autoBtn = document.getElementById('btn-autoadd-missing-abandoned');
    const method = (methodInput?.value || 'POST').toUpperCase();
    const rawBody = method === 'GET' ? '' : (bodyEl?.value || '').trim();
    const urlVal = (urlInput?.value || '').trim();

    const preview = renderSampleLiveRequest(
      urlVal,
      rawBody,
      method,
      abandonedSampleOverrides,
    );
    const previewUrlEl = document.getElementById('abandoned-live-preview-url');
    const previewJsonEl = document.getElementById(
      'abandoned-live-preview-json',
    );
    if (previewUrlEl) previewUrlEl.textContent = `${method} ${preview.url}`;
    if (previewJsonEl) previewJsonEl.textContent = preview.jsonText;

    let jsonErr = false;
    if (rawBody) {
      try {
        dryRunJsonTemplate(rawBody);
      } catch {
        jsonErr = true;
      }
    }
    if (jsonErr) {
      if (box && msgEl) {
        box.style.display = 'flex';
        box.className = 'validation-banner is-err';
        msgEl.textContent =
          'ساختار JSON بدنه معتبر نیست؛ کوتیشن‌ها، کاماها و آکولادها را بررسی کنید.';
      }
      if (autoBtn) autoBtn.style.display = 'none';
      return;
    }

    const headerValues = Array.from(
      document.querySelectorAll('.abandoned-webhook-header-value'),
    )
      .map((el) => /** @type {HTMLInputElement} */ (el).value)
      .join(' ');
    const usedVars = collectTemplateVarsInUi(
      `${urlVal} ${headerValues} ${rawBody}`,
    );
    const state = getFormState();
    const missing = [];
    let skuError = '';
    usedVars.forEach((v) => {
      const lower = v.toLowerCase();
      if (
        KNOWN_SYSTEM_VARS.has(lower) ||
        lower.startsWith('utm_') ||
        lower.startsWith('sp_utm_')
      ) {
        if (
          SKU_ONLY_VARS.has(lower) &&
          state.selectedProducts.length > 0 &&
          state.missingSkuProducts.length > 0
        ) {
          skuError =
            'در قالب از کد محصول (SKU) استفاده شده ولی یکی از محصولات انتخاب‌شده SKU ندارد.';
        }
        return;
      }
      if (!state.fieldSet.has(lower)) missing.push(v);
    });

    pendingMissingManualFields = missing;
    if (autoBtn) {
      autoBtn.style.display = missing.length > 0 ? 'inline-flex' : 'none';
      autoBtn.textContent = `+ افزودن خودکار ${missing.length} فیلد ناقص به فرم`;
    }
    if (box && msgEl) {
      if (missing.length > 0 || skuError) {
        box.style.display = 'flex';
        box.className = 'validation-banner is-warn';
        msgEl.textContent =
          missing.length > 0
            ? `فیلدهای زیر در تب «فیلدها» تعریف نشده‌اند: ${missing.join('، ')}`
            : skuError;
      } else if (rawBody || urlVal) {
        box.style.display = 'flex';
        box.className = 'validation-banner is-ok';
        msgEl.textContent =
          'همهٔ متغیرها با فیلدهای فرم هماهنگ و آمادهٔ ارسال هستند.';
      } else {
        box.style.display = 'none';
      }
    }
  }

  document
    .getElementById('btn-autoadd-missing-abandoned')
    ?.addEventListener('click', () =>
      autoAddMissingFields(pendingMissingManualFields),
    );

  // Headers management
  document
    .querySelectorAll('[data-abandoned-preset-header]')
    .forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.getAttribute('data-abandoned-preset-header') || '';
        const prefix = btn.getAttribute('data-abandoned-preset-prefix') || '';
        addAbandonedWebhookHeader(name, prefix);
        document
          .getElementById('abandoned-webhook-headers-accordion')
          ?.setAttribute('open', '');
      });
    });

  document
    .getElementById('btn-add-abandoned-header')
    ?.addEventListener('click', () => addAbandonedWebhookHeader());

  document.addEventListener('click', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    const removeBtn = target.closest('.btn-remove-abandoned-header');
    if (removeBtn) {
      removeBtn.closest('.abandoned-webhook-header-row')?.remove();
      syncAbandonedWebhookHeaders();
      return;
    }
    const eyeBtn = target.closest('.btn-toggle-abandoned-secret');
    if (eyeBtn) {
      const inp = eyeBtn
        .closest('.abandoned-webhook-header-row')
        ?.querySelector('.abandoned-webhook-header-value');
      if (inp) inp.type = inp.type === 'password' ? 'text' : 'password';
    }
  });

  document.addEventListener('input', (e) => {
    if (
      /** @type {HTMLElement} */ (e.target)?.closest?.(
        '#abandoned-webhook-header-editor',
      )
    ) {
      syncAbandonedWebhookHeaders();
      refreshAll();
    }
  });

  [urlInput, bodyEl].forEach((el) => {
    el?.addEventListener('input', refreshAll);
  });

  // cURL Import Modal
  const curlDialog = /** @type {HTMLDialogElement | null} */ (
    document.getElementById('abandoned-curl-import-dialog')
  );
  const curlInput = /** @type {HTMLTextAreaElement | null} */ (
    document.getElementById('abandoned-curl-import-input')
  );
  const curlErrEl = document.getElementById('abandoned-curl-import-error');

  document
    .getElementById('btn-open-abandoned-curl-modal')
    ?.addEventListener('click', () => {
      if (curlErrEl) curlErrEl.style.display = 'none';
      curlDialog?.showModal();
    });
  ['btn-close-abandoned-curl-modal', 'btn-cancel-abandoned-curl-modal'].forEach(
    (id) => {
      document
        .getElementById(id)
        ?.addEventListener('click', () => curlDialog?.close());
    },
  );
  curlDialog?.addEventListener('click', (e) => {
    if (e.target === curlDialog) curlDialog.close();
  });

  document
    .getElementById('btn-apply-abandoned-curl')
    ?.addEventListener('click', () => {
      try {
        const parsed = parseCurlCommand(curlInput?.value || '');
        if (urlInput) urlInput.value = parsed.url;
        setMethod(parsed.method);
        if (parsed.headers.length > 0) {
          const headerList = document.getElementById(
            'abandoned-webhook-header-list',
          );
          if (headerList) headerList.innerHTML = '';
          parsed.headers.forEach((h) =>
            addAbandonedWebhookHeader(h.name, h.value),
          );
          document
            .getElementById('abandoned-webhook-headers-accordion')
            ?.setAttribute('open', '');
        }
        if (parsed.body && bodyEl) {
          bodyEl.value = parsed.body;
          applyBodyMode('custom', true);
        } else if (parsed.method !== 'GET') {
          applyBodyMode('standard', false);
        }
        curlDialog?.close();
        showToast(
          'دستور cURL با موفقیت روی وب‌هوک سبد رهاشده اعمال شد.',
          'success',
        );
      } catch (err) {
        if (curlErrEl) {
          curlErrEl.style.display = 'block';
          curlErrEl.textContent =
            err instanceof Error ? err.message : 'خواندن دستور cURL ناموفق بود';
        }
      }
    });

  // Enable/disable toggle
  enabledCheckbox.addEventListener('change', () => {
    settingsEl.style.display = enabledCheckbox.checked ? 'block' : 'none';
    refreshAll();
  });

  // Submit cleanup
  const parentForm = document.getElementById('form-edit-form');
  parentForm?.addEventListener('submit', () => {
    syncAbandonedWebhookHeaders();
    if (!enabledCheckbox.checked || currentMode === 'profile') {
      if (!enabledCheckbox.checked) {
        profileIdInput.value = '';
      }
      if (urlInput) urlInput.value = '';
      if (bodyEl) bodyEl.value = '';
      const hInput = /** @type {HTMLInputElement | null} */ (
        document.getElementById('abandonedWebhookHeaderRows')
      );
      if (hInput) hInput.value = '[]';
    }
  });

  function refreshAll() {
    renderVarChips();
    if (currentMode === 'profile') {
      evaluateProfileReadiness();
    } else {
      evaluateManualStatus();
    }
  }

  window.__refreshAbandonedCartUi = refreshAll;
  syncAbandonedWebhookHeaders();
  setMethod(methodInput?.value || 'POST');
  detectInitialBodyMode();
  setMode(currentMode);
  if (
    currentMode === 'profile' &&
    !profileIdInput.value &&
    profileCards.length > 0
  ) {
    selectProfileCard(profileCards[0]);
  }
}

// =====================================================================
//  Landing Snippets
// =====================================================================

function refreshLandingSnippets() {
  const htmlEl = document.getElementById('snippet-html');
  const scriptEl = document.getElementById('snippet-script');
  if (!htmlEl || !scriptEl) return;

  const keyInput = /** @type {HTMLInputElement} */ (
    document.getElementById('key')
  );
  const key = (keyInput?.value || '').trim() || 'YOUR_FORM_KEY';

  // get fields from builder OR from hidden textarea
  let fields = [];
  try {
    const bodyHidden = /** @type {HTMLTextAreaElement} */ (
      document.getElementById('body-hidden')
    );
    const bodyTextarea = /** @type {HTMLTextAreaElement} */ (
      document.getElementById('body')
    );
    const src = bodyHidden && !bodyHidden.disabled ? bodyHidden : bodyTextarea;
    if (src) {
      const parsed = JSON.parse(src.value || '[]');
      fields = Array.isArray(parsed) ? parsed : [];
    }
  } catch {
    // fallback: try from builder
    fields =
      typeof getFieldsFromBuilder === 'function' ? getFieldsFromBuilder() : [];
  }

  const formId = `sp-form-${sanitizeId(key)}`;
  htmlEl.textContent = buildLandingFormHtml(formId, fields);
  scriptEl.textContent = buildLandingFormScript(formId, key);

  const createOrderBlock = document.getElementById(
    'snippet-create-order-block',
  );
  const createOrderEl = document.getElementById('snippet-create-order');
  const paymentEnabled = Boolean(
    /** @type {HTMLInputElement | null} */ (
      document.getElementById('paymentEnabled')
    )?.checked,
  );
  if (createOrderBlock) {
    createOrderBlock.style.display = paymentEnabled ? 'block' : 'none';
  }
  if (createOrderEl && paymentEnabled) {
    const firstChecked = /** @type {HTMLInputElement | null} */ (
      document.querySelector('.product-item-checkbox:checked')
    );
    const productLine = firstChecked
      ? `\n  productId: ${JSON.stringify(firstChecked.value)},`
      : `\n  // productId: 'PRODUCT_ID_HERE', // در حالت چندمحصولی الزامی`;
    createOrderEl.textContent = `// مرحله ۱: ثبت شماره موبایل و ایجاد سفارش در وضعیت «در انتظار پرداخت»
var orderRes = await fetch(${JSON.stringify('/api/forms/' + key + '/orders')} + window.location.search, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    mobile: '09123456789',${productLine}
    quantity: 1,
  }),
});
var orderData = await orderRes.json();
// { ok: true, orderId, paymentId, submissionId, invoiceNumber, status: 'PENDING', amount }
// در مرحله بعد می‌توانید submissionId: orderData.submissionId را همراه با سایر فیلدها به /submit یا /otp بفرستید.`;
  }
}

function sanitizeId(value) {
  return String(value).replace(/[^a-zA-Z0-9_-]/g, '-') || 'form';
}

function escapeAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtmlText(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildLandingFormHtml(formId, fields) {
  const parts = [`<form id="${escapeAttr(formId)}">`];
  let hasDateField = false;
  let hasQuantityField = false;
  for (const field of fields) {
    const name = String(field.name || '').trim();
    if (!name) continue;
    if (name === 'quantity') hasQuantityField = true;
    const label = String(field.label || name);
    const required = field.required ? ' required' : '';
    const minLen =
      field.minLength != null && field.minLength !== ''
        ? ` minlength="${escapeAttr(field.minLength)}"`
        : '';
    const maxLen =
      field.maxLength != null && field.maxLength !== ''
        ? ` maxlength="${escapeAttr(field.maxLength)}"`
        : '';
    const minAttr =
      field.min != null && field.min !== ''
        ? ` min="${escapeAttr(field.min)}"`
        : '';
    const maxAttr =
      field.max != null && field.max !== ''
        ? ` max="${escapeAttr(field.max)}"`
        : '';
    const patternAttr = field.pattern
      ? ` pattern="${escapeAttr(field.pattern)}"`
      : '';
    const placeholderAttr = field.placeholder
      ? ` placeholder="${escapeAttr(field.placeholder)}"`
      : '';
    const defaultVal =
      field.defaultValue !== undefined && field.defaultValue !== null
        ? String(field.defaultValue)
        : '';
    const valueAttr = defaultVal ? ` value="${escapeAttr(defaultVal)}"` : '';
    const type = String(field.type || 'text').toLowerCase();

    if (type === 'textarea') {
      parts.push(
        `  <label>\n    ${escapeHtmlText(label)}\n    <textarea name="${escapeAttr(name)}"${required}${minLen}${maxLen}${placeholderAttr}>${escapeHtmlText(defaultVal)}</textarea>\n  </label>`,
      );
      continue;
    }
    if (type === 'select') {
      const options = Array.isArray(field.options) ? field.options : [];
      const opts = options
        .map((opt) => {
          if (opt && typeof opt === 'object') {
            const val = String(opt.value ?? opt.label ?? '');
            const lab = String(opt.label ?? opt.value ?? '');
            const sel = defaultVal && val === defaultVal ? ' selected' : '';
            return `      <option value="${escapeAttr(val)}"${sel}>${escapeHtmlText(lab)}</option>`;
          }
          const sel =
            defaultVal && String(opt) === defaultVal ? ' selected' : '';
          return `      <option value="${escapeAttr(opt)}"${sel}>${escapeHtmlText(opt)}</option>`;
        })
        .join('\n');
      parts.push(
        `  <label>\n    ${escapeHtmlText(label)}\n    <select name="${escapeAttr(name)}"${required}>\n${opts}\n    </select>\n  </label>`,
      );
      continue;
    }
    if (type === 'checkbox') {
      const checkedAttr =
        defaultVal === 'true' || defaultVal === '1' ? ' checked' : '';
      parts.push(
        `  <label>\n    <input type="checkbox" name="${escapeAttr(name)}" value="1"${required}${checkedAttr} />\n    ${escapeHtmlText(label)}\n  </label>`,
      );
      continue;
    }
    const inputType = [
      'email',
      'tel',
      'number',
      'password',
      'date',
      'url',
      'hidden',
    ].includes(type)
      ? type
      : 'text';
    if (inputType === 'hidden') {
      parts.push(
        `  <input type="hidden" name="${escapeAttr(name)}" value="${escapeAttr(defaultVal)}" />`,
      );
      continue;
    }
    if (inputType === 'date') {
      // فیلد تاریخ به صورت شمسی (جلالی) با datepicker محلی
      hasDateField = true;
      parts.push(
        `  <label>\n    ${escapeHtmlText(label)}\n    <input type="text" name="${escapeAttr(name)}" data-jalali-datepicker placeholder="${escapeAttr(field.placeholder || '1403/01/01')}" inputmode="numeric" autocomplete="off"${required}${patternAttr}${valueAttr} />\n  </label>`,
      );
      continue;
    }
    const validationAttrs =
      inputType === 'number'
        ? `${minAttr}${maxAttr}${placeholderAttr}${valueAttr}`
        : `${minLen}${maxLen}${patternAttr}${placeholderAttr}${valueAttr}`;
    parts.push(
      `  <label>\n    ${escapeHtmlText(label)}\n    <input type="${inputType}" name="${escapeAttr(name)}"${required}${validationAttrs} />\n  </label>`,
    );
  }

  const paymentEnabled = /** @type {HTMLInputElement} */ (
    document.getElementById('paymentEnabled')
  )?.checked;
  if (paymentEnabled) {
    const checkedProducts = Array.from(
      document.querySelectorAll('.product-item-checkbox:checked'),
    );
    if (checkedProducts.length <= 1) {
      const checkedProduct = /** @type {HTMLInputElement | undefined} */ (
        checkedProducts[0]
      );
      const firstPid = checkedProduct
        ? checkedProduct.value
        : 'PRODUCT_ID_HERE';
      parts.push(`  <!-- شناسه محصول انتخابی جهت پرداخت آنلاین -->`);
      parts.push(
        `  <input type="hidden" name="productId" value="${escapeAttr(firstPid)}" />`,
      );
    } else {
      const opts = checkedProducts
        .map((el) => {
          const pid = /** @type {HTMLInputElement} */ (el).value;
          const title = el.getAttribute('data-title')?.trim() || pid;
          return `      <option value="${escapeAttr(pid)}">${escapeHtmlText(title)}</option>`;
        })
        .join('\n');
      parts.push(`  <!-- انتخاب یکی از محصولات مجاز فرم جهت پرداخت آنلاین -->`);
      parts.push(
        `  <label>\n    انتخاب محصول\n    <select name="productId" required>\n${opts}\n    </select>\n  </label>`,
      );
    }
    if (!hasQuantityField) {
      parts.push(
        `  <label>\n    تعداد\n    <input type="number" name="quantity" min="1" value="1" required />\n  </label>`,
      );
    }
  }

  parts.push('  <button type="submit">Submit</button>');
  parts.push('</form>');
  if (hasDateField) {
    parts.push('');
    parts.push('<!-- DatePicker شمسی (جلالی) -->');
    parts.push(
      '<link rel="stylesheet" href="/public/vendor/jalali-datepicker/jalali-datepicker.css" />',
    );
    parts.push(
      '<script src="/public/vendor/jalali-datepicker/jalali-datepicker.js"><\/script>',
    );
  }
  return parts.join('\n');
}

function buildLandingFormScript(formId, formKey) {
  const otpEnabled = /** @type {HTMLInputElement} */ (
    document.getElementById('otpEnabled')
  )?.checked;
  const otpField =
    /** @type {HTMLInputElement} */ (document.getElementById('otpField'))
      ?.value || 'mobile';

  if (!otpEnabled) {
    return `<script>
(function () {
  var form = document.getElementById(${JSON.stringify(formId)});
  if (!form) return;

  try {
    var searchParams = new URLSearchParams(window.location.search);
    searchParams.forEach(function (val, key) {
      if (key.indexOf('utm_') === 0 && val) {
        sessionStorage.setItem('sp_' + key, val);
      }
    });
  } catch (e) {}

  function getStoredUtms() {
    var utms = {};
    try {
      for (var i = 0; i < sessionStorage.length; i++) {
        var k = sessionStorage.key(i);
        if (k && k.indexOf('sp_utm_') === 0) {
          utms[k.replace('sp_', '')] = sessionStorage.getItem(k);
        }
      }
    } catch (e) {}
    return utms;
  }

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    var data = Object.fromEntries(new FormData(form).entries());
    var utms = getStoredUtms();
    Object.assign(data, utms);

    var qs = window.location.search;
    var res = await fetch(${JSON.stringify('/api/forms/' + formKey + '/submit')} + qs, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      var err = await res.json().catch(function () { return {}; });
      alert(err.message || 'خطا در ثبت فرم');
      return;
    }
    var resData = await res.json().catch(function () { return {}; });
    if (resData.paymentUrl) {
      window.location.href = resData.paymentUrl;
      return;
    }
    alert('فرم با موفقیت ثبت شد');
    form.reset();
  });
})();
<\/script>`;
  }

  return `<script>
(function () {
  var form = document.getElementById(${JSON.stringify(formId)});
  if (!form) return;

  try {
    var searchParams = new URLSearchParams(window.location.search);
    searchParams.forEach(function (val, key) {
      if (key.indexOf('utm_') === 0 && val) {
        sessionStorage.setItem('sp_' + key, val);
      }
    });
  } catch (e) {}

  function getStoredUtms() {
    var utms = {};
    try {
      for (var i = 0; i < sessionStorage.length; i++) {
        var k = sessionStorage.key(i);
        if (k && k.indexOf('sp_utm_') === 0) {
          utms[k.replace('sp_', '')] = sessionStorage.getItem(k);
        }
      }
    } catch (e) {}
    return utms;
  }

  var pendingOtpSubmissionId = null;

  form.addEventListener('submit', async function (e) {
    e.preventDefault();

    if (pendingOtpSubmissionId) {
      var code = prompt("لطفا کد تایید پیامک شده را وارد کنید:");
      if (!code || !code.trim()) {
        alert('برای تکمیل ثبت فرم، کد تایید را وارد کنید.');
        return;
      }

      var verifyRes = await fetch(${JSON.stringify('/api/forms/' + formKey + '/otp/verify')}, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: pendingOtpSubmissionId, code: code.trim() }),
      });
      if (!verifyRes.ok) {
        var verifyErr = await verifyRes.json().catch(function () { return {}; });
        alert(verifyErr.message || 'کد تایید نامعتبر یا منقضی شده است');
        return;
      }

      var verifyData = await verifyRes.json().catch(function () { return {}; });
      if (verifyData.paymentUrl) {
        window.location.href = verifyData.paymentUrl;
        return;
      }

      alert('فرم با موفقیت ثبت و تایید شد');
      form.reset();
      pendingOtpSubmissionId = null;
      return;
    }

    var data = Object.fromEntries(new FormData(form).entries());
    var utms = getStoredUtms();
    Object.assign(data, utms);
    var mobile = data[${JSON.stringify(otpField)}];
    if (!mobile) {
      alert('لطفا فیلد شماره موبایل را پر کنید');
      return;
    }

    var qs = window.location.search;
    var otpRes = await fetch(${JSON.stringify('/api/forms/' + formKey + '/otp')} + qs, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });

    if (!otpRes.ok) {
      var err = await otpRes.json().catch(function () { return {}; });
      alert(err.message || 'خطا در ارسال پیامک');
      return;
    }

    var otpResult = await otpRes.json();
    pendingOtpSubmissionId = otpResult.submissionId;
    alert('کد تایید ارسال شد. فرم شما ذخیره شده است؛ برای وارد کردن کد دوباره دکمه ثبت را بزنید.');
  });
})();
<\/script>`;
}

// =====================================================================
//  Toast Notification
// =====================================================================
function showToast(message, type = 'success') {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    document.body.appendChild(container);
  }
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `<span class="toast-message">${message}</span>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(10px)';
    toast.style.transition = 'all 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

// =====================================================================
//  File Manager (CodeMirror 6 editor + file tree)
// =====================================================================

/** آیکن‌های SVG برای گره‌های درخت */
const FM_ICONS = {
  folder:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
  caret:
    '<svg class="ft-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>',
};

function fmFormatSize(bytes) {
  if (bytes == null) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

/** لود تنبل CodeMirror 6 از CDN (esm) — فقط یک بار */
let __cmPromise = null;
function fmLoadCodeMirror() {
  if (__cmPromise) return __cmPromise;
  __cmPromise = import('/public/vendor/codemirror/codemirror.bundle.js');
  return __cmPromise;
}

function fmLanguageFor(cm, path) {
  const ext = (path.split('.').pop() || '').toLowerCase();
  switch (ext) {
    case 'html':
    case 'htm':
      return cm.html.html();
    case 'css':
      return cm.css.css();
    case 'js':
    case 'mjs':
      return cm.javascript.javascript();
    case 'json':
      return cm.json.json();
    default:
      return null;
  }
}

function fmMediaTypeFor(path) {
  const ext = (path.split('.').pop() || '').toLowerCase();
  if (['avif', 'gif', 'jpeg', 'jpg', 'png', 'svg', 'webp'].includes(ext)) {
    return 'image';
  }
  if (['m4v', 'mov', 'mp4', 'ogg', 'ogv', 'webm'].includes(ext)) {
    return 'video';
  }
  return null;
}

function fmDownloadUrl(slug, path) {
  return `/spadmin/files/download/file?slug=${encodeURIComponent(slug)}&path=${encodeURIComponent(path)}`;
}

function fmPreviewUrl(slug, path) {
  return `/spadmin/files/api/preview?slug=${encodeURIComponent(slug)}&path=${encodeURIComponent(path)}`;
}

function initFileManager(root) {
  const treeEl = document.getElementById('file-tree');
  const landingSelect = /** @type {HTMLSelectElement} */ (
    document.getElementById('landing-select')
  );
  const editorTitle = document.getElementById('fm-editor-title');
  const editorActions = document.getElementById('fm-editor-actions');
  const emptyState = document.getElementById('fm-empty-state');
  const editorContainer = document.getElementById('fm-editor-container');
  const mediaPreview = document.getElementById('fm-media-preview');
  const textarea = /** @type {HTMLTextAreaElement} */ (
    document.getElementById('fm-editor-textarea')
  );
  const saveBtn = document.getElementById('fm-save-file');
  const downloadFileBtn = /** @type {HTMLAnchorElement} */ (
    document.getElementById('fm-download-file')
  );
  const slugPill = document.getElementById('fm-slug-pill');

  let slug =
    root.getAttribute('data-active-slug') ||
    (landingSelect && landingSelect.value) ||
    '';
  let treeData = [];
  try {
    const raw = document.getElementById('fm-tree-data')?.textContent || '[]';
    treeData = JSON.parse(raw);
  } catch {
    treeData = [];
  }

  let cmView = null;
  let currentPath = null;

  // --- رندر درخت فایل ---
  function renderTree(nodes, container) {
    const ul = document.createElement('ul');
    for (const node of nodes) {
      const li = document.createElement('li');
      li.className = 'ft-node';

      const row = document.createElement('div');
      row.className = 'ft-row';
      row.setAttribute('role', 'treeitem');
      row.setAttribute('data-path', node.path);
      row.setAttribute('data-type', node.type);

      if (node.type === 'directory') {
        row.innerHTML =
          FM_ICONS.caret + FM_ICONS.folder + '<span class="ft-name"></span>';
        const childrenUl = renderTree(node.children || [], li);
        childrenUl.classList.add('ft-children');
        row.addEventListener('click', () => {
          li.classList.toggle('open');
        });
      } else {
        row.innerHTML =
          '<span style="width:14px;flex-shrink:0;"></span>' +
          FM_ICONS.file +
          '<span class="ft-name"></span><span class="ft-size"></span>';
        row.querySelector('.ft-size').textContent = fmFormatSize(node.size);
        row.addEventListener('click', () => {
          openFile(node.path, row);
        });
      }
      row.querySelector('.ft-name').textContent = node.name;
      row.title = node.path;
      li.insertBefore(row, li.firstChild);
      ul.appendChild(li);
    }
    container.appendChild(ul);
    return ul;
  }

  function rebuildTree(nodes) {
    if (!treeEl) return;
    treeEl.innerHTML = '';
    if (!nodes || nodes.length === 0) {
      treeEl.innerHTML =
        '<div class="fm-empty-state" style="padding:2rem 1rem;"><p>پوشه لندینگ خالی است.</p></div>';
      return;
    }
    renderTree(nodes, treeEl);
  }

  rebuildTree(treeData);

  // --- ساخت / بازسازی ویرایشگر CodeMirror ---
  async function ensureEditor(content, path) {
    const cm = await fmLoadCodeMirror();
    const extensions = [
      cm.view.lineNumbers(),
      cm.view.highlightActiveLine(),
      cm.view.highlightActiveLineGutter(),
      cm.language.syntaxHighlighting(cm.language.defaultHighlightStyle, {
        fallback: true,
      }),
      cm.oneDark.oneDark,
      cm.view.EditorView.lineWrapping,
    ];
    const langExt = fmLanguageFor(cm, path);
    if (langExt) extensions.push(langExt);

    const state = cm.state.EditorState.create({
      doc: content,
      extensions,
    });

    if (cmView) {
      cmView.setState(state);
    } else {
      if (textarea) textarea.style.display = 'none';
      cmView = new cm.view.EditorView({
        state,
        parent: editorContainer,
      });
      // Force LTR direction on the CodeMirror editor container
      cmView.dom.style.direction = 'ltr';
      cmView.dom.style.textAlign = 'left';
    }
  }

  function getEditorContent() {
    if (cmView) return cmView.state.doc.toString();
    return textarea ? textarea.value : '';
  }

  function showMediaPreview(path, mediaType) {
    if (!mediaPreview) return;
    const mediaUrl = fmPreviewUrl(slug, path);
    mediaPreview.replaceChildren();

    const media = document.createElement(
      mediaType === 'image' ? 'img' : 'video',
    );
    media.src = mediaUrl;
    media.alt = path;
    if (mediaType === 'video') {
      media.controls = true;
      media.preload = 'metadata';
    }
    mediaPreview.appendChild(media);
    mediaPreview.style.display = 'grid';
  }

  // --- باز کردن فایل ---
  async function openFile(path, rowEl) {
    if (!slug) return;
    document
      .querySelectorAll('.ft-row.active')
      .forEach((r) => r.classList.remove('active'));
    if (rowEl) rowEl.classList.add('active');

    currentPath = path;
    const mediaType = fmMediaTypeFor(path);
    if (editorTitle) editorTitle.textContent = path;
    if (emptyState) emptyState.style.display = 'none';
    if (downloadFileBtn) downloadFileBtn.href = fmDownloadUrl(slug, path);

    if (mediaType) {
      if (editorContainer) editorContainer.style.display = 'none';
      if (editorActions) editorActions.style.display = 'flex';
      if (saveBtn) saveBtn.style.display = 'none';
      showMediaPreview(path, mediaType);
      return;
    }

    if (mediaPreview) {
      mediaPreview.replaceChildren();
      mediaPreview.style.display = 'none';
    }
    if (saveBtn) saveBtn.style.display = '';

    try {
      const res = await fetch(
        `/spadmin/files/api/read?slug=${encodeURIComponent(slug)}&path=${encodeURIComponent(path)}`,
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        currentPath = null;
        showToast(
          err.message || 'خواندن فایل ممکن نشد (فایل باینری؟)',
          'danger',
        );
        return;
      }
      const data = await res.json();

      if (editorContainer) editorContainer.style.display = 'block';
      if (editorActions) editorActions.style.display = 'flex';
      await ensureEditor(data.content, path);
    } catch (err) {
      currentPath = null;
      showToast('خطا در خواندن فایل', 'danger');
    }
  }

  // --- ذخیره فایل ---
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      if (!slug || !currentPath) return;
      saveBtn.disabled = true;
      try {
        const res = await fetch('/spadmin/files/api/write', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug,
            path: currentPath,
            content: getEditorContent(),
          }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          showToast(err.message || 'ذخیره فایل ناموفق بود', 'danger');
          return;
        }
        const data = await res.json();
        showToast(`فایل ${currentPath} ذخیره شد.`, 'success');
        if (data.operationId) {
          window.location.href = `/spadmin/landings?operation=${encodeURIComponent(data.operationId)}`;
        }
      } catch {
        showToast('خطا در ذخیره فایل', 'danger');
      } finally {
        saveBtn.disabled = false;
      }
    });
  }

  // --- تعویض لندینگ ---
  if (landingSelect) {
    landingSelect.addEventListener('change', () => {
      const next = landingSelect.value;
      if (next && next !== slug) {
        window.location.href = `/spadmin/files?slug=${encodeURIComponent(next)}`;
      }
    });
  }

  // --- باز کردن خودکار فایل انتخاب‌شده از سرور (اگر path در URL باشد) ---
  const urlParams = new URLSearchParams(window.location.search);
  const initialPath = urlParams.get('path');
  if (initialPath) {
    const row = treeEl
      ? treeEl.querySelector(`.ft-row[data-path="${CSS.escape(initialPath)}"]`)
      : null;
    // باز کردن گره‌های والد
    if (row) {
      let node = row.closest('.ft-node');
      while (node) {
        node.classList.add('open');
        node = node.parentElement
          ? node.parentElement.closest('.ft-node')
          : null;
      }
    }
    openFile(initialPath, row);
  }
}

function initSyncOperationModal() {
  const modal = document.getElementById('sync-operation-modal');
  if (!modal) return;
  const operationId = modal.getAttribute('data-operation-id');
  const summary = document.getElementById('sync-operation-summary');
  const landings = document.getElementById('sync-operation-landings');
  const nodes = document.getElementById('sync-operation-nodes');
  let timer;

  const statusLabel = {
    QUEUED: 'در صف ارسال',
    DEPLOYING: 'در حال دانلود و استقرار',
    COMPLETED: 'استقرار تایید شد',
    FAILED: 'خطا در استقرار',
    UNREACHABLE: 'نود در دسترس نیست',
  };
  const close = () => {
    window.clearTimeout(timer);
    modal.remove();
  };
  modal
    .querySelectorAll('.sync-operation-close, .sync-operation-backdrop')
    .forEach((el) => el.addEventListener('click', close));

  async function refresh() {
    try {
      const response = await fetch(
        `/spadmin/api/sync-operations/${encodeURIComponent(operationId)}`,
        { headers: { Accept: 'application/json' } },
      );
      if (!response.ok) throw new Error('دریافت وضعیت عملیات ناموفق بود');
      const data = await response.json();
      const completed = data.nodes.filter(
        (node) => node.status === 'COMPLETED',
      ).length;
      summary.textContent = `${completed} از ${data.nodes.length} نود، استقرار را با checksum تایید کرده‌اند.`;
      landings.innerHTML = data.landings
        .map(
          (landing) =>
            `<code>${escapeHtml(landing.slug)} v${landing.version}</code>`,
        )
        .join('');
      nodes.innerHTML =
        data.nodes
          .map((node) => {
            const download = node.activeDownload;
            const progress = download
              ? Math.max(2, Math.min(100, Number(download.progress || 0)))
              : node.status === 'COMPLETED'
                ? 100
                : 2;
            const detail = download
              ? `${formatBytes(download.downloadedBytes)} / ${download.totalBytes ? formatBytes(download.totalBytes) : 'نامشخص'} · ${escapeHtml(download.currentSpeed || '0 B/s')} · ${download.etaSeconds == null ? 'زمان باقی‌مانده نامشخص' : `${download.etaSeconds} ثانیه باقی‌مانده`}`
              : node.rabbitStatus === 'ONLINE'
                ? 'RabbitMQ متصل است'
                : 'RabbitMQ قطع یا نامشخص است؛ HTTP pull همچنان قابل استفاده است';
            return `<article class="sync-operation-node" data-status="${node.status}"><div class="sync-operation-node-main"><strong class="sync-operation-node-title">${escapeHtml(node.title)}</strong><span class="sync-operation-node-status">${statusLabel[node.status] || node.status}</span></div><div class="sync-operation-progress"><span style="width:${progress}%"></span></div><div class="sync-operation-meta"><span>${detail}</span>${download?.retries ? `<span>${download.retries} تلاش مجدد</span>` : ''}</div>${node.lastError ? `<p class="sync-operation-error">${escapeHtml(node.lastError)}</p>` : ''}</article>`;
          })
          .join('') ||
        '<p style="color:var(--text-muted)">هیچ نود Edge ثبت‌شده‌ای وجود ندارد.</p>';
      if (!['COMPLETED', 'PARTIAL', 'FAILED'].includes(data.status))
        timer = window.setTimeout(refresh, 2500);
    } catch (error) {
      summary.textContent =
        error instanceof Error
          ? error.message
          : 'دریافت وضعیت عملیات ناموفق بود';
    }
  }
  refresh();
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

function escapeHtml(value) {
  const el = document.createElement('span');
  el.textContent = String(value || '');
  return el.innerHTML;
}

document.addEventListener('DOMContentLoaded', initSyncOperationModal);

const WebhookInspectorUtils = {
  escapeText(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  async copyText(text, toastMsg = 'کپی شد') {
    const str = String(text ?? '');
    if (!str) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(str);
      } else {
        throw new Error('Clipboard API unavailable');
      }
    } catch {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    showToast(toastMsg, 'success');
  },

  formatJalaliTime(value) {
    try {
      return new Intl.DateTimeFormat('fa-IR', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }).format(new Date(value));
    } catch {
      return String(value || '');
    }
  },

  parsePrettyBody(raw) {
    if (raw === null || raw === undefined || raw === '') {
      return { isJson: false, formatted: '', parsed: null };
    }
    if (typeof raw === 'object') {
      return {
        isJson: true,
        formatted: JSON.stringify(raw, null, 2),
        parsed: raw,
      };
    }
    const text = String(raw);
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          return {
            isJson: true,
            formatted: JSON.stringify(parsed, null, 2),
            parsed,
          };
        }
      } catch {
        // Fallback to plain text rendering.
      }
    }
    return { isJson: false, formatted: text, parsed: null };
  },

  highlightJsonHtml(prettyStr) {
    const tokenRe =
      /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;
    let out = '';
    let lastIndex = 0;
    let match;
    while ((match = tokenRe.exec(prettyStr)) !== null) {
      if (match.index > lastIndex) {
        out += this.escapeText(prettyStr.slice(lastIndex, match.index));
      }
      const token = match[0];
      if (token.startsWith('"')) {
        if (/:\s*$/.test(token)) {
          const quoteEnd = token.lastIndexOf('"') + 1;
          out += `<span class="wh-json-key">${this.escapeText(token.slice(0, quoteEnd))}</span>${this.escapeText(token.slice(quoteEnd))}`;
        } else {
          out += `<span class="wh-json-str">${this.escapeText(token)}</span>`;
        }
      } else {
        let cls = 'wh-json-num';
        if (token === 'true' || token === 'false') cls = 'wh-json-bool';
        else if (token === 'null') cls = 'wh-json-null';
        out += `<span class="${cls}">${this.escapeText(token)}</span>`;
      }
      lastIndex = tokenRe.lastIndex;
    }
    if (lastIndex < prettyStr.length) {
      out += this.escapeText(prettyStr.slice(lastIndex));
    }
    return out;
  },

  collectTextMessages(node, bag, depth = 0) {
    if (depth > 4 || bag.length >= 3 || node === null || node === undefined) {
      return;
    }
    if (typeof node === 'string' && node.trim()) {
      bag.push(node.trim());
      return;
    }
    if (Array.isArray(node)) {
      for (const entry of node) {
        this.collectTextMessages(entry, bag, depth + 1);
      }
      return;
    }
    if (typeof node === 'object') {
      for (const val of Object.values(node)) {
        this.collectTextMessages(val, bag, depth + 1);
      }
    }
  },

  extractErrorPreview(
    responseBody,
    error,
    success = false,
    emptyFallback = 'بدون بدنه پاسخ',
  ) {
    if (responseBody) {
      const parsedInfo = this.parsePrettyBody(responseBody);
      if (parsedInfo.isJson && parsedInfo.parsed) {
        const obj = parsedInfo.parsed;
        if (!success && !Array.isArray(obj)) {
          const msgs = [];
          if (obj.errors) this.collectTextMessages(obj.errors, msgs);
          else if (obj.message) this.collectTextMessages(obj.message, msgs);
          else if (obj.detail) this.collectTextMessages(obj.detail, msgs);
          else if (obj.error) this.collectTextMessages(obj.error, msgs);
          if (msgs.length > 0) {
            return { text: msgs.join('، '), isError: true, isEmpty: false };
          }
        }
        return {
          text: JSON.stringify(parsedInfo.parsed),
          isError: !success,
          isEmpty: false,
        };
      }
      const compact = String(responseBody).replace(/\s+/g, ' ').trim();
      if (compact) {
        return { text: compact, isError: !success, isEmpty: false };
      }
    }
    if (error) {
      return { text: error, isError: true, isEmpty: false };
    }
    return {
      text: emptyFallback,
      isError: !success && emptyFallback !== 'بدون بدنه پاسخ',
      isEmpty: true,
    };
  },

  methodClassName(method) {
    const upper = String(method || 'POST').toUpperCase();
    if (upper === 'GET') return 'method-get';
    if (upper === 'PUT') return 'method-put';
    return 'method-post';
  },

  extractHeaderEntries(headersObj) {
    if (
      headersObj &&
      typeof headersObj === 'object' &&
      !Array.isArray(headersObj)
    ) {
      return Object.entries(headersObj);
    }
    return [];
  },

  renderHeadersTableHtml(headerEntries, emptyText = 'هدری ثبت نشده است.') {
    if (!headerEntries.length) {
      return `<div class="wh-empty-pane">${this.escapeText(emptyText)}</div>`;
    }
    return `<table class="wh-headers-table" dir="ltr"><tbody>${headerEntries
      .map(
        ([k, v]) =>
          `<tr><th>${this.escapeText(k)}</th><td>${this.escapeText(
            Array.isArray(v) ? v.join(', ') : String(v ?? ''),
          )}</td></tr>`,
      )
      .join('')}</tbody></table>`;
  },

  renderCodePaneBody(bodyInfo, emptyText = 'بدنه‌ای ثبت نشده است.') {
    if (!bodyInfo.formatted) {
      return `<div class="wh-empty-pane">${this.escapeText(emptyText)}</div>`;
    }
    return `<pre class="wh-code-pre" dir="ltr">${
      bodyInfo.isJson
        ? this.highlightJsonHtml(bodyInfo.formatted)
        : this.escapeText(bodyInfo.formatted)
    }</pre>`;
  },

  renderPaginationHtml(total, currentPage, totalPages) {
    if (!total) return '';
    const pages = [];
    const start = Math.max(1, currentPage - 2);
    const end = Math.min(totalPages, currentPage + 2);
    if (start > 1) {
      pages.push(1);
      if (start > 2) pages.push('...');
    }
    for (let i = start; i <= end; i += 1) pages.push(i);
    if (end < totalPages) {
      if (end < totalPages - 1) pages.push('...');
      pages.push(totalPages);
    }

    const pageButtons = pages
      .map((p) =>
        p === '...'
          ? '<span>…</span>'
          : `<button type="button" data-page="${p}" class="${p === currentPage ? 'is-active' : ''}">${p.toLocaleString('fa-IR')}</button>`,
      )
      .join('');

    return `<button type="button" data-page="${currentPage - 1}" ${currentPage <= 1 ? 'disabled' : ''}>قبلی</button>
      ${pageButtons}
      <button type="button" data-page="${currentPage + 1}" ${currentPage >= totalPages ? 'disabled' : ''}>بعدی</button>
      <span>صفحه ${currentPage.toLocaleString('fa-IR')} از ${totalPages.toLocaleString('fa-IR')}</span>`;
  },

  toggleExpandedRow(row, expandedIds) {
    const id = row.getAttribute('data-wh-id');
    if (!id) return;

    const detailRow = row.nextElementSibling;
    const expandBtn = row.querySelector('.wh-expand-btn');
    const shouldExpand = !expandedIds.has(id);

    if (shouldExpand) {
      expandedIds.add(id);
    } else {
      expandedIds.delete(id);
    }

    row.classList.toggle('is-expanded', shouldExpand);
    if (expandBtn) {
      expandBtn.setAttribute('aria-expanded', shouldExpand ? 'true' : 'false');
    }
    if (detailRow && detailRow.getAttribute('data-wh-detail-for') === id) {
      detailRow.hidden = !shouldExpand;
    }
  },
};

function initWebhookHistory() {
  const root = document.querySelector('.webhook-history');
  if (!root) return;

  const U = WebhookInspectorUtils;
  const endpoint = root.getAttribute('data-endpoint');
  const exportBase =
    root.getAttribute('data-export-base') ||
    '/spadmin/developers/webhook-history/export/excel';
  const body = document.getElementById('webhook-history-body');
  const count = document.getElementById('webhook-history-count');
  const message = document.getElementById('webhook-history-message');
  const pagination = document.getElementById('webhook-history-pagination');
  const refreshButton = document.getElementById('webhook-history-refresh');
  const exportLink = document.getElementById('webhook-history-export');
  const statusTabs = root.querySelector('.wh-status-tabs');
  const formSelect = document.getElementById('webhook-filter-form');
  const kindSelect = document.getElementById('webhook-filter-kind');
  const searchInput = document.getElementById('webhook-filter-search');
  const pageSizeSelect = document.getElementById('webhook-page-size');

  const statTotal = document.getElementById('wh-stat-total');
  const statSuccess = document.getElementById('wh-stat-success');
  const statFailed = document.getElementById('wh-stat-failed');
  const statRate = document.getElementById('wh-stat-rate');
  const statLatency = document.getElementById('wh-stat-latency');

  const initialParams = new URLSearchParams(window.location.search);
  const initialStatus = initialParams.get('status') || '';
  const initialKind = initialParams.get('kind') || '';

  let page = 1;
  let pageSize = Number(pageSizeSelect?.value || 20) || 20;
  let status =
    initialStatus === 'success' || initialStatus === 'failed'
      ? initialStatus
      : '';
  let kind =
    initialKind === 'STANDARD' || initialKind === 'ABANDONED_CART'
      ? initialKind
      : '';
  let formId = initialParams.get('formId') || '';
  let q = initialParams.get('q') || '';
  let searchTimer = null;
  const expandedIds = new Set();
  const itemsById = new Map();

  if (statusTabs && status) {
    statusTabs
      .querySelectorAll('.wh-tab-btn')
      .forEach((b) =>
        b.classList.toggle(
          'is-active',
          (b.getAttribute('data-status') || '') === status,
        ),
      );
  }
  if (formSelect && formId) {
    formSelect.value = formId;
    if (formSelect.tomselect) formSelect.tomselect.setValue(formId, true);
  }
  if (kindSelect && kind) {
    kindSelect.value = kind;
  }
  if (searchInput && q) {
    searchInput.value = q;
  }

  const buildFilterQuery = (includePaging = true) => {
    const params = new URLSearchParams();
    if (includePaging) {
      params.set('page', String(page));
      params.set('pageSize', String(pageSize));
    }
    if (status) params.set('status', status);
    if (kind) params.set('kind', kind);
    if (formId) params.set('formId', formId);
    if (q) params.set('q', q);
    return params.toString();
  };

  const syncExportHref = () => {
    if (!exportLink) return;
    const qs = buildFilterQuery(false);
    exportLink.href = qs ? `${exportBase}?${qs}` : exportBase;
  };

  const renderStats = (stats, rows) => {
    const total = stats?.total ?? 0;
    const successCount = stats?.successCount ?? 0;
    const failedCount = stats?.failedCount ?? 0;
    if (statTotal) statTotal.textContent = total.toLocaleString('fa-IR');
    if (statSuccess)
      statSuccess.textContent = successCount.toLocaleString('fa-IR');
    if (statFailed)
      statFailed.textContent = failedCount.toLocaleString('fa-IR');
    if (statRate) {
      statRate.textContent =
        total > 0
          ? `نرخ موفقیت: ${Math.round((successCount / total) * 100).toLocaleString('fa-IR')}٪`
          : 'نرخ موفقیت: —';
    }
    if (statLatency) {
      const durations = rows
        .map((r) => r.durationMs)
        .filter((d) => typeof d === 'number' && Number.isFinite(d));
      if (durations.length > 0) {
        const avg = Math.round(
          durations.reduce((acc, n) => acc + n, 0) / durations.length,
        );
        statLatency.textContent = `${avg.toLocaleString('fa-IR')} ms`;
      } else {
        statLatency.textContent = '—';
      }
    }
  };

  const renderDetailRow = (item, isExpanded) => {
    const method = String(item.requestMethod || 'POST').toUpperCase();
    const requestBodyInfo = U.parsePrettyBody(item.requestBody);
    const hasRequestBody = Boolean(requestBodyInfo.formatted);
    const requestBadge = hasRequestBody
      ? requestBodyInfo.isJson
        ? 'JSON'
        : 'TEXT'
      : method === 'GET'
        ? 'GET'
        : 'EMPTY';
    const bodyInfo = U.parsePrettyBody(item.responseBody);
    const headerEntries = U.extractHeaderEntries(item.responseHeaders);

    const requestBodyPaneHtml = U.renderCodePaneBody(
      requestBodyInfo,
      method === 'GET'
        ? 'درخواست‌های GET بدنه ندارند (پارامترها در آدرس URL ارسال شده‌اند).'
        : 'بدنه درخواست برای این فراخوانی ثبت نشده است.',
    );
    const bodyPaneHtml = U.renderCodePaneBody(
      bodyInfo,
      'بدنه‌ای از سرور مقصد دریافت نشد.',
    );
    const headersPaneHtml = U.renderHeadersTableHtml(
      headerEntries,
      'هدری ثبت نشده است.',
    );

    const paymentChips = item.payment
      ? `<span class="wh-meta-chip">فاکتور: <strong>#${Number(item.payment.invoiceNumber).toLocaleString('fa-IR')}</strong></span>
         <span class="wh-meta-chip">مبلغ: <strong>${Number(item.payment.amount || 0).toLocaleString('fa-IR')} تومان</strong></span>
         ${
           item.payment.refId
             ? `<span class="wh-meta-chip">کد رهگیری: <code dir="ltr">${U.escapeText(item.payment.refId)}</code></span>`
             : ''
         }`
      : '';

    const failedAction = !item.success
      ? `<a class="wh-meta-action" href="/spadmin/failed-webhooks?q=${encodeURIComponent(item.submissionId)}">مدیریت و تلاش مجدد این وب‌هوک</a>`
      : '';

    const errorBanner = item.error
      ? `<div class="wh-inspector-error">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          <span>${U.escapeText(item.error)}</span>
        </div>`
      : '';

    return `<tr class="wh-detail-row" data-wh-detail-for="${U.escapeText(item.id)}"${isExpanded ? '' : ' hidden'}>
      <td colspan="6">
        <div class="wh-inspector">
          <div class="wh-inspector-url-bar">
            <span class="wh-method-badge ${U.methodClassName(method)}">${U.escapeText(method)}</span>
            <span class="wh-inspector-url-label">آدرس مقصد:</span>
            <code class="wh-inspector-url-code" dir="ltr">${U.escapeText(item.requestUrl)}</code>
            <button type="button" class="wh-copy-btn" data-wh-copy="url" data-wh-id="${U.escapeText(item.id)}">کپی آدرس</button>
          </div>

          <div class="wh-inspector-meta">
            <span class="wh-meta-chip">
              لید: <code dir="ltr">${U.escapeText(item.submissionId)}</code>
              <button type="button" class="wh-copy-btn" data-wh-copy="submission" data-wh-id="${U.escapeText(item.id)}" style="padding: 0.12rem 0.45rem; font-size: 0.7rem;">کپی</button>
            </span>
            <span class="wh-meta-chip">تلاش: <strong>#${Number(item.attempt).toLocaleString('fa-IR')}</strong></span>
            ${
              item.kind === 'ABANDONED_CART'
                ? '<span class="wh-kind-badge">سبد خرید رهاشده</span>'
                : ''
            }
            <span class="wh-meta-chip">نود: <strong>${U.escapeText(item.nodeTitle)}</strong></span>
            <span class="wh-meta-chip">وضعیت HTTP: <strong>${item.responseStatus ? U.escapeText(item.responseStatus) : '—'}</strong></span>
            <span class="wh-meta-chip">زمان پاسخ: <strong>${item.durationMs !== null && item.durationMs !== undefined ? `${Number(item.durationMs).toLocaleString('fa-IR')} ms` : '—'}</strong></span>
            ${paymentChips}
            ${failedAction}
          </div>

          ${errorBanner}

          <div class="wh-inspector-grid">
            <section class="wh-pane">
              <div class="wh-pane-header">
                <div class="wh-pane-title">
                  <span>بدنه درخواست (Request Body)</span>
                  <span class="wh-pane-badge">${U.escapeText(requestBadge)}</span>
                </div>
                ${
                  hasRequestBody
                    ? `<button type="button" class="wh-copy-btn" data-wh-copy="requestBody" data-wh-id="${U.escapeText(item.id)}">کپی درخواست</button>`
                    : ''
                }
              </div>
              <div class="wh-pane-body">${requestBodyPaneHtml}</div>
            </section>

            <section class="wh-pane">
              <div class="wh-pane-header">
                <div class="wh-pane-title">
                  <span>پاسخ سرور (Response Body)</span>
                  <span class="wh-pane-badge">${bodyInfo.formatted ? (bodyInfo.isJson ? 'JSON' : 'TEXT') : 'EMPTY'}</span>
                </div>
                ${
                  bodyInfo.formatted
                    ? `<button type="button" class="wh-copy-btn" data-wh-copy="body" data-wh-id="${U.escapeText(item.id)}">کپی پاسخ</button>`
                    : ''
                }
              </div>
              <div class="wh-pane-body">${bodyPaneHtml}</div>
            </section>
          </div>

          <section class="wh-pane wh-headers-pane">
            <details class="fw-headers-disclosure">
              <summary class="fw-headers-summary">
                <span class="fw-headers-summary-title">
                  <svg class="fw-headers-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>
                  <span>هدرهای پاسخ (Response Headers)</span>
                  <span class="wh-pane-badge">${headerEntries.length.toLocaleString('fa-IR')} هدر</span>
                </span>
                ${
                  headerEntries.length > 0
                    ? `<button type="button" class="wh-copy-btn" data-wh-copy="headers" data-wh-id="${U.escapeText(item.id)}">کپی هدرها</button>`
                    : ''
                }
              </summary>
              <div class="fw-headers-body">${headersPaneHtml}</div>
            </details>
          </section>
        </div>
      </td>
    </tr>`;
  };

  const renderRows = (rows) => {
    itemsById.clear();
    if (!rows.length) {
      body.innerHTML =
        '<tr><td colspan="6" style="text-align:center; color:var(--text-muted); padding:2.5rem;">هیچ فراخوانی وب‌هوکی با این فیلتر یافت نشد.</td></tr>';
      return;
    }

    body.innerHTML = rows
      .map((item) => {
        itemsById.set(item.id, item);
        const isExpanded = expandedIds.has(item.id);
        const method = String(item.requestMethod || 'POST').toUpperCase();
        const statusLabel = item.responseStatus
          ? `HTTP ${item.responseStatus}`
          : item.success
            ? 'موفق'
            : 'خطا';
        const preview = U.extractErrorPreview(
          item.responseBody,
          item.error,
          item.success,
        );
        const previewClass = preview.isEmpty
          ? 'is-empty'
          : preview.isError
            ? 'is-error'
            : '';

        const paymentTag = item.payment
          ? `<span class="wh-payment-tag">فاکتور #${Number(item.payment.invoiceNumber).toLocaleString('fa-IR')}</span>`
          : '';
        const kindTag =
          item.kind === 'ABANDONED_CART'
            ? `<span class="wh-kind-badge">سبد خرید رهاشده</span>`
            : '';

        const mainRow = `<tr class="wh-row ${isExpanded ? 'is-expanded' : ''}" data-wh-id="${U.escapeText(item.id)}">
          <td>
            <span class="wh-status-badge ${item.success ? 'is-success' : 'is-failed'}">
              <span class="wh-status-dot"></span>
              <span>${U.escapeText(statusLabel)}</span>
            </span>
          </td>
          <td>
            <div class="wh-form-cell">
              <span class="wh-form-title" title="${U.escapeText(item.formTitle)}">${U.escapeText(item.formTitle)}</span>
              <div class="wh-form-sub">
                <span>تلاش ${Number(item.attempt).toLocaleString('fa-IR')}</span>
                <span>·</span>
                <span>${U.escapeText(item.nodeTitle)}</span>
                ${kindTag}
                ${paymentTag}
              </div>
            </div>
          </td>
          <td>
            <div class="wh-url-cell">
              <span class="wh-method-badge ${U.methodClassName(method)}">${U.escapeText(method)}</span>
              <code class="wh-url-text" dir="ltr" title="${U.escapeText(item.requestUrl)}">${U.escapeText(item.requestUrl)}</code>
              <button type="button" class="wh-icon-btn" title="کپی آدرس" aria-label="کپی آدرس" data-wh-copy="url" data-wh-id="${U.escapeText(item.id)}">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
              </button>
            </div>
          </td>
          <td class="wh-cell-preview">
            <span class="wh-preview-text ${previewClass}" title="${U.escapeText(preview.text)}">${U.escapeText(preview.text)}</span>
          </td>
          <td>
            <div class="wh-time-cell">
              <span class="wh-time-main">${U.escapeText(U.formatJalaliTime(item.createdAt))}</span>
              <span class="wh-time-latency">${
                item.durationMs !== null && item.durationMs !== undefined
                  ? `${Number(item.durationMs).toLocaleString('fa-IR')} میلی‌ثانیه`
                  : item.success
                    ? 'ثبت‌شده'
                    : 'بدون زمان پاسخ'
              }</span>
            </div>
          </td>
          <td class="wh-expand-cell">
            <button type="button" class="wh-expand-btn" aria-expanded="${isExpanded ? 'true' : 'false'}" aria-label="نمایش جزئیات">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>
            </button>
          </td>
        </tr>`;

        return mainRow + renderDetailRow(item, isExpanded);
      })
      .join('');
  };

  async function load(nextPage = page) {
    page = nextPage;
    syncExportHref();
    refreshButton.disabled = true;
    message.textContent = 'در حال بروزرسانی...';
    message.classList.remove('error');
    try {
      const qs = buildFilterQuery(true);
      const response = await fetch(`${endpoint}?${qs}`, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error('دریافت تاریخچه وب‌هوک ناموفق بود');
      const data = await response.json();
      const rows = data.items || [];
      const total = data.pagination?.total ?? 0;
      const totalPages = data.pagination?.totalPages ?? 1;

      count.textContent = `${total.toLocaleString('fa-IR')} مورد`;
      message.textContent = rows.length
        ? 'برای مشاهده جزئیات کامل پاسخ و هدرها، روی هر ردیف کلیک کنید.'
        : 'موردی مطابق فیلتر انتخابی یافت نشد.';

      renderStats(data.stats, rows);
      renderRows(rows);
      pagination.innerHTML = U.renderPaginationHtml(total, page, totalPages);
    } catch (error) {
      message.textContent =
        error instanceof Error
          ? error.message
          : 'دریافت تاریخچه وب‌هوک ناموفق بود';
      message.classList.add('error');
    } finally {
      refreshButton.disabled = false;
    }
  }

  body.addEventListener('click', (event) => {
    const copyBtn = event.target.closest('[data-wh-copy]');
    if (copyBtn) {
      event.preventDefault();
      event.stopPropagation();
      const kind = copyBtn.getAttribute('data-wh-copy');
      const id = copyBtn.getAttribute('data-wh-id');
      const item = id ? itemsById.get(id) : null;
      if (!item) return;

      if (kind === 'url') {
        void U.copyText(item.requestUrl, 'آدرس وب‌هوک کپی شد');
      } else if (kind === 'submission') {
        void U.copyText(item.submissionId, 'شناسه لید کپی شد');
      } else if (kind === 'requestBody' && item.requestBody) {
        const formatted = U.parsePrettyBody(item.requestBody).formatted;
        void U.copyText(formatted, 'بدنه درخواست کپی شد');
      } else if (kind === 'body') {
        const formatted = U.parsePrettyBody(item.responseBody).formatted;
        void U.copyText(formatted, 'بدنه پاسخ کپی شد');
      } else if (kind === 'headers' && item.responseHeaders) {
        void U.copyText(
          JSON.stringify(item.responseHeaders, null, 2),
          'هدرهای پاسخ کپی شد',
        );
      }
      return;
    }

    if (event.target.closest('a, summary, button:not(.wh-expand-btn)')) return;

    const row = event.target.closest('tr.wh-row[data-wh-id]');
    if (row) U.toggleExpandedRow(row, expandedIds);
  });

  if (statusTabs) {
    statusTabs.addEventListener('click', (event) => {
      const btn = event.target.closest('.wh-tab-btn');
      if (!btn) return;
      status = btn.getAttribute('data-status') || '';
      statusTabs
        .querySelectorAll('.wh-tab-btn')
        .forEach((b) => b.classList.toggle('is-active', b === btn));
      void load(1);
    });
  }

  if (formSelect) {
    formSelect.addEventListener('change', () => {
      formId = formSelect.value || '';
      void load(1);
    });
  }

  if (kindSelect) {
    kindSelect.addEventListener('change', () => {
      kind = kindSelect.value || '';
      void load(1);
    });
  }

  if (pageSizeSelect) {
    pageSizeSelect.addEventListener('change', () => {
      pageSize = Number(pageSizeSelect.value || 20) || 20;
      void load(1);
    });
  }

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        q = searchInput.value.trim();
        void load(1);
      }, 300);
    });
  }

  refreshButton.addEventListener('click', () => void load(page));
  pagination.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-page]');
    if (button && !button.disabled) void load(Number(button.dataset.page));
  });

  void load(1);
}

document.addEventListener('DOMContentLoaded', initWebhookHistory);

function initFailedWebhooks() {
  const root = document.querySelector('.failed-webhooks');
  if (!root) return;

  const U = WebhookInspectorUtils;
  const endpoint =
    root.getAttribute('data-endpoint') || '/spadmin/api/failed-webhooks';
  const exportBase =
    root.getAttribute('data-export-base') ||
    '/spadmin/failed-webhooks/export/excel';
  const body = document.getElementById('fw-body');
  const count = document.getElementById('fw-count');
  const message = document.getElementById('fw-message');
  const pagination = document.getElementById('fw-pagination');
  const refreshButton = document.getElementById('fw-refresh');
  const exportLink = document.getElementById('fw-export');
  const typeTabs = root.querySelector('.wh-status-tabs');
  const formSelect = document.getElementById('fw-filter-form');
  const searchInput = document.getElementById('fw-filter-search');
  const pageSizeSelect = document.getElementById('fw-page-size');

  const statTotal = document.getElementById('fw-stat-total');
  const statPayment = document.getElementById('fw-stat-payment');
  const statLeadMeta = document.getElementById('fw-stat-lead-meta');
  const statForms = document.getElementById('fw-stat-forms');
  const statAttempts = document.getElementById('fw-stat-attempts');

  const initialParams = new URLSearchParams(window.location.search);
  const initialType = initialParams.get('type') || '';

  let page = 1;
  let pageSize = Number(pageSizeSelect?.value || 20) || 20;
  let type =
    initialType === 'payment' ||
    initialType === 'abandoned' ||
    initialType === 'lead'
      ? initialType
      : '';
  let formId = initialParams.get('formId') || '';
  let q = initialParams.get('q') || '';
  let searchTimer = null;
  let autoExpandedInitialSearch = false;
  const expandedIds = new Set();
  const itemsById = new Map();
  const retryingIds = new Set();

  if (typeTabs && type) {
    typeTabs
      .querySelectorAll('.wh-tab-btn')
      .forEach((b) =>
        b.classList.toggle(
          'is-active',
          (b.getAttribute('data-type') || '') === type,
        ),
      );
  }
  if (formSelect && formId) {
    formSelect.value = formId;
    if (formSelect.tomselect) formSelect.tomselect.setValue(formId, true);
  }
  if (searchInput && q) {
    searchInput.value = q;
  }

  const retryIconSvg =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>';

  const renderRetryButtonHtml = (id, isRetrying) =>
    `<button type="button" class="fw-retry-btn ${isRetrying ? 'is-loading' : ''}" data-fw-retry="${U.escapeText(id)}"${isRetrying ? ' disabled' : ''}>
      ${retryIconSvg}
      <span>${isRetrying ? 'در حال ارسال...' : 'تلاش مجدد'}</span>
    </button>`;

  const buildFilterQuery = (includePaging = true) => {
    const params = new URLSearchParams();
    if (includePaging) {
      params.set('page', String(page));
      params.set('pageSize', String(pageSize));
    }
    if (type) params.set('type', type);
    if (formId) params.set('formId', formId);
    if (q) params.set('q', q);
    return params.toString();
  };

  const syncExportHref = () => {
    if (!exportLink) return;
    const qs = buildFilterQuery(false);
    exportLink.href = qs ? `${exportBase}?${qs}` : exportBase;
  };

  const renderStats = (stats) => {
    const total = stats?.total ?? 0;
    const paymentCount = stats?.paymentCount ?? 0;
    const leadCount = stats?.leadCount ?? 0;
    const formsCount = stats?.affectedFormsCount ?? 0;
    const totalAttempts = stats?.totalAttempts ?? 0;

    if (statTotal) statTotal.textContent = total.toLocaleString('fa-IR');
    if (statPayment)
      statPayment.textContent = paymentCount.toLocaleString('fa-IR');
    if (statLeadMeta)
      statLeadMeta.textContent = `فرم عادی: ${leadCount.toLocaleString('fa-IR')} مورد`;
    if (statForms) statForms.textContent = formsCount.toLocaleString('fa-IR');
    if (statAttempts)
      statAttempts.textContent = totalAttempts.toLocaleString('fa-IR');
  };

  const renderDetailRow = (item, isExpanded) => {
    const latest = item.latestInvocation;
    const method = String(item.requestMethod || 'POST').toUpperCase();
    const requestUrl = latest?.requestUrl || '';
    const requestBodyInfo = U.parsePrettyBody(latest?.requestBody);
    const hasRequestBody = Boolean(requestBodyInfo.formatted);
    const requestBadge = hasRequestBody
      ? requestBodyInfo.isJson
        ? 'JSON'
        : 'TEXT'
      : method === 'GET'
        ? 'GET'
        : 'EMPTY';
    const payloadInfo = U.parsePrettyBody(item.payload);
    const hasPayload = Boolean(payloadInfo.formatted);
    const payloadBadge = hasPayload
      ? payloadInfo.isJson
        ? 'JSON'
        : 'TEXT'
      : 'EMPTY';
    const defaultTab = hasRequestBody ? 'request' : 'payload';
    const responseInfo = U.parsePrettyBody(latest?.responseBody);
    const headerEntries = U.extractHeaderEntries(latest?.responseHeaders);
    const isRetrying = retryingIds.has(item.id);

    const requestBodyPaneHtml = U.renderCodePaneBody(
      requestBodyInfo,
      method === 'GET'
        ? 'درخواست‌های GET بدنه ندارند (پارامترها در آدرس URL ارسال شده‌اند).'
        : 'بدنه درخواست برای این فراخوانی ثبت نشده است (پس از تلاش مجدد ثبت می‌شود).',
    );
    const payloadPaneHtml = U.renderCodePaneBody(
      payloadInfo,
      'اطلاعات ورودی لید خالی است.',
    );
    const responsePaneHtml = U.renderCodePaneBody(
      responseInfo,
      latest
        ? 'بدنه‌ای از سرور مقصد دریافت نشد.'
        : 'هنوز فراخوانی وب‌هوک برای این لید ثبت نشده است.',
    );
    const headersDisclosure =
      headerEntries.length > 0
        ? `<details class="fw-headers-disclosure">
            <summary class="fw-headers-summary">
              <span class="fw-headers-summary-title">
                <svg class="fw-headers-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>
                <span>هدرهای پاسخ سرور</span>
                <span class="wh-pane-badge">${headerEntries.length.toLocaleString('fa-IR')} هدر</span>
              </span>
              <button type="button" class="wh-copy-btn" data-fw-copy="headers" data-fw-id="${U.escapeText(item.id)}">کپی هدرها</button>
            </summary>
            <div class="fw-headers-body">${U.renderHeadersTableHtml(headerEntries)}</div>
          </details>`
        : '';

    const paymentChips = item.payment
      ? (() => {
          const p = item.payment;
          const productLabel = [
            p.productTitle,
            p.productSku ? `SKU: ${p.productSku}` : null,
          ]
            .filter(Boolean)
            .join(' · ');
          return `<span class="wh-meta-chip">فاکتور: <strong>#${Number(p.invoiceNumber).toLocaleString('fa-IR')}</strong></span>
            <span class="wh-meta-chip">مبلغ: <strong>${Number(p.amount || 0).toLocaleString('fa-IR')} تومان</strong></span>
            ${productLabel ? `<span class="wh-meta-chip">محصول: <strong>${U.escapeText(productLabel)}</strong></span>` : ''}
            ${
              p.refId
                ? `<span class="wh-meta-chip">کد رهگیری: <code dir="ltr">${U.escapeText(p.refId)}</code> <button type="button" class="wh-copy-btn" data-fw-copy="refId" data-fw-id="${U.escapeText(item.id)}" style="padding: 0.12rem 0.45rem; font-size: 0.7rem;">کپی</button></span>`
                : ''
            }`;
        })()
      : '';

    const errorBanner = item.lastError
      ? `<div class="wh-inspector-error">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          <span>${U.escapeText(item.lastError)}</span>
        </div>`
      : '';

    return `<tr class="wh-detail-row" data-wh-detail-for="${U.escapeText(item.id)}"${isExpanded ? '' : ' hidden'}>
      <td colspan="6">
        <div class="wh-inspector">
          <div class="wh-inspector-url-bar">
            <span class="wh-method-badge ${U.methodClassName(method)}">${U.escapeText(method)}</span>
            <span class="wh-inspector-url-label">آدرس مقصد:</span>
            <code class="wh-inspector-url-code" dir="ltr">${requestUrl ? U.escapeText(requestUrl) : 'ثبت نشده'}</code>
            ${
              requestUrl
                ? `<button type="button" class="wh-copy-btn" data-fw-copy="url" data-fw-id="${U.escapeText(item.id)}">کپی آدرس</button>`
                : ''
            }
            ${renderRetryButtonHtml(item.id, isRetrying)}
          </div>

          <div class="wh-inspector-meta">
            <span class="wh-meta-chip">
              لید: <code dir="ltr">${U.escapeText(item.id)}</code>
              <button type="button" class="wh-copy-btn" data-fw-copy="submission" data-fw-id="${U.escapeText(item.id)}" style="padding: 0.12rem 0.45rem; font-size: 0.7rem;">کپی</button>
            </span>
            <span class="wh-meta-chip">تلاش‌ها: <strong>${Number(item.attempts || 0).toLocaleString('fa-IR')} بار</strong></span>
            <span class="wh-meta-chip">نود: <strong>${U.escapeText(item.nodeTitle)}</strong></span>
            <span class="wh-meta-chip">وضعیت HTTP: <strong>${latest?.responseStatus ? U.escapeText(latest.responseStatus) : '—'}</strong></span>
            <span class="wh-meta-chip">زمان پاسخ: <strong>${latest?.durationMs !== null && latest?.durationMs !== undefined ? `${Number(latest.durationMs).toLocaleString('fa-IR')} ms` : '—'}</strong></span>
            ${paymentChips}
            <a class="wh-meta-action is-info" href="/spadmin/developers/webhook-history?q=${encodeURIComponent(item.id)}">مشاهده تاریخچه تلاش‌ها</a>
          </div>

          ${errorBanner}

          <div class="wh-inspector-grid fw-inspector-grid">
            <section class="wh-pane" data-fw-tab-pane>
              <div class="wh-pane-header">
                <div class="wh-pane-title">
                  <div class="fw-pane-tabs" role="tablist">
                    <button type="button" role="tab" aria-selected="${defaultTab === 'request' ? 'true' : 'false'}" class="fw-pane-tab ${defaultTab === 'request' ? 'is-active' : ''}" data-fw-pane-tab="request" data-fw-tab-badge="${U.escapeText(requestBadge)}" data-fw-tab-has-copy="${hasRequestBody ? '1' : ''}">بدنه درخواست</button>
                    <button type="button" role="tab" aria-selected="${defaultTab === 'payload' ? 'true' : 'false'}" class="fw-pane-tab ${defaultTab === 'payload' ? 'is-active' : ''}" data-fw-pane-tab="payload" data-fw-tab-badge="${U.escapeText(payloadBadge)}" data-fw-tab-has-copy="${hasPayload ? '1' : ''}">اطلاعات لید</button>
                  </div>
                  <span class="wh-pane-badge" data-fw-pane-badge>${U.escapeText(defaultTab === 'request' ? requestBadge : payloadBadge)}</span>
                </div>
                <button type="button" class="wh-copy-btn" data-fw-pane-copy-btn data-fw-copy="${defaultTab === 'request' ? 'requestBody' : 'payload'}" data-fw-id="${U.escapeText(item.id)}"${(defaultTab === 'request' ? hasRequestBody : hasPayload) ? '' : ' hidden'}>${defaultTab === 'request' ? 'کپی بدنه' : 'کپی لید'}</button>
              </div>
              <div class="wh-pane-body" data-fw-pane-panel="request"${defaultTab === 'request' ? '' : ' hidden'}>${requestBodyPaneHtml}</div>
              <div class="wh-pane-body" data-fw-pane-panel="payload"${defaultTab === 'payload' ? '' : ' hidden'}>${payloadPaneHtml}</div>
            </section>

            <section class="wh-pane">
              <div class="wh-pane-header">
                <div class="wh-pane-title">
                  <span>آخرین پاسخ سرور</span>
                  <span class="wh-pane-badge">${responseInfo.formatted ? (responseInfo.isJson ? 'JSON' : 'TEXT') : 'EMPTY'}</span>
                  ${
                    latest?.responseStatus
                      ? `<span class="wh-status-badge is-failed" style="padding: 0.12rem 0.5rem; font-size: 0.7rem;">HTTP ${U.escapeText(latest.responseStatus)}</span>`
                      : ''
                  }
                </div>
                ${
                  responseInfo.formatted
                    ? `<button type="button" class="wh-copy-btn" data-fw-copy="response" data-fw-id="${U.escapeText(item.id)}">کپی پاسخ</button>`
                    : ''
                }
              </div>
              <div class="wh-pane-body">${responsePaneHtml}</div>
              ${headersDisclosure}
            </section>
          </div>
        </div>
      </td>
    </tr>`;
  };

  const renderRows = (rows) => {
    itemsById.clear();
    if (!rows.length) {
      const hasFilter = Boolean(type || formId || q);
      body.innerHTML = hasFilter
        ? `<tr><td colspan="6">
            <div class="fw-empty-state">
              <div class="fw-empty-icon is-search">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              </div>
              <h3 class="fw-empty-title">هیچ خطای وب‌هوکی با این فیلتر یافت نشد</h3>
              <p class="fw-empty-desc">فیلترهای فرم، نوع ارسال یا عبارت جستجو را تغییر دهید یا پاک کنید.</p>
              <button type="button" class="btn btn-secondary" data-fw-reset-filters>پاک کردن فیلترها</button>
            </div>
          </td></tr>`
        : `<tr><td colspan="6">
            <div class="fw-empty-state">
              <div class="fw-empty-icon">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>
              </div>
              <h3 class="fw-empty-title">هیچ خطای وب‌هوکی وجود ندارد</h3>
              <p class="fw-empty-desc">همه لیدها و سفارش‌های پرداخت آنلاین با موفقیت به مقصد ارسال شده‌اند.</p>
            </div>
          </td></tr>`;
      return;
    }

    if (!autoExpandedInitialSearch) {
      autoExpandedInitialSearch = true;
      if (q && rows.length === 1) {
        expandedIds.add(rows[0].id);
      }
    }

    body.innerHTML = rows
      .map((item) => {
        itemsById.set(item.id, item);
        const isExpanded = expandedIds.has(item.id);
        const latest = item.latestInvocation;
        const httpStatus = latest?.responseStatus;
        const statusLabel = httpStatus ? `HTTP ${httpStatus}` : 'خطا';
        const preview = U.extractErrorPreview(
          latest?.responseBody,
          item.lastError,
          false,
          'جزئیات خطا ثبت نشده است',
        );

        let secondaryText = '';
        let secondaryLtr = false;
        if (item.lastError && item.lastError !== preview.text) {
          secondaryText = item.lastError;
        } else if (latest?.requestUrl) {
          secondaryText = latest.requestUrl;
          secondaryLtr = true;
        } else if (item.formKey) {
          secondaryText = `کلید فرم: ${item.formKey}`;
        }

        const paymentTag = item.payment
          ? `<span class="wh-payment-tag">${item.webhookKind === 'ABANDONED_CART' ? 'سبد رهاشده' : 'پرداخت آنلاین'} · فاکتور #${Number(item.payment.invoiceNumber).toLocaleString('fa-IR')}</span>`
          : '';
        const kindTag =
          item.webhookKind === 'ABANDONED_CART'
            ? `<span class="wh-kind-badge">سبد خرید رهاشده</span>`
            : '';

        const mainRow = `<tr class="wh-row ${isExpanded ? 'is-expanded' : ''}" data-wh-id="${U.escapeText(item.id)}">
          <td>
            <div class="fw-status-cell">
              <span class="wh-status-badge is-failed">
                <span class="wh-status-dot"></span>
                <span>${U.escapeText(statusLabel)}</span>
              </span>
              <span class="fw-attempts-sub">${Number(item.attempts || 0).toLocaleString('fa-IR')} تلاش ناموفق</span>
            </div>
          </td>
          <td>
            <div class="wh-form-cell">
              <span class="wh-form-title" title="${U.escapeText(item.formTitle)}">${U.escapeText(item.formTitle)}</span>
              <div class="wh-form-sub">
                <span>${U.escapeText(item.nodeTitle)}</span>
                ${kindTag}
                ${paymentTag}
              </div>
            </div>
          </td>
          <td>
            <div class="fw-error-cell">
              <span class="fw-error-primary" title="${U.escapeText(preview.text)}">${U.escapeText(preview.text)}</span>
              ${
                secondaryText
                  ? `<span class="fw-error-secondary"${secondaryLtr ? ' dir="ltr"' : ''} title="${U.escapeText(secondaryText)}">${U.escapeText(secondaryText)}</span>`
                  : ''
              }
            </div>
          </td>
          <td class="fw-cell-time">
            <div class="wh-time-cell">
              <span class="wh-time-main">${U.escapeText(U.formatJalaliTime(item.updatedAt))}</span>
              <span class="wh-time-latency">ثبت: ${U.escapeText(U.formatJalaliTime(item.createdAt))}</span>
            </div>
          </td>
          <td class="fw-actions-cell">
            ${renderRetryButtonHtml(item.id, retryingIds.has(item.id))}
          </td>
          <td class="wh-expand-cell">
            <button type="button" class="wh-expand-btn" aria-expanded="${isExpanded ? 'true' : 'false'}" aria-label="نمایش جزئیات">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>
            </button>
          </td>
        </tr>`;

        return mainRow + renderDetailRow(item, isExpanded);
      })
      .join('');
  };

  async function load(nextPage = page) {
    page = nextPage;
    syncExportHref();
    refreshButton.disabled = true;
    message.textContent = 'در حال بروزرسانی...';
    message.classList.remove('error');
    try {
      const qs = buildFilterQuery(true);
      const response = await fetch(`${endpoint}?${qs}`, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error('دریافت لیست خطاهای وب‌هوک ناموفق بود');
      const data = await response.json();
      const rows = data.items || [];
      const total = data.pagination?.total ?? 0;
      const totalPages = data.pagination?.totalPages ?? 1;

      count.textContent = `${total.toLocaleString('fa-IR')} مورد`;
      message.textContent = rows.length
        ? 'برای مشاهده اطلاعات کامل لید و آخرین پاسخ سرور، روی هر ردیف کلیک کنید.'
        : 'موردی مطابق فیلتر انتخابی یافت نشد.';

      renderStats(data.stats);
      renderRows(rows);
      pagination.innerHTML = U.renderPaginationHtml(total, page, totalPages);
    } catch (error) {
      message.textContent =
        error instanceof Error
          ? error.message
          : 'دریافت لیست خطاهای وب‌هوک ناموفق بود';
      message.classList.add('error');
    } finally {
      refreshButton.disabled = false;
    }
  }

  body.addEventListener('click', (event) => {
    const resetBtn = event.target.closest('[data-fw-reset-filters]');
    if (resetBtn) {
      type = '';
      formId = '';
      q = '';
      if (typeTabs) {
        typeTabs
          .querySelectorAll('.wh-tab-btn')
          .forEach((b) =>
            b.classList.toggle('is-active', !b.getAttribute('data-type')),
          );
      }
      if (formSelect) {
        formSelect.value = '';
        if (formSelect.tomselect) formSelect.tomselect.setValue('', true);
      }
      if (searchInput) searchInput.value = '';
      void load(1);
      return;
    }

    const copyBtn = event.target.closest('[data-fw-copy]');
    if (copyBtn) {
      event.preventDefault();
      event.stopPropagation();
      const kind = copyBtn.getAttribute('data-fw-copy');
      const id = copyBtn.getAttribute('data-fw-id');
      const item = id ? itemsById.get(id) : null;
      if (!item) return;

      const latest = item.latestInvocation;
      if (kind === 'url' && latest?.requestUrl) {
        void U.copyText(latest.requestUrl, 'آدرس وب‌هوک کپی شد');
      } else if (kind === 'submission') {
        void U.copyText(item.id, 'شناسه لید کپی شد');
      } else if (kind === 'refId' && item.payment?.refId) {
        void U.copyText(item.payment.refId, 'کد رهگیری کپی شد');
      } else if (kind === 'requestBody' && latest?.requestBody) {
        const formatted = U.parsePrettyBody(latest.requestBody).formatted;
        void U.copyText(formatted, 'بدنه درخواست کپی شد');
      } else if (kind === 'payload') {
        const formatted = U.parsePrettyBody(item.payload).formatted;
        void U.copyText(formatted, 'اطلاعات لید کپی شد');
      } else if (kind === 'response' && latest?.responseBody) {
        const formatted = U.parsePrettyBody(latest.responseBody).formatted;
        void U.copyText(formatted, 'پاسخ سرور کپی شد');
      } else if (kind === 'headers' && latest?.responseHeaders) {
        void U.copyText(
          JSON.stringify(latest.responseHeaders, null, 2),
          'هدرهای پاسخ کپی شد',
        );
      }
      return;
    }

    const paneTabBtn = event.target.closest('[data-fw-pane-tab]');
    if (paneTabBtn) {
      event.stopPropagation();
      const targetTab = paneTabBtn.getAttribute('data-fw-pane-tab');
      const pane = paneTabBtn.closest('[data-fw-tab-pane]');
      if (!pane || !targetTab) return;

      pane.querySelectorAll('[data-fw-pane-tab]').forEach((btn) => {
        const active = btn === paneTabBtn;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      pane.querySelectorAll('[data-fw-pane-panel]').forEach((panel) => {
        panel.hidden = panel.getAttribute('data-fw-pane-panel') !== targetTab;
      });

      const badgeEl = pane.querySelector('[data-fw-pane-badge]');
      if (badgeEl) {
        badgeEl.textContent =
          paneTabBtn.getAttribute('data-fw-tab-badge') || '';
      }
      const paneCopyBtn = pane.querySelector('[data-fw-pane-copy-btn]');
      if (paneCopyBtn) {
        const hasCopy = Boolean(
          paneTabBtn.getAttribute('data-fw-tab-has-copy'),
        );
        paneCopyBtn.hidden = !hasCopy;
        paneCopyBtn.setAttribute(
          'data-fw-copy',
          targetTab === 'request' ? 'requestBody' : 'payload',
        );
        paneCopyBtn.textContent =
          targetTab === 'request' ? 'کپی بدنه' : 'کپی لید';
      }
      return;
    }

    const retryBtn = event.target.closest('[data-fw-retry]');
    if (retryBtn) {
      event.stopPropagation();
      const id = retryBtn.getAttribute('data-fw-retry');
      if (!id || retryingIds.has(id)) return;
      if (!window.confirm('آیا از ارسال مجدد این وب‌هوک اطمینان دارید؟')) {
        return;
      }

      retryingIds.add(id);
      root
        .querySelectorAll(`[data-fw-retry="${CSS.escape(id)}"]`)
        .forEach((btn) => {
          btn.disabled = true;
          btn.classList.add('is-loading');
          const label = btn.querySelector('span');
          if (label) label.textContent = 'در حال ارسال...';
        });

      void (async () => {
        try {
          const item = itemsById.get(id);
          const kindQuery = item?.webhookKind
            ? `?kind=${encodeURIComponent(item.webhookKind)}`
            : '';
          const res = await fetch(
            `/spadmin/failed-webhooks/${encodeURIComponent(id)}/retry${kindQuery}`,
            {
              method: 'POST',
              headers: {
                Accept: 'application/json',
                'X-Requested-With': 'XMLHttpRequest',
              },
            },
          );
          const payload = await res.json().catch(() => ({}));
          if (!res.ok || payload.success === false) {
            throw new Error(payload.error || 'ارسال مجدد وب‌هوک ناموفق بود');
          }
          showToast(payload.message || 'وب‌هوک با موفقیت ارسال شد', 'success');
          expandedIds.delete(id);
          retryingIds.delete(id);
          const nextPage = itemsById.size <= 1 && page > 1 ? page - 1 : page;
          await load(nextPage);
        } catch (err) {
          retryingIds.delete(id);
          const errMsg =
            err instanceof Error ? err.message : 'ارسال مجدد ناموفق بود';
          showToast(`ارسال مجدد ناموفق بود: ${errMsg}`, 'error');
          await load(page);
        }
      })();
      return;
    }

    if (event.target.closest('a, summary, button:not(.wh-expand-btn)')) return;

    const row = event.target.closest('tr.wh-row[data-wh-id]');
    if (row) U.toggleExpandedRow(row, expandedIds);
  });

  if (typeTabs) {
    typeTabs.addEventListener('click', (event) => {
      const btn = event.target.closest('.wh-tab-btn');
      if (!btn) return;
      type = btn.getAttribute('data-type') || '';
      typeTabs
        .querySelectorAll('.wh-tab-btn')
        .forEach((b) => b.classList.toggle('is-active', b === btn));
      void load(1);
    });
  }

  if (formSelect) {
    formSelect.addEventListener('change', () => {
      formId = formSelect.value || '';
      void load(1);
    });
  }

  if (kindSelect) {
    kindSelect.addEventListener('change', () => {
      kind = kindSelect.value || '';
      void load(1);
    });
  }

  if (pageSizeSelect) {
    pageSizeSelect.addEventListener('change', () => {
      pageSize = Number(pageSizeSelect.value || 20) || 20;
      void load(1);
    });
  }

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        q = searchInput.value.trim();
        void load(1);
      }, 300);
    });
  }

  refreshButton.addEventListener('click', () => void load(page));
  pagination.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-page]');
    if (button && !button.disabled) void load(Number(button.dataset.page));
  });

  void load(1);
}

document.addEventListener('DOMContentLoaded', initFailedWebhooks);

// =====================================================================
//  TomSelect (استخراج سراسری select‌ها به Tom Select)
// =====================================================================
function initTomSelect() {
  if (typeof TomSelect !== 'function') return;

  document.querySelectorAll('select').forEach((select) => {
    // از قبل مقداردهی شده؟
    if (select.tomselect) return;
    // از .field-field-row (سلکتور داخلی نوع فیلد در بیلدر) صرف‌نظر کن
    if (select.closest('.field-row')) return;
    // از تبدیل فیلدهایی که صریحا مستثنی شده‌اند صرف‌نظر کن
    if (select.hasAttribute('data-tom-select-off')) return;

    const dialog = select.closest('dialog');

    try {
      new TomSelect(select, {
        create: false,
        // گزینه‌های با مقدار خالی (مثل «همه فرم‌ها»، «بدون دسته‌بندی») قابل انتخاب بمانند
        allowEmptyOption: true,
        // dropdown دیالوگ داخل wrapper همان کنترل و top layer می‌ماند؛ سایر dropdownها در body رندر می‌شوند
        dropdownParent: dialog ? null : 'body',
      });
    } catch (error) {
      // اگر عنصر پشتیبانی‌نشده باشد، به select بومی بازگرد
      void error;
    }
  });
}

document.addEventListener('DOMContentLoaded', initTomSelect);

// =====================================================================
//  Multi-User Auth & RBAC UI Enhancements
// =====================================================================
function initAuthAndUsersUi() {
  // 1. Show/hide password toggle buttons
  document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-password');
      const input = targetId
        ? /** @type {HTMLInputElement | null} */ (
            document.getElementById(targetId)
          )
        : null;
      if (!input) return;

      const showing = input.type === 'password';
      input.type = showing ? 'text' : 'password';
      btn.classList.toggle('is-visible', showing);
      btn.setAttribute('aria-pressed', showing ? 'true' : 'false');
      btn.setAttribute(
        'title',
        showing ? 'مخفی کردن رمز عبور' : 'نمایش رمز عبور',
      );
    });
  });

  // 2. Client-side password confirmation validation
  document
    .querySelectorAll('form[data-confirm-password-form]')
    .forEach((form) => {
      const passInput = /** @type {HTMLInputElement | null} */ (
        form.querySelector('input[name="password"]')
      );
      const confirmInput = /** @type {HTMLInputElement | null} */ (
        form.querySelector('input[name="confirmPassword"]')
      );
      const errEl = form.querySelector('[data-password-match-error]');
      if (!passInput || !confirmInput) return;

      const validateMatch = () => {
        const hasConfirmValue = confirmInput.value.length > 0;
        const mismatch =
          hasConfirmValue && passInput.value !== confirmInput.value;
        confirmInput.setCustomValidity(
          mismatch ? 'رمز عبور و تکرار آن یکسان نیستند.' : '',
        );
        if (errEl) errEl.hidden = !mismatch;
        return !mismatch;
      };

      passInput.addEventListener('input', validateMatch);
      confirmInput.addEventListener('input', validateMatch);

      form.addEventListener('submit', (event) => {
        const mismatch = passInput.value !== confirmInput.value;
        if (mismatch) {
          confirmInput.setCustomValidity('رمز عبور و تکرار آن یکسان نیستند.');
          if (errEl) errEl.hidden = false;
          event.preventDefault();
          confirmInput.reportValidity();
          confirmInput.focus();
        } else {
          confirmInput.setCustomValidity('');
          if (errEl) errEl.hidden = true;
        }
      });
    });

  // 3. Users management form toggle
  const toggleUserFormBtn = document.getElementById('btn-toggle-user-form');
  const userFormCard = document.getElementById('user-form-card');
  if (toggleUserFormBtn && userFormCard) {
    toggleUserFormBtn.addEventListener('click', () => {
      const isHidden =
        userFormCard.style.display === 'none' ||
        userFormCard.style.display === '';
      userFormCard.style.display = isHidden ? 'block' : 'none';
      if (isHidden) {
        userFormCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
        const firstInput = /** @type {HTMLInputElement | null} */ (
          userFormCard.querySelector(
            'input:not([disabled]):not([readonly]):not([type="hidden"])',
          )
        );
        if (firstInput) firstInput.focus();
      }
    });
  }

  // 4. Role selector & granular permissions UI
  const roleSelect = /** @type {HTMLSelectElement | null} */ (
    document.getElementById('userRole')
  );
  const permsSection = document.getElementById('user-permissions-section');
  const superNote = document.getElementById('super-admin-perms-note');
  const selectedCountEl = document.getElementById('selected-permissions-count');
  const permCheckboxes = permsSection
    ? Array.from(
        permsSection.querySelectorAll('input[type="checkbox"][name="permissions"]'),
      )
    : [];
  const presetButtons = permsSection
    ? Array.from(permsSection.querySelectorAll('[data-permission-preset]'))
    : [];

  const parseCsv = (raw) =>
    String(raw || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

  const syncPermissionsUi = () => {
    const selectedSet = new Set();
    permCheckboxes.forEach((checkbox) => {
      const cb = /** @type {HTMLInputElement} */ (checkbox);
      const card = cb.closest('.permission-card');
      if (card) card.classList.toggle('is-checked', cb.checked);
      if (cb.checked) selectedSet.add(cb.value);
    });

    if (selectedCountEl) {
      selectedCountEl.textContent = `${selectedSet.size} دسترسی انتخاب‌شده`;
    }

    presetButtons.forEach((btn) => {
      const presetValues = parseCsv(btn.getAttribute('data-permission-preset'));
      const matches =
        presetValues.length === selectedSet.size &&
        presetValues.every((value) => selectedSet.has(value));
      btn.classList.toggle('is-active', matches);
    });
  };

  const syncRoleUi = () => {
    if (!roleSelect) return;
    const isSuperAdmin = roleSelect.value === 'SUPER_ADMIN';
    if (permsSection) permsSection.hidden = isSuperAdmin;
    if (superNote) superNote.hidden = !isSuperAdmin;
    permCheckboxes.forEach((checkbox) => {
      /** @type {HTMLInputElement} */ (checkbox).disabled = isSuperAdmin;
    });
    if (!isSuperAdmin) syncPermissionsUi();
  };

  if (roleSelect) {
    roleSelect.addEventListener('change', syncRoleUi);
    syncRoleUi();
  }

  permCheckboxes.forEach((checkbox) => {
    checkbox.addEventListener('change', syncPermissionsUi);
  });

  presetButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const presetSet = new Set(
        parseCsv(btn.getAttribute('data-permission-preset')),
      );
      permCheckboxes.forEach((checkbox) => {
        const cb = /** @type {HTMLInputElement} */ (checkbox);
        cb.checked = presetSet.has(cb.value);
      });
      syncPermissionsUi();
    });
  });

  if (permsSection) {
    syncPermissionsUi();
  }
}

document.addEventListener('DOMContentLoaded', initAuthAndUsersUi);

// =====================================================================
//  Payments Page Redesign UI Interactions (/spadmin/payments)
// =====================================================================
function initPaymentsPage() {
  const root = document.getElementById('payments-page-root');
  if (!root) return;

  const form = /** @type {HTMLFormElement | null} */ (
    document.getElementById('payments-filter-form')
  );
  const statusInput = /** @type {HTMLInputElement | null} */ (
    document.getElementById('pay-status-input')
  );
  const pageSizeSelect = /** @type {HTMLSelectElement | null} */ (
    document.getElementById('pageSize')
  );
  const advancedToggle = document.getElementById('pay-advanced-toggle');
  const advancedPanel = document.getElementById('pay-advanced-panel');
  const refreshBtn = document.getElementById('pay-refresh-btn');

  // 1. Segmented status filter tabs
  root.querySelectorAll('[data-pay-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!form || !statusInput) return;
      statusInput.value = btn.getAttribute('data-pay-status') || '';
      const pageInput = /** @type {HTMLInputElement | null} */ (
        form.querySelector('input[name="page"]')
      );
      if (pageInput) pageInput.value = '1';
      form.submit();
    });
  });

  // 2. Advanced payment filters drawer toggle
  if (advancedToggle && advancedPanel) {
    advancedToggle.addEventListener('click', () => {
      const willOpen = advancedPanel.hidden;
      advancedPanel.hidden = !willOpen;
      advancedToggle.classList.toggle('is-open', willOpen);
      advancedToggle.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });
  }

  // 3. Refresh button
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      window.location.reload();
    });
  }

  // 4. Page size auto-submit
  if (pageSizeSelect && form) {
    pageSizeSelect.addEventListener('change', () => {
      const pageInput = /** @type {HTMLInputElement | null} */ (
        form.querySelector('input[name="page"]')
      );
      if (pageInput) pageInput.value = '1';
      form.submit();
    });
  }

  // 5. Expand/collapse payment inspector rows
  const toggleRow = (id) => {
    if (!id) return;
    const row = root.querySelector(`[data-pay-row="${CSS.escape(id)}"]`);
    const detail = document.getElementById(`pay-detail-${id}`);
    const toggleBtn = root.querySelector(`[data-pay-toggle="${CSS.escape(id)}"]`);
    if (!row || !detail) return;
    const willExpand = detail.hidden;
    detail.hidden = !willExpand;
    row.classList.toggle('is-expanded', willExpand);
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-expanded', willExpand ? 'true' : 'false');
    }
  };

  root.querySelectorAll('.pay-row').forEach((row) => {
    row.addEventListener('click', (event) => {
      const target = /** @type {HTMLElement | null} */ (event.target);
      if (
        target &&
        target.closest('a, button, input, select, textarea, summary')
      ) {
        return;
      }
      const selection = window.getSelection();
      if (selection && selection.toString().trim().length > 0) return;
      toggleRow(row.getAttribute('data-pay-row'));
    });
  });

  root.querySelectorAll('[data-pay-toggle]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleRow(btn.getAttribute('data-pay-toggle'));
    });
  });

  // 6. One-click copy helpers
  const copyText = async (text) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast('کپی شد.', 'success');
    } catch {
      showToast('کپی نشد — دستی انتخاب کنید.', 'danger');
    }
  };

  root.querySelectorAll('[data-pay-copy]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      void copyText(btn.getAttribute('data-pay-copy') || '');
    });
  });

  root.querySelectorAll('[data-pay-copy-target]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const selector = btn.getAttribute('data-pay-copy-target');
      const el = selector ? document.querySelector(selector) : null;
      void copyText(el?.textContent?.trim() || '');
    });
  });
}

document.addEventListener('DOMContentLoaded', initPaymentsPage);
