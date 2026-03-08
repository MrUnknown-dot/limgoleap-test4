import { authGuard, getProgressFromISO, initTranslatorOverlay, markTaskDone, registerServiceWorker, setBottomNavActive } from "./common.js";
import { getLearningCatalog } from "./data.js";

registerServiceWorker();
setBottomNavActive();
initTranslatorOverlay();

const tabs = document.querySelectorAll(".tab-btn");
const panels = document.querySelectorAll(".tab-panel");
const dailyTitle = document.getElementById("dailyTitle");
const dailyMeta = document.getElementById("dailyMeta");
const dailyFrame = document.getElementById("dailyFrame");
const vocabWrap = document.getElementById("vocabWrap");
const backlogEl = document.getElementById("backlog");
const extraList = document.getElementById("extraListeningList");
const markDoneBtn = document.getElementById("markDoneBtn");
const statusEl = document.getElementById("status");
const profileImg = document.getElementById("profileImg");
const catalogPromise = getLearningCatalog();

let activeTaskIndex = 0;
let activeUid = null;
let activeTaskDay = 1;
let unlockedDays = 1;
let listeningTasksCache = [];
let completedListeningDays = new Set();

function setStatus(text, type = "") {
  statusEl.textContent = text;
  statusEl.className = `status ${type}`;
}

function setProfileImage(photoURL) {
  if (!profileImg) return;

  profileImg.onerror = () => {
    profileImg.onerror = null;
    profileImg.src = "./assets/avatar.svg";
  };

  profileImg.src = photoURL || "./assets/avatar.svg";
}

function renderBacklog() {
  backlogEl.innerHTML = "";
  listeningTasksCache.slice(0, unlockedDays).forEach((item) => {
    const itemDay = Number(item.day);
    const isCompleted = completedListeningDays.has(itemDay);

    const div = document.createElement("div");
    div.className = "list-item";
    div.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span>Day ${item.day}: ${item.title}</span>
        ${isCompleted ? '<span class="badge badge-success">✓</span>' : ""}
      </div>
    `;
    backlogEl.appendChild(div);
  });
}

tabs.forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.tab;
    tabs.forEach((t) => t.classList.toggle("active", t === btn));
    panels.forEach((p) => p.classList.toggle("active", p.id === target));
  });
});

markDoneBtn.addEventListener("click", async () => {
  if (!activeUid) return;

  markDoneBtn.disabled = true;
  markDoneBtn.textContent = "Saving...";

  try {
    const completedDay = activeTaskDay;
    await markTaskDone(activeUid, "listening", completedDay);
    completedListeningDays.add(completedDay);
    renderBacklog();
    setStatus("Listening task marked as complete.", "success");
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    markDoneBtn.disabled = false;
    markDoneBtn.textContent = "Mark Complete";
  }
});

authGuard(async (user, userData) => {
  activeUid = user.uid;
  setProfileImage(userData.photoURL || user.photoURL);

  try {
    const catalog = await catalogPromise;
    listeningTasksCache = catalog.listening;
    const extraListeningTasks = catalog.extraListening;

    const { unlocked } = getProgressFromISO(userData.learningStart || new Date().toISOString());
    unlockedDays = unlocked;
    completedListeningDays = new Set((userData.listeningCompleted || []).map((day) => Number(day)));
    activeTaskIndex = Math.min(unlocked - 1, listeningTasksCache.length - 1);

    const task = listeningTasksCache[activeTaskIndex];
    activeTaskDay = Number(task.day) || activeTaskIndex + 1;

    dailyTitle.textContent = task.title;
    dailyMeta.textContent = `Unlocked Day ${unlocked} of 30 | ${task.duration || "1-2 min"}`;
    dailyFrame.src = `https://www.youtube.com/embed/${task.videoId}?playsinline=1&rel=0&modestbranding=1`;

    vocabWrap.innerHTML = "";
    (task.vocab || []).forEach((word) => {
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.textContent = word;
      vocabWrap.appendChild(chip);
    });

    renderBacklog();

    extraList.innerHTML = "";
    extraListeningTasks.forEach((item, idx) => {
      const block = document.createElement("div");
      block.className = "list-item";
      block.innerHTML = `
        <strong>${idx + 1}. ${item.title}</strong>
        <div class="video-wrap" style="margin-top:8px;">
          <iframe
            src="https://www.youtube.com/embed/${item.videoId}?playsinline=1&rel=0&modestbranding=1"
            title="${item.title}"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            referrerpolicy="strict-origin-when-cross-origin"
            allowfullscreen
          ></iframe>
        </div>
        <div class="chips">${(item.vocab || []).map((v) => `<span class="chip">${v}</span>`).join("")}</div>
      `;
      extraList.appendChild(block);
    });
  } catch (error) {
    console.error("Error loading listening tasks:", error);
    setStatus("Failed to load listening tasks. Please refresh.", "error");
  }
});
