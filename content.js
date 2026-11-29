(() => {
  'use strict';
  if (globalThis.__vaiTeoBridgeInitialized) return;
  globalThis.__vaiTeoBridgeInitialized = true;
  // No permanent polling or MutationObservers; bounded checks run only after sending.
  const isChatGPT = location.hostname === 'chatgpt.com';
  const visible = el => Boolean(el && el.getClientRects().length);
  function editor() {
    const selectors = isChatGPT
      ? ['#prompt-textarea[contenteditable="true"]', '[data-testid="composer-input"][contenteditable="true"]', '.ProseMirror[contenteditable="true"]', '[contenteditable="true"][role="textbox"]', 'textarea']
      : ['[contenteditable="true"][role="textbox"]', '.ProseMirror[contenteditable="true"]', 'textarea', '[contenteditable="true"]'];
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (visible(el)) return el;
    }
    return null;
  }
  function fill(el, text) {
    el.focus();
    if (el instanceof HTMLTextAreaElement) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
    if (!document.execCommand('insertText', false, text)) throw new Error('Редактор отклонил вставку');
  }

  let sending = false;
  let generation = { state: 'idle', text: null, error: null };
  let generationRun = 0;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const stopVisible = () => {
    const selector = isChatGPT
      ? 'button[aria-label="Остановить"]'
      : 'button[data-testid="composer-stop"]';
    return [...document.querySelectorAll(selector)].some(visible);
  };

  // Grok completion is signalled by feedback buttons on the NEW assistant
  // response, not by the Stop/Submit buttons in the composer.
  function latestGrokMessage() {
    return [...document.querySelectorAll('[data-testid="assistant-message"]')].at(-1) || null;
  }

  function grokResponseRoot(message) {
    // The response wrapper has its own ID; the immediate parent is not a
    // reliable boundary and can include controls for another response.
    return message?.closest('[id^="response-"]') || null;
  }
  function grokResponseComplete(message) {
    const root = grokResponseRoot(message);
    if (!root) return false;
    // The feedback must belong to this exact response, not an adjacent one.
    return [...root.querySelectorAll('button[aria-label="Хороший ответ"]')]
      .some(button => button.closest('[id^="response-"]') === root);
  }
  function grokText(message) {
    return message?.innerText?.trim() || '';
  }

  function watchGeneration() {
    const run = ++generationRun;
    const previousGrokMessage = isChatGPT ? null : latestGrokMessage();
    const previousGrokText = previousGrokMessage?.innerText || '';
    const previousGrokRoot = grokResponseRoot(previousGrokMessage);
    generation = { state: 'waiting_start', text: null, error: null };

    (async () => {
      let started = false;
      let lastText = null;
      let stableSince = null;
      let feedbackSince = null;
      let feedbackText = null;
      let feedbackCheckedAt = null;
      let feedbackMessage = null;
      const deadline = Date.now() + 120000;

      while (run === generationRun && Date.now() < deadline) {
        if (!isChatGPT) {
          const message = latestGrokMessage();
          const currentText = grokText(message);
          const responseRoot = grokResponseRoot(message);
          const isNewResponse = Boolean(message && (
            (responseRoot && responseRoot !== previousGrokRoot) ||
            (!previousGrokRoot && message !== previousGrokMessage) ||
            (message === previousGrokMessage && currentText && currentText !== previousGrokText)
          ));
          if (stopVisible() || isNewResponse) started = true;
          if (started) generation.state = 'generating';

          // Feedback is a completion signal, NOT a guarantee that the final
          // text has already been committed to the DOM.
          const hasFeedback = isNewResponse && grokResponseComplete(message);
          if (!hasFeedback || message !== feedbackMessage) {
            feedbackSince = null;
            feedbackText = null;
            feedbackCheckedAt = null;
            feedbackMessage = hasFeedback ? message : null;
          }
          if (hasFeedback && currentText) {
            const now = Date.now();
            if (feedbackSince === null) {
              feedbackSince = now;
              feedbackText = currentText;
              feedbackCheckedAt = now;
            } else if (currentText !== feedbackText) {
              feedbackText = currentText;
              feedbackSince = now;
              feedbackCheckedAt = now;
            } else if (now - feedbackSince >= 3000 &&
                       now - feedbackCheckedAt >= 2000 &&
                       grokResponseComplete(message)) {
              // Re-read the same message immediately before accepting it.
              const finalText = grokText(message);
              if (finalText && finalText === feedbackText) {
                generation = { state: 'complete', text: finalText, error: null, responseId: responseRoot?.id || null };
                return;
              }
              feedbackText = finalText;
              feedbackCheckedAt = now;
            }
          }
        } else if (stopVisible()) {
          started = true;
          stableSince = null;
          generation.state = 'generating';
        } else if (started) {
          let currentText = null;
          try { currentText = capture(); } catch (_) { /* Not rendered yet. */ }
          // Preserve existing ChatGPT completion behaviour.
          if (currentText !== lastText) {
            lastText = currentText;
            stableSince = currentText ? Date.now() : null;
          }
          if (currentText && stableSince !== null &&
              Date.now() - stableSince >= 2000 && !stopVisible()) {
            generation = { state: 'complete', text: currentText, error: null };
            return;
          }
        }
        await sleep(150);
      }
      if (run !== generationRun) return;
      generation = {
        state: 'timeout', text: null,
        error: !started ? 'Новый ответ не появился за 120 секунд' :
          isChatGPT ? 'Генерация не завершилась за 120 секунд' :
          'У нового ответа Grok не появились кнопки оценки за 120 секунд'
      };
    })();
  }
  function cancelWatch() {
    ++generationRun;
    generation = { state: 'idle', text: null, error: null };
  }


  async function submitChatGPT(expectedText) {
    // React may enable the submit button on a later render after execCommand.
    // Bounded wait: at most 12 checks, 75 ms apart; no background polling.
    for (let attempt = 0; attempt < 12; attempt++) {
      const form = document.querySelector('form[data-chatgpt-composer]');
      const input = form?.querySelector('.ProseMirror[contenteditable="true"]');
      const button = form?.querySelector('button[type="submit"]');
      if (!form || !input || !button) return { sent: false, reason: 'Не найдена форма, поле ввода или кнопка ChatGPT' };
      if (normalizeText(input.innerText) !== normalizeText(expectedText)) return { sent: false, reason: 'Текст в редакторе ChatGPT не совпал с отправляемым' };
      if (visible(button) && !button.disabled) {
        button.click();
        return { sent: true };
      }
      await new Promise(resolve => setTimeout(resolve, 75));
    }
    return { sent: false, reason: 'Кнопка отправки ChatGPT недоступна после ожидания' };
  }

function normalizeText(value) {
  return String(value).replace(/\s+/g, ' ').trim();
}

async function submitGrok(text) {
  const selector = 'button[data-testid="chat-submit"][type="submit"]';

  for (let attempt = 0; attempt < 12; attempt++) {
    const button = document.querySelector(selector);
    const el = editor();

    if (!el || normalizeText(el.innerText) !== normalizeText(text)) {
      return false;
    }

    if (button && visible(button) && !button.disabled) {
      button.click();
      return true;
    }

    await new Promise(resolve => setTimeout(resolve, 75));
  }

  return false;
}

  async function verifiedFinalCapture(expectedText, expectedResponseId) {
    if (isChatGPT) return { ok: true, text: expectedText };
    const read = () => {
      const root = expectedResponseId ? document.getElementById(expectedResponseId) : null;
      const message = root?.querySelector('[data-testid="assistant-message"]');
      if (!message || !grokResponseComplete(message)) return null;
      return grokText(message);
    };
    const first = read();
    if (!first || first !== expectedText) {
      return { ok: false, error: 'Ответ Grok изменился после завершения. Пересылка остановлена, чтобы не передать обрывок.' };
    }
    await sleep(900);
    const second = read();
    if (!second || second !== first) {
      return { ok: false, error: 'Ответ Grok ещё меняется. Пересылка остановлена.' };
    }
    return { ok: true, text: second };
  }
  function capture() {
    if (!isChatGPT) {
      const text = latestGrokMessage()?.innerText?.trim();
      if (text) return text;
      throw new Error('Ответ Grok не найден');
    }
    const selectors = ['[data-markdown-text-style="assistant-message"]', '[data-dil-response]', '[data-message-author-role="assistant"] .markdown', '[data-message-author-role="assistant"]'];
    for (const selector of selectors) {
      const matches = document.querySelectorAll(selector);
      for (let i = matches.length - 1; i >= 0; i--) {
        const el = matches[i];
        if (!visible(el)) continue;
        const text = el.innerText?.trim();
        if (text) return text;
      }
    }
    throw new Error('Селектор ответа пока не подходит. Нажми «Диагностика DOM» и пришли результат.');
  }
  function diagnose() {
    // Only structural metadata, never conversation text or HTML.
    const root = document.querySelector('main') || document.body;
    const tags = [...root.children].slice(0, 12).map(el => ({ tag: el.tagName, cls: String(el.className).slice(0, 100) }));
    const candidates = ['[data-message-author-role]', '[data-testid*="turn"]', '[data-testid*="message"]', 'article', 'main', '[role="main"]'];
    const counts = Object.fromEntries(candidates.map(s => [s, document.querySelectorAll(s).length]));
    return { host: location.hostname, counts, rootChildren: tags };
  }
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    try {
      if (msg.type === 'BRIDGE_PING') { reply({ ok: true, host: location.hostname }); return; }
      if (msg.type === 'BRIDGE_SEND') {
        if (sending) { reply({ ok: false, error: 'Отправка уже выполняется' }); return; }
        const el = editor();
        if (!el) throw new Error('Редактор не найден');
        const text = String(msg.text || '').trim();
        if (!text) throw new Error('Пустое сообщение');
        sending = true;
        (async () => {
          try {
            fill(el, text);
            watchGeneration();
            const result = isChatGPT
              ? await submitChatGPT(text)
              : { sent: await submitGrok(text) };
            if (!result.sent) cancelWatch();
            reply(result.sent
              ? { ok: true, staged: false, sent: true }
              : { ok: true, staged: true, sent: false,
                  message: result.reason || 'Текст вставлен, но автоматическая отправка не подтверждена.' });
          } catch (error) {
            cancelWatch();
            reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
          } finally {
            sending = false;
          }
        })();
        return true;
      }
      if (msg.type === 'BRIDGE_STAGE') {
        if (sending || ['waiting_start', 'generating'].includes(generation.state)) {
          reply({ ok: false, error: 'Редактор занят отправкой или генерацией' }); return;
        }
        const el = editor();
        if (!el) throw new Error('Редактор не найден');
        const text = String(msg.text || '').trim();
        if (!text) throw new Error('Пустое сообщение');
        const current = el instanceof HTMLTextAreaElement ? el.value : el.innerText;
        if (current.trim()) {
          reply({ ok: false, error: 'В редакторе уже есть текст. Очисти его перед доставкой ответа Тео.' });
          return;
        }
        fill(el, text);
        const staged = el instanceof HTMLTextAreaElement ? el.value : el.innerText;
        reply(normalizeText(staged) === normalizeText(text)
          ? { ok: true, staged: true, sent: false }
          : { ok: false, error: 'Не удалось подтвердить вставку текста' });
        return;
      }
      if (msg.type === 'BRIDGE_FINAL_CAPTURE') {
        if (generation.state !== 'complete') { reply({ ok: false, error: 'Ответ ещё не завершён' }); return; }
        verifiedFinalCapture(msg.expectedText, msg.responseId).then(reply).catch(e => reply({ok:false,error:String(e)}));
        return true;
      }
      if (msg.type === 'BRIDGE_STATUS') { reply({ ok: true, ...generation }); return; }
      if (msg.type === 'BRIDGE_CAPTURE') { reply({ ok: true, text: capture() }); return; }
      if (msg.type === 'BRIDGE_DIAGNOSE') { reply({ ok: true, diagnostics: diagnose() }); return; }
    } catch (error) { reply({ ok: false, error: error instanceof Error ? error.message : String(error) }); }
  });
})();
