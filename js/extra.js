import { authGuard, initTranslatorOverlay, registerServiceWorker, setBottomNavActive } from "./common.js";

registerServiceWorker();
setBottomNavActive();
initTranslatorOverlay();

const profileImg = document.getElementById("profileImg");
const BOOK_PROGRESS_PREFIX = "lingoleap_book_progress_v1";
const PDFJS_CDN = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.mjs";
const PDFJS_WORKER_CDN = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.worker.mjs";
let pdfjsLibPromise = null;

function setProfileImage(photoURL) {
  if (!profileImg) return;

  profileImg.onerror = () => {
    profileImg.onerror = null;
    profileImg.src = "./assets/avatar.svg";
  };

  profileImg.src = photoURL || "./assets/avatar.svg";
}

function getProgressKey(uid, bookId) {
  return `${BOOK_PROGRESS_PREFIX}_${uid}_${bookId}`;
}

function getSavedPage(uid, bookId) {
  const parsed = Number(localStorage.getItem(getProgressKey(uid, bookId)));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function savePage(uid, bookId, page) {
  localStorage.setItem(getProgressKey(uid, bookId), String(page));
}

function withPage(url, page, forceToken = "") {
  if (!url) return "";
  const cleanUrl = url.split("#")[0];
  let finalUrl = cleanUrl;

  try {
    const parsed = new URL(cleanUrl);
    parsed.searchParams.set("page", String(page));
    if (forceToken) parsed.searchParams.set("_lrp", forceToken);
    finalUrl = parsed.toString();
  } catch (_) {
    const join = cleanUrl.includes("?") ? "&" : "?";
    finalUrl = `${cleanUrl}${join}page=${page}${forceToken ? `&_lrp=${encodeURIComponent(forceToken)}` : ""}`;
  }

  return `${finalUrl}#page=${page}&view=FitH&pagemode=none&navpanes=0`;
}

async function loadPdfJs() {
  if (pdfjsLibPromise) return pdfjsLibPromise;
  pdfjsLibPromise = import(PDFJS_CDN).then((pdfjsLib) => {
    if (pdfjsLib?.GlobalWorkerOptions) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;
    }
    return pdfjsLib;
  });
  return pdfjsLibPromise;
}

function createBookReaderOverlay() {
  const existing = document.getElementById("bookReaderOverlay");
  if (existing) return existing;

  const overlay = document.createElement("div");
  overlay.id = "bookReaderOverlay";
  overlay.className = "book-reader-overlay";
  overlay.innerHTML = `
    <div class="book-reader-modal" role="dialog" aria-modal="true" aria-label="Book Reader">
      <div class="book-reader-header">
        <h3 id="bookReaderTitle" class="section-title" style="margin:0;">Book Reader</h3>
        <button id="closeBookReaderBtn" class="btn btn-outline" type="button" style="width:auto;padding:10px 14px;">Close</button>
      </div>
      <p id="bookReaderStatus" class="muted" style="margin:8px 0 12px;">Loading...</p>
      <div class="book-reader-frame-wrap">
        <canvas id="bookReaderCanvas" aria-label="Book page"></canvas>
        <iframe id="bookReaderFallbackFrame" title="Book Reader Fallback" loading="lazy" style="display:none;"></iframe>
        <div id="bookReaderFallbackNote" class="book-reader-fallback-note" style="display:none;">
          <p>This PDF cannot be shown inside the app on this device. Use the button below to open the current page in your browser.</p>
          <button id="openBookExternallyBtn" class="btn btn-primary" type="button">Open PDF</button>
        </div>
      </div>
      <div class="book-reader-controls">
        <button id="prevBookPageBtn" class="btn btn-outline" type="button">Prev Page</button>
        <button id="nextBookPageBtn" class="btn btn-primary" type="button">Next Page</button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  return overlay;
}

function initBookReader(uid) {
  const overlay = createBookReaderOverlay();
  const canvas = document.getElementById("bookReaderCanvas");
  const fallbackFrame = document.getElementById("bookReaderFallbackFrame");
  const fallbackNote = document.getElementById("bookReaderFallbackNote");
  const openExternallyBtn = document.getElementById("openBookExternallyBtn");
  const titleEl = document.getElementById("bookReaderTitle");
  const statusEl = document.getElementById("bookReaderStatus");
  const prevBtn = document.getElementById("prevBookPageBtn");
  const nextBtn = document.getElementById("nextBookPageBtn");
  const closeBtn = document.getElementById("closeBookReaderBtn");
  const canvasWrap = canvas.parentElement;
  const ctx = canvas.getContext("2d");

  let activeBookId = "";
  let activeBookUrl = "";
  let currentPage = 1;
  let totalPages = 0;
  let configuredTotalPages = 0;
  let activePdfDoc = null;
  let rendering = false;
  let renderSeq = 0;
  let usingFallback = false;
  const useExternalFallback = window.matchMedia("(max-width: 768px)").matches && ("ontouchstart" in window || navigator.maxTouchPoints > 0);

  function currentFallbackUrl() {
    return withPage(activeBookUrl, currentPage, `${Date.now()}-${currentPage}`);
  }

  function refreshFallbackView() {
    if (!usingFallback) {
      canvas.style.display = "block";
      fallbackFrame.style.display = "none";
      fallbackNote.style.display = "none";
      return;
    }

    canvas.style.display = "none";
    if (useExternalFallback) {
      fallbackFrame.style.display = "none";
      fallbackNote.style.display = "flex";
      return;
    }

    fallbackNote.style.display = "none";
    fallbackFrame.style.display = "block";
  }

  function updateControls() {
    if (usingFallback) {
      prevBtn.disabled = currentPage <= 1;
      nextBtn.disabled = configuredTotalPages > 0 ? currentPage >= configuredTotalPages : false;
      return;
    }

    const hasPdf = !!activePdfDoc;
    prevBtn.disabled = !hasPdf || currentPage <= 1 || rendering;
    nextBtn.disabled = !hasPdf || currentPage >= totalPages || rendering;
  }

  function updateStatus(text = "") {
    if (text) {
      statusEl.textContent = text;
      return;
    }

    if (!activeBookUrl) {
      statusEl.textContent = "This book does not have an in-app PDF URL configured yet.";
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      ctx.clearRect(0, 0, canvas.width || 1, canvas.height || 1);
      canvas.style.display = "block";
      fallbackFrame.style.display = "none";
      fallbackNote.style.display = "none";
      return;
    }

    if (!activePdfDoc) {
      statusEl.textContent = "Loading book...";
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      return;
    }

    statusEl.textContent = `Page ${currentPage} / ${totalPages}`;
    updateControls();
  }

  function getRenderScale(page) {
    const unscaledViewport = page.getViewport({ scale: 1 });
    const availableWidth = Math.max(280, canvasWrap.clientWidth - 2);
    return availableWidth / unscaledViewport.width;
  }

  async function renderCurrentPage() {
    if (usingFallback) {
      refreshFallbackView();
      if (!useExternalFallback) {
        const targetUrl = currentFallbackUrl();
        fallbackFrame.src = "about:blank";
        requestAnimationFrame(() => {
          fallbackFrame.src = targetUrl;
        });
      }
      statusEl.textContent = `Page ${currentPage} / ?`;
      if (configuredTotalPages > 0) {
        statusEl.textContent = `Page ${currentPage} / ${configuredTotalPages}`;
      }
      updateControls();
      savePage(uid, activeBookId, currentPage);
      return;
    }

    if (!activePdfDoc || rendering) return;
    refreshFallbackView();
    rendering = true;
    updateControls();
    updateStatus(`Rendering page ${currentPage} / ${totalPages}...`);

    const mySeq = ++renderSeq;
    try {
      const page = await activePdfDoc.getPage(currentPage);
      if (mySeq !== renderSeq) return;

      const viewport = page.getViewport({ scale: getRenderScale(page) });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = "100%";
      canvas.style.height = "auto";

      await page.render({
        canvasContext: ctx,
        viewport
      }).promise;

      savePage(uid, activeBookId, currentPage);
      updateStatus();
    } catch (error) {
      console.error("Error rendering PDF page:", error);
      updateStatus("Unable to render this page.");
    } finally {
      rendering = false;
      updateControls();
    }
  }

  async function loadBookDocument(bookUrl) {
    const cleanUrl = bookUrl.split("#")[0];

    try {
      updateStatus("Loading book...");
      const pdfjsLib = await loadPdfJs();
      const task = pdfjsLib.getDocument(cleanUrl);
      activePdfDoc = await task.promise;
      usingFallback = false;
      refreshFallbackView();
      totalPages = activePdfDoc.numPages || 1;
      configuredTotalPages = totalPages;
      currentPage = Math.min(Math.max(1, currentPage), totalPages);
      await renderCurrentPage();
    } catch (error) {
      console.error("Error loading PDF:", error);
      activePdfDoc = null;
      totalPages = 0;
      usingFallback = true;
      refreshFallbackView();
      if (!useExternalFallback) {
        fallbackFrame.src = withPage(activeBookUrl, currentPage, `open-${Date.now()}`);
      }
      updateStatus(`Page ${currentPage} / ${configuredTotalPages > 0 ? configuredTotalPages : "?"}`);
      updateControls();
    }
  }

  function closeReader() {
    overlay.classList.remove("active");
  }

  function openReader(bookId, bookTitle, bookUrl, bookPages) {
    activeBookId = bookId;
    activeBookUrl = bookUrl;
    currentPage = getSavedPage(uid, bookId);
    configuredTotalPages = Number(bookPages) > 0 ? Number(bookPages) : 0;
    if (configuredTotalPages > 0) {
      currentPage = Math.min(currentPage, configuredTotalPages);
    }
    totalPages = 0;
    activePdfDoc = null;
    usingFallback = false;

    titleEl.textContent = bookTitle;
    overlay.classList.add("active");
    if (!activeBookUrl) {
      updateStatus();
      return;
    }
    loadBookDocument(activeBookUrl);
  }

  closeBtn.addEventListener("click", closeReader);
  openExternallyBtn.addEventListener("click", () => {
    if (!activeBookUrl) return;
    window.open(currentFallbackUrl(), "_blank", "noopener");
  });
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) closeReader();
  });

  prevBtn.addEventListener("click", async () => {
    if (currentPage <= 1 || rendering) return;
    if (!activePdfDoc && !usingFallback) return;
    currentPage -= 1;
    await renderCurrentPage();
  });

  nextBtn.addEventListener("click", async () => {
    if (!activeBookId || !activeBookUrl || rendering) return;
    if (!activePdfDoc && !usingFallback) return;
    if (!usingFallback && currentPage >= totalPages) return;
    if (usingFallback && configuredTotalPages > 0 && currentPage >= configuredTotalPages) return;

    currentPage += 1;
    await renderCurrentPage();
  });

  window.addEventListener("resize", () => {
    if (!overlay.classList.contains("active")) return;
    if (!activePdfDoc || rendering) return;
    renderCurrentPage();
  });

  document.querySelectorAll(".js-book-link").forEach((bookLink) => {
    bookLink.addEventListener("click", (event) => {
      event.preventDefault();
      const bookId = bookLink.dataset.bookId;
      const bookTitle = bookLink.dataset.bookTitle || "Book Reader";
      const bookUrl = bookLink.dataset.bookUrl || "";
      const bookPages = bookLink.dataset.bookPages || "";

      openReader(bookId, bookTitle, bookUrl, bookPages);
    });
  });
}

authGuard((user, userData) => {
  setProfileImage(userData.photoURL || user.photoURL);

  const tips = [
    "Speak slowly and finish complete sentences.",
    "Record yourself and compare with native speakers.",
    "Use 3 new words every day in conversation.",
    "Listen first, then repeat with matching tone."
  ];

  const tipList = document.getElementById("tipsList");
  tipList.innerHTML = "";
  tips.forEach((tip, idx) => {
    const item = document.createElement("div");
    item.className = "list-item";
    item.textContent = `${idx + 1}. ${tip}`;
    tipList.appendChild(item);
  });

  initBookReader(user.uid);
});
