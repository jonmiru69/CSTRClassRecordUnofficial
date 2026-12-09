(() => {
  "use strict";

  const {
    calculateComponent,
    calculateQuarterlyAssessment,
    calculateInitialGrade,
    format,
    scoreIssue,
    isAttendanceCode,
    isZeroScoreCode,
    isExcludedCode,
    SUBJECT_PRESETS,
    matchSubjectWeights,
    transmuteGrade,
    getGradeDescriptor
  } = window.CSTRGrading;

  const WELCOME_SEEN_PREFIX = "cstr-class-record-welcome-seen:";
  const app = document.querySelector("#app");

  // Fresh/blank template for a brand-new account with no saved data yet.
  // Intentionally EMPTY: every account (new or existing) must start with zero
  // classes and build its own registry via "+ Add Class". Do not repopulate
  // this with sample sections — doing so previously caused new accounts to
  // appear to inherit another teacher's class list.
  const DEFAULT_REGISTRY = [];
  // Verify these labels and the SHS period plan against the school's report card.
  const TRIMESTER_TERM_NAMES = ["Term 1", "Term 2", "Term 3"];
  const TRIMESTER_APPLIES_TO_SHS_SEPARATELY = false;
  const TRIMESTER_SHS_TERM_NAMES = ["Term 1", "Term 2", "Term 3"];
  // Calendar and reported-grade policy are independent class settings.
  const usesTransmutation = section => section?.gradingMode !== "zero-based";

  let currentView = "home";
  let activeGroup = "JHS";
  let activeSectionId = DEFAULT_REGISTRY[0]?.id || "";
  let activePeriodIndex = 0;
  let sheetEntryView = matchMedia("(max-width: 760px)").matches || window.CSTRMobile?.native ? "activity" : "sheet";
  let mobileEntryKind = "ww", mobileEntryIndex = 0, mobileFilter = "";
  let activeOneLearnerRowIndex = null;
  let sidebarCollapsed = matchMedia("(max-width: 760px)").matches;
  try { const stored = localStorage.getItem("cstr-sidebar-collapsed"); if (stored !== null) sidebarCollapsed = matchMedia("(max-width: 760px)").matches || stored === "true"; } catch (_) {}
  const hpsEdits = new WeakMap();
  let lastRenderedRecord = "";
  let lastRenderedScreen = "";
  let welcomeReveal;
  let sidebarMotion;
  let sidebarEdge;
  const motionEase = "cubic-bezier(.23,1,.32,1)";
  const allowsMotion = () => !keyboardInteraction && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Presentation state only; never stored with teacher records.
  let keyboardInteraction = false;
  document.addEventListener('keydown', () => { keyboardInteraction = true; }, true);
  document.addEventListener('pointerdown', () => { keyboardInteraction = false; }, true);
  const completionSeen = new WeakMap();
  let archiveFilter = "active"; // "active" | "archived"
  let state = createInitialState();
  let undoBaseline = null, undoStateReference = null;
  const undoStack = [], redoStack = [];
  let applyingUndo = false;

  let cloudRevision = 0;
  let pendingRemoteRevision = 0;
  let isDataLoaded = false;
  let isLoading = false;
  let loadRequestId = 0;    // Bumped on every subscribeToSync() call so a slower, older in-flight
                             // request (e.g. from a stale/earlier credential attempt) can never
                             // overwrite the outcome of a newer one that already finished.
  let lastLoadError = "";   // Persists the real reason the last load failed, so it survives
                             // later re-renders instead of being silently replaced by the
                             // generic "DATA LOCKED" status.
  let isSaving = false;
  let isLoggingOut = false;
  let saveQueued = false;
  let autoSaveTimer = null;
  let saveToastTimer = null;
  let unsubscribeSync = null;
  let signInInProgress = false;
  let loginPanel = "signin"; // "signin" | "signup" | "legacy" — which login-screen panel is showing
  // isStale = true means a DIFFERENT device just saved changes to this same
  // account while THIS device had unsaved edits in progress. Rather than
  // silently overwrite one or the other, saving is blocked until the teacher
  // picks a side in Settings — the same "don't clobber unseen data" guarantee
  // the old GitHub Gist flow gave via its "DATA LOCKED" state.
  let isStale = false;
  let pendingRemoteState = null;
  let pendingRemoteAt = null;
  let stateRevision = 0;
  let lastSavedRevision = 0;
  let selectionState = { active: false, startRow: null, startCol: null, endRow: null, endCol: null };
  let activityRegisterGrid;
  // True once the user has actually typed into the anchor cell (the cell a
  // multi-cell drag-selection started from) while that selection is active.
  // Only an actual edit arms this — merely dragging out a selection never
  // does — so a plain click-drag-then-click-away can never overwrite the
  // other selected cells with a value nobody typed.
  let fillArmed = false;
  let pendingAutoSaveChanges = 0;   // Logical edits accumulated since the last successful save
  let activeEditFieldKey = null;    // Identifies the field currently mid-edit, so multi-keystroke typing groups into one logical change
  let fieldEditIdleTimer = null;
  let autoSaveMaxWaitTimer = null;  // Forces a save AUTOSAVE_MAX_WAIT_MS after the first unsaved change, even under the change threshold
  let preBatchSnapshot = null;      // Full state as of the last clean save — the restorable "previous version"
  let lastSavedAt = null;           // Date of the last successful save (cloud, or local-only fallback)
  let lastCloudSavedAt = null;
  let lastCloudVerifiedAt = null;
  let saveIndicatorTicker = null;

  const AUTOSAVE_DELAY = 900; // Quiet period after the most recent edit before the change-count is checked
  const AUTOSAVE_MIN_CHANGES = 8; // Safety buffer: require this many logical edits (input, edit, add, delete, etc.) to accumulate before an autosave is allowed to push to GitHub, so a single accidental clear/deletion isn't silently synced.
  const AUTOSAVE_MAX_WAIT_MS = 3 * 60 * 1000; // Ceiling: force an autosave this long after the first unsaved change, even if the 8-change threshold hasn't been reached yet.
  const FIELD_EDIT_GROUP_IDLE_MS = 1200; // Keystrokes on the same field within this window count as ONE logical edit, not one per keystroke.
  const LOCAL_DRAFT_PREFIX = "cstr-class-record-autosave-draft:";
  const VERSION_HISTORY_PREFIX = "cstr-class-record-history:";
  const MAX_HISTORY_VERSIONS = 8; // How many restorable previous versions to keep per user

  const tableScroll = new WeakMap();
  function rememberTableScroll() {
    const wrap = document.querySelector(".table-wrap");
    if (!wrap) return null;
    const position = wrap.hidden ? tableScroll.get(wrap) : { left: wrap.scrollLeft, top: wrap.scrollTop };
    return { left: 0, top: 0, ...position, x: window.scrollX, y: window.scrollY };
  }

  function restoreTableScroll(scrollLeft) {
    if (scrollLeft === null) return;
    const wrap = document.querySelector(".table-wrap");
    if (wrap?.hidden) tableScroll.set(wrap, { left: scrollLeft.left, top: scrollLeft.top });
    else if (wrap) { wrap.scrollLeft = scrollLeft.left; wrap.scrollTop = scrollLeft.top; }
    if (window.scrollX !== scrollLeft.x || window.scrollY !== scrollLeft.y) {
      window.scrollTo({ left: scrollLeft.x, top: scrollLeft.y, behavior: "instant" });
    }
  }

  function currentUserKey() {
    return sessionStorage.getItem("cstr-class-record-user") || "local";
  }

  function localDraftKey() {
    return `${LOCAL_DRAFT_PREFIX}${currentUserKey()}`;
  }

  function isSyncConfigured() {
    return Boolean(window.CSTRSync && window.CSTRSync.configured);
  }

  function isSignedIn() {
    return sessionStorage.getItem("cstr-class-record-login") === "true";
  }

  function currentUserEmail() {
    return sessionStorage.getItem("cstr-class-record-email") || "";
  }

  function currentUserName() {
    return sessionStorage.getItem("cstr-class-record-name") || (state && state.teacher ? state.teacher.name : "Teacher");
  }

  function maskEmail(email) {
    if (!email || typeof email !== "string") return "Google Account";
    const parts = email.split("@");
    if (parts.length !== 2) return "Google Account";
    const name = parts[0];
    const domain = parts[1];
    const maskedName = name.length <= 2 ? name[0] + "***" : name[0] + "***" + name.slice(-1);
    return `${maskedName}@${domain}`;
  }

  // Every account is a full account with identical functionality — this only tracks
  // whether a one-time welcome notice has been shown on this device, so it appears
  // exactly once per account.
  function welcomeSeenKey() {
    return `${WELCOME_SEEN_PREFIX}${currentUserKey()}`;
  }

  function hasSeenWelcome() {
    try {
      return localStorage.getItem(welcomeSeenKey()) === "true";
    } catch (error) {
      return true; // If storage is unavailable, fail closed rather than repeat the popup.
    }
  }

  function markWelcomeSeen() {
    try {
      localStorage.setItem(welcomeSeenKey(), "true");
    } catch (error) {
      // No persistent storage available; nothing further to do.
    }
  }

  function cloneState(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function persistLocalDraft() {
    if (!isSignedIn() || isLoggingOut) return;
    try {
      let recoveryState = state;
      const input = document.activeElement;
      if (input?.dataset?.hps && hpsEdits.has(input)) {
        recoveryState = cloneState(state);
        const recoverySections = recoveryState.calendarMode === "trimester" ? recoveryState.sectionsTri : recoveryState.sections;
        const period = recoverySections[activeSectionId]?.periods[activePeriodIndex];
        if (period) adjustRecordHps(period, input.dataset.hps, Number(input.dataset.index), hpsEdits.get(input), input.value);
      }
      sessionStorage.setItem(localDraftKey(), JSON.stringify({ savedAt: new Date().toISOString(), state: recoveryState }));
      void window.CSTRMobile?.checkpoint().catch(() => { window.CSTRRecoveryUnavailable = true; });
    } catch (error) {
      // Cloud saves remain available even if the browser has no space for a recovery copy.
    }
  }

  function restoreLocalDraft() {
    try {
      const old = localStorage.getItem(localDraftKey());
      if (old && !sessionStorage.getItem(localDraftKey())) sessionStorage.setItem(localDraftKey(), old);
      if (old) localStorage.removeItem(localDraftKey());
      const saved = JSON.parse(sessionStorage.getItem(localDraftKey()) || "null");
      return saved && saved.state ? normalizeState(saved.state) : null;
    } catch (error) {
      return null;
    }
  }

  function versionHistoryKey() {
    return `${VERSION_HISTORY_PREFIX}${currentUserKey()}`;
  }

  function loadVersionHistory() {
    try {
      const old = localStorage.getItem(versionHistoryKey());
      if (old && !sessionStorage.getItem(versionHistoryKey())) sessionStorage.setItem(versionHistoryKey(), old);
      if (old) localStorage.removeItem(versionHistoryKey());
      const raw = JSON.parse(sessionStorage.getItem(versionHistoryKey()) || "[]");
      return Array.isArray(raw) ? raw : [];
    } catch (error) {
      return [];
    }
  }

  // Records a restorable checkpoint of the state as it stood BEFORE a batch of
  // changes was saved. This is what lets an accidental deletion or clearing be
  // rolled back later, even after that batch has already been autosaved.
  function pushVersionSnapshot(snapshotState) {
    if (!snapshotState) return;
    try {
      const history = loadVersionHistory();
      history.push({ savedAt: new Date().toISOString(), state: snapshotState });
      while (history.length > MAX_HISTORY_VERSIONS) history.shift();
      sessionStorage.setItem(versionHistoryKey(), JSON.stringify(history));
    } catch (error) {
      // Best-effort recovery point only — never block the actual save over this.
    }
  }

  // Marks the current state as the known-good baseline that the NEXT batch of
  // edits will be checkpointed against.
  function establishCleanBaseline() {
    preBatchSnapshot = cloneState(state);
    // A new account/cloud state starts a new history; autosaves retain it.
    if (undoStateReference !== state) {
      undoStack.length = redoStack.length = 0;
      undoBaseline = cloneState(state);
      undoStateReference = state;
    }
  }

  function showSaveToast(message, type = "success") {
    if (saveToastTimer) clearTimeout(saveToastTimer);
    const existing = document.querySelector("#saveToast");
    const toast = existing || document.createElement("div");
    if (!existing) {
      toast.id = "saveToast";
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
    }
    toast.className = `save-toast ${type} is-visible`;
    toast.innerHTML = `<span class="save-toast-icon" aria-hidden="true">${type === "error" ? "!" : "✓"}</span><span>${escapeHtml(message)}</span>`;
    if (!existing) document.body.append(toast);
    saveToastTimer = setTimeout(() => {
      toast.classList.remove("is-visible");
      saveToastTimer = setTimeout(() => { toast.remove(); saveToastTimer = null; }, 220);
    }, 3200);
  }

  // Closes out an in-progress keystroke-grouped field edit (see markFieldEditDirty)
  // without changing the pending-change count — the edit was already counted
  // the moment it started.
  function commitActiveFieldEdit() {
    if (fieldEditIdleTimer) { clearTimeout(fieldEditIdleTimer); fieldEditIdleTimer = null; }
    activeEditFieldKey = null;
  }

  // Guarantees an autosave happens at most AUTOSAVE_MAX_WAIT_MS after the FIRST
  // unsaved change in a batch, even if the 8-change threshold is never reached
  // (e.g. the teacher makes a few edits, then walks away).
  function scheduleAutoSaveMaxWait() {
    if (autoSaveMaxWaitTimer) return; // Already ticking for this unsaved batch
    autoSaveMaxWaitTimer = setTimeout(() => {
      autoSaveMaxWaitTimer = null;
      if (pendingAutoSaveChanges > 0) triggerAutoSaveNow();
    }, AUTOSAVE_MAX_WAIT_MS);
  }

  // fieldKey groups consecutive keystrokes on the SAME field into a single
  // logical change. Pass null for direct, single-shot actions (buttons, bulk
  // paste, photo upload, etc.) that are already one meaningful edit apiece.
  function noteEdit(fieldKey) {
    stateRevision += 1;
    const isNewLogicalChange = fieldKey ? fieldKey !== activeEditFieldKey : true;
    if (!applyingUndo && JSON.stringify(undoBaseline) !== JSON.stringify(state)) {
      if (isNewLogicalChange && undoBaseline) {
        undoStack.push(cloneState(undoBaseline));
        if (undoStack.length > 100) undoStack.shift();
      }
      redoStack.length = 0;
      undoBaseline = cloneState(state);
      undoStateReference = state;
    }
    if (fieldKey) {
      activeEditFieldKey = fieldKey;
      if (fieldEditIdleTimer) clearTimeout(fieldEditIdleTimer);
      fieldEditIdleTimer = setTimeout(() => { activeEditFieldKey = null; fieldEditIdleTimer = null; }, FIELD_EDIT_GROUP_IDLE_MS);
    } else {
      commitActiveFieldEdit();
    }
    if (isNewLogicalChange) {
      if (pendingAutoSaveChanges === 0 && !preBatchSnapshot) establishCleanBaseline();
      pendingAutoSaveChanges += 1;
      scheduleAutoSaveMaxWait();
    }
    updateSaveIndicators();
    updateCompletionIndicators();
    queueAutoSave();
  }

  function markStateDirty() {
    noteEdit(null);
  }

  // Use for text/number fields wired to the "input" event, so typing multiple
  // characters into the same cell (or deleting them) counts as ONE change,
  // not one per keystroke.
  function markFieldEditDirty(fieldKey) {
    noteEdit(fieldKey);
  }

  function queueAutoSave() {
    // A local recovery copy is kept on every change regardless of the change-count
    // buffer below — this is just a browser-side safety net and never overwrites
    // the live-synced copy, so it's safe to keep it fully up to date.
    persistLocalDraft();
    if (!isSignedIn()) return;
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(() => {
      autoSaveTimer = null;
      // Require a minimum number of accumulated logical edits before pushing an
      // automatic save to GitHub. This prevents a single accidental clear/deletion
      // of a score from being immediately and silently synced to the shared saved
      // copy. The AUTOSAVE_MAX_WAIT_MS ceiling (scheduled separately) still forces
      // a save if changes keep trickling in slower than this threshold.
      if (pendingAutoSaveChanges < AUTOSAVE_MIN_CHANGES) return;
      triggerAutoSaveNow();
    }, AUTOSAVE_DELAY);
  }

  function triggerAutoSaveNow() {
    commitActiveFieldEdit();
    if (!isSignedIn() || pendingAutoSaveChanges === 0) return;
    if (!isSyncConfigured()) {
      // Live sync isn't set up yet — the local recovery draft is the only store.
      // Still checkpoint a restorable version and close out this batch.
      finalizeSavedBatch();
      showSaveToast("Changes saved on this device. Finish FIREBASE_SETUP.md to sync across devices.", "info");
      return;
    }
    if (!isDataLoaded) {
      showSaveToast("Autosave is waiting for verified saved data to load.", "error");
      return;
    }
    if (isStale) {
      // Another device saved changes we haven't reconciled with yet — never
      // silently overwrite them. The local draft still protects this device's
      // edits; the teacher resolves the conflict in Settings.
      return;
    }
    saveToFirebase({ automatic: true });
  }

  // Called once a batch of changes has actually been persisted (cloud or
  // local-only): records the pre-batch state as a restorable version, resets
  // the pending-change counter, and re-establishes the clean baseline.
  function finalizeSavedBatch() {
    // Only checkpoint if there was actually a batch of changes to protect —
    // avoids piling up no-op "versions" every time Save Changes is clicked
    // with nothing new to save.
    if (preBatchSnapshot && pendingAutoSaveChanges > 0) pushVersionSnapshot(preBatchSnapshot);
    pendingAutoSaveChanges = 0;
    if (autoSaveMaxWaitTimer) { clearTimeout(autoSaveMaxWaitTimer); autoSaveMaxWaitTimer = null; }
    lastSavedAt = new Date();
    establishCleanBaseline();
    updateSaveIndicators();
  }

  function formatSavedAt(date) {
    if (!date) return "Not saved yet this session";
    const diffMs = Date.now() - date.getTime();
    if (diffMs < 45 * 1000) return "Last saved just now";
    const diffMin = Math.round(diffMs / 60000);
    if (diffMin < 60) return `Last saved ${diffMin} minute${diffMin === 1 ? "" : "s"} ago`;
    return `Last saved at ${date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  }

  // Updates the "N unsaved changes • Last saved …" indicator directly, without
  // a full re-render — a full render() while the teacher is mid-keystroke would
  // steal focus out of the input they're typing in.
  function updateSaveIndicators() {
    const meta = document.querySelector("#saveMeta");
    if (!meta) return;
    const pending = pendingAutoSaveChanges > 0 || stateRevision > lastSavedRevision && isSaving;
    if (!isSyncConfigured()) meta.textContent = "Cloud unavailable · recovery copy on this device only";
    else if (isStale) meta.textContent = "Cloud conflict · review in Settings before saving";
    else if (!isDataLoaded) meta.textContent = "Cloud save unverified · check your connection";
    else if (isSaving) meta.textContent = "Saving to cloud…";
    else if (pending) meta.textContent = `${pendingAutoSaveChanges} unsaved change${pendingAutoSaveChanges === 1 ? "" : "s"} · ${lastCloudSavedAt ? `last cloud save ${lastCloudSavedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "not yet saved to cloud this session"}`;
    else if (lastCloudSavedAt) meta.textContent = `All changes saved to cloud · ${lastCloudSavedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
    else meta.textContent = `Cloud copy current · verified ${lastCloudVerifiedAt ? lastCloudVerifiedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "this session"}`;
    meta.classList.toggle("has-unsaved", pending || isStale || !isDataLoaded);
  }

  function emptyRoster(size, wwLen = 10, ptLen = 8, qaLen = 3) {
    return Array.from({ length: size }, () => ({ name: "", ww: Array(wwLen).fill(""), pt: Array(ptLen).fill(""), qa: Array(qaLen).fill("") }));
  }

  function initialPeriod(section, calendarMode = "legacy") {
    return {
      name: calendarMode === "trimester" ? trimesterTermNames(section)[0] : section.group === "JHS" ? "1st Grading" : "1st Quarter, 1st Semester",
      ...(calendarMode === "trimester" ? { term: 1, quarter: 0, semester: 0 } : {}),
      wwDates: Array(10).fill(""),
      ptDates: Array(8).fill(""),
      qaDates: Array(3).fill(""),
      wwHps: Array(10).fill(""),
      ptHps: Array(8).fill(""),
      qaHps: Array(3).fill(""),
      activityMeta: { ww: Array.from({ length: 10 }, () => ({ title: "", competency: "", topic: "" })), pt: Array.from({ length: 8 }, () => ({ title: "", competency: "", topic: "" })), qa: Array.from({ length: 3 }, () => ({ title: "", competency: "", topic: "" })) },
      roster: emptyRoster(section.rosterSize || 50, 10, 8, 3),
      locked: false
    };
  }

  function createInitialState() {
    return {
      version: 4,
      photo: "",
      teacher: {
        name: "",
        title: "Mr.",
        age: "",
        specialization: "",
        level: "Secondary",
        bio: ""
      },
      registry: JSON.parse(JSON.stringify(DEFAULT_REGISTRY)),
      sections: Object.fromEntries(DEFAULT_REGISTRY.map((section) => [section.id, { periods: [initialPeriod(section)] }])),
      calendarMode: "legacy",
      trimesterModeSeen: false,
      registryTri: [],
      sectionsTri: {}
    };
  }

  function ensureSectionField(entry) {
    if (typeof entry.section !== "string") {
      const subj = String(entry.subject || "");
      const marker = subj.indexOf(" - ");
      if (marker !== -1) {
        entry.section = subj.slice(marker + 3).trim();
        entry.subject = subj.slice(0, marker).trim();
      } else {
        entry.section = "";
      }
    }
    if (typeof entry.archived !== "boolean") {
      entry.archived = false;
    }
    if (!Array.isArray(entry.weights) || entry.weights.length !== 3) {
      entry.weights = matchSubjectWeights(entry.subject);
    }
    if (!["school-transmutation", "zero-based"].includes(entry.gradingMode)) entry.gradingMode = "school-transmutation";
    return entry;
  }

  function normalizeRegistryAndSections(savedRegistry, savedSections, calendarMode) {
    const registry = Array.isArray(savedRegistry) && savedRegistry.length > 0
      ? JSON.parse(JSON.stringify(savedRegistry)) : [];
    const sections = {};
    registry.forEach(ensureSectionField);
    registry.forEach((section) => {
      const loaded = savedSections && savedSections[section.id];
      if (!loaded || !Array.isArray(loaded.periods) || !loaded.periods.length) {
        sections[section.id] = { periods: [initialPeriod(section, calendarMode)] };
        return;
      }
      sections[section.id] = { periods: loaded.periods.map((period, periodIndex) => {
        const activityLength = (kind, fallback) => {
          const rows = Array.isArray(period.roster) ? period.roster : [];
          const columns = [period[kind + "Dates"], period[kind + "Hps"], period.activityMeta?.[kind]].filter(Array.isArray);
          const scores = rows.reduce((length, learner) => Array.isArray(learner?.[kind]) ? Math.max(length, learner[kind].length) : length, 0);
          return columns.length || scores ? Math.max(scores, ...columns.map(column => column.length)) : fallback;
        };
        const wwLen = activityLength("ww", 10), ptLen = activityLength("pt", 8), qaLen = activityLength("qa", 3);

        return {
          name: typeof period.name === "string" && period.name.trim() ? period.name : initialPeriod(section, calendarMode).name,
          locked: period.locked === true,
          quarter: calendarMode === "trimester" ? (period.quarter || 0) : (period.quarter || (section.group === "SHS" ? periodIndex % 2 + 1 : periodIndex + 1)),
          semester: calendarMode === "trimester" ? (period.semester || 0) : (period.semester || (section.group === "SHS" ? Math.floor(periodIndex / 2) + 1 : 0)),
          ...(calendarMode === "trimester" ? { term: period.term || periodIndex + 1 } : {}),
          wwDates: fitArray(period.wwDates, wwLen),
          ptDates: fitArray(period.ptDates, ptLen),
          qaDates: fitArray(period.qaDates, qaLen),
          wwHps: fitArray(period.wwHps, wwLen),
          ptHps: fitArray(period.ptHps, ptLen),
          qaHps: fitArray(period.qaHps, qaLen),
          activityMeta: Object.fromEntries(["ww", "pt", "qa"].map((kind) => [kind, Array.from({ length: kind === "ww" ? wwLen : kind === "pt" ? ptLen : qaLen }, (_, index) => {
            const item = period.activityMeta?.[kind]?.[index];
            return { title: typeof item?.title === "string" ? item.title : "", competency: typeof item?.competency === "string" ? item.competency : "", topic: typeof item?.topic === "string" ? item.topic : "", role: typeof item?.role === "string" ? item.role : window.CSTRGrading.defaultRole(kind, index, section.gradingCategory || section.subject) };
          })])),
          roster: Array.from({ length: Array.isArray(period.roster) && period.roster.length ? period.roster.length : (section.rosterSize || 50) }, (_, index) => {
            const learner = Array.isArray(period.roster) ? period.roster[index] : null;
            return {
              name: learner && typeof learner.name === "string" ? learner.name : "",
              ...(typeof learner?.teacherRemarks === 'string' ? { teacherRemarks: learner.teacherRemarks } : {}),
              ww: fitArray(learner && learner.ww, wwLen),
              pt: fitArray(learner && learner.pt, ptLen),
              qa: fitArray(learner && learner.qa, qaLen),
              hpsOriginals: window.CSTRRecordTools.normalizeOrigins(learner, { ww: wwLen, pt: ptLen, qa: qaLen }),
              scoreAdjustments: window.CSTRRecordTools.normalizeAdjustments(learner, { ww: wwLen, pt: ptLen, qa: qaLen })
            };
          })
        };
      }) };
    });
    return { registry, sections };
  }

  function normalizeState(saved) {
    const base = createInitialState();
    if (!saved || typeof saved !== "object") return base;
    base.photo = typeof saved.photo === "string" && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(saved.photo) && saved.photo.length <= 2000000 ? saved.photo : "";
    base.teacher = saved.teacher && typeof saved.teacher === "object" ? saved.teacher : base.teacher;
    base.exportSignatories = saved.exportSignatories && typeof saved.exportSignatories === "object" ? cloneState(saved.exportSignatories) : {};
    base.bulkExportSettings = saved.bulkExportSettings && typeof saved.bulkExportSettings === "object" ? {...saved.bulkExportSettings} : {};
    base.calendarMode = saved.calendarMode === "trimester" ? "trimester" : "legacy";
    base.trimesterModeSeen = saved.trimesterModeSeen === true || saved.calendarMode === "trimester" || (Array.isArray(saved.registryTri) && saved.registryTri.length > 0);
    const legacy = normalizeRegistryAndSections(saved.registry, saved.sections, "legacy");
    base.registry = legacy.registry;
    base.sections = legacy.sections;
    const trimester = normalizeRegistryAndSections(saved.registryTri, saved.sectionsTri, "trimester");
    base.registryTri = trimester.registry;
    base.sectionsTri = trimester.sections;
    return base;
  }

  function fitArray(values, length) {
    return Array.from({ length }, (_, index) => Array.isArray(values) && values[index] !== undefined ? values[index] : "");
  }

  function activeRegistry() { return state.calendarMode === "trimester" ? state.registryTri : state.registry; }
  function activeSections() { return state.calendarMode === "trimester" ? state.sectionsTri : state.sections; }
  function trimesterTermNames(section) {
    return section.group === "SHS" && TRIMESTER_APPLIES_TO_SHS_SEPARATELY ? TRIMESTER_SHS_TERM_NAMES : TRIMESTER_TERM_NAMES;
  }

  function currentSection() { return activeRegistry().find((section) => section.id === activeSectionId) || activeRegistry()[0]; }

  // Resolves through currentSection()'s own fallback rather than indexing
  // activeSections()[activeSectionId] directly, and never throws. Whenever the
  // whole `state` object gets swapped out (loading from GitHub, restoring a
  // version, restoring a local draft) activeSectionId can briefly point at a
  // section that no longer exists in the new data — this must degrade to
  // "no current period" instead of crashing every render() in between.
  function currentPeriod() {
    const section = currentSection();
    const bucket = section && activeSections()[section.id];
    return bucket && Array.isArray(bucket.periods) ? bucket.periods[activePeriodIndex] : undefined;
  }

  // Rosters belong to each grading period individually, so adding/removing
  // learner rows only needs the CURRENT period unlocked. Grading weights and
  // subject are still section-wide, so those stay blocked while ANY period in
  // the section is locked.
  function sectionHasLockedPeriod(section) {
    const bucket = section && activeSections()[section.id];
    return !!(bucket && Array.isArray(bucket.periods) && bucket.periods.some((p) => p.locked));
  }

  // Call right after anything replaces `state` wholesale (data load, version
  // restore, local draft restore). If activeSectionId no longer matches a
  // section in the new registry, snap it back to a real section (or clear it
  // if there are none) and back out of the "record" view for that vanished
  // section instead of leaving the app pointed at data that doesn't exist.
  function ensureActiveSelectionValid() {
    const stillExists = activeRegistry().some((section) => section.id === activeSectionId);
    if (stillExists) return;
    const fallback = activeRegistry()[0];
    activeSectionId = fallback ? fallback.id : "";
    activeGroup = fallback ? fallback.group : activeGroup;
    activePeriodIndex = 0;
    if (currentView === "record") currentView = activeRegistry().length ? "chooser" : "home";
  }
  function escapeHtml(value) { return String(value).replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]); }
  function safeValue(value) { return escapeHtml(value === undefined || value === null ? "" : value); }
  function icon(name, className = "ui-icon") {
    const paths = {
      home: '<path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2h-5v-7h-4v7H5a2 2 0 0 1-2-2Z"/>',
      records: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H11v16H6.5A2.5 2.5 0 0 0 4 21.5Zm16 0A2.5 2.5 0 0 0 17.5 3H13v16h4.5a2.5 2.5 0 0 1 2.5 2.5Z"/>',
      save: '<path d="M5 3h12l2 2v16H5Z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/>',
      settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21h-4v-.1A1.7 1.7 0 0 0 8.6 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.2 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H2.4v-4h.1A1.7 1.7 0 0 0 4.2 8.6a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 8.6 4.2a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V2.4h4v.1A1.7 1.7 0 0 0 15 4.2a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 8.6a1.7 1.7 0 0 0 .6 1 1.7 1.7 0 0 0 1.1.4h.1v4h-.1a1.7 1.7 0 0 0-1.7 1Z"/>',
      logout: '<path d="M10 17l5-5-5-5M15 12H3"/><path d="M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5"/>',
      search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
      plus: '<path d="M12 5v14M5 12h14"/>',
      arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
      back: '<path d="M19 12H5M11 18l-6-6 6-6"/>',
      users: '<path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><path d="M20 8v6M23 11h-6"/>',
      classes: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h10M7 12h6M7 16h8"/>',
      lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
      unlock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 7.5-2"/>',
      archive: '<path d="M3 6h18v4H3zM5 10v10h14V10M9 14h6"/>',
      download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
      trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 15H6L5 6M10 11v6M14 11v6"/>',
      edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/>',
      chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
      calendar: '<circle cx="12" cy="12" r="9"/><path d="M12 3V21M3 12H21"/>',
      terms: '<circle cx="12" cy="12" r="9"/><path d="M12 3V12M12 12L19.79 16.5M12 12L4.21 16.5"/>',
      check: '<path d="m5 12 4 4L19 6"/>',
      alert: '<path d="M12 3 2 21h20Z"/><path d="M12 9v4M12 17h.01"/>',
      info: '<circle cx="12" cy="12" r="9"/><path d="M12 10.5v6M12 7.5h.01"/>',
      close: '<path d="m6 6 12 12M18 6 6 18"/>',
      chevron: '<path d="m6 9 6 6 6-6"/>',
      panel: '<rect x="3" y="3" width="18" height="18"/><path d="M9 3v18m5-13 4 4-4 4"/>',
      "rail-collapse": '<path d="M5 4v16m4-8h11m-7-4-4 4 4 4"/>',
      "rail-expand": '<path d="M5 4v16m4-8h11m-4-4 4 4-4 4"/>',
      print: '<path d="M6 8V3h12v5M6 17H3V8h18v9h-3M6 14h12v7H6zM17 11h.01"/>',
      eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>',
      more: '<circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/>'
    };
    return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.records}</svg>`;
  }

  function button(label, action, className = "button", extra = "") { return `<button type="button" class="${className}" data-action="${action}" ${extra}>${label}</button>`; }

  // Custom/Other subject grading weights — lets a teacher set their own
  // WW / PT / QA split for a subject that isn't one of the DepEd presets.
  // The standard ST1/ST2/Term Exam split remains available with custom weights.
  function attachCustomWeightLiveTotal(modal, ids, noteId) {
    const inputs = ids.map((id) => modal.querySelector(`#${id}`)).filter(Boolean);
    const note = modal.querySelector(`#${noteId}`);
    if (!note || inputs.length !== 3) return;
    const refresh = () => {
      const total = inputs.reduce((sum, input) => sum + (Number(input.value) || 0), 0);
      const rounded = window.CSTRGrading.roundHalfUp(total, 8);
      const balanced = Boolean(readCustomWeightInputs(modal, ids));
      note.textContent = balanced
        ? `Total: ${rounded}% ✓ (WW ${Number(inputs[0].value) || 0}% · PT ${Number(inputs[1].value) || 0}% · QA ${Number(inputs[2].value) || 0}%)`
        : `Total: ${rounded}% — WW + PT + QA must add up to exactly 100%.`;
      note.classList.toggle("error", !balanced);
      note.classList.toggle("is-valid", balanced);
    };
    inputs.forEach((input) => input.addEventListener("input", refresh));
    refresh();
  }

  // Reads and validates the three custom-weight inputs. Returns null (and
  // never a partially-valid array) when any value is missing, negative, or
  // the three don't sum to 100 within floating-point tolerance.
  function readCustomWeightInputs(modal, ids) {
    const weights = ids.map((id) => window.CSTRGrading.numberOrNull(modal.querySelector(`#${id}`)?.value));
    return window.CSTRGrading.gradingIssue({ weights }) ? null : weights;
  }

  function dashboardMetrics() {
    const activeClasses = activeRegistry().filter((section) => !section.archived);
    const archivedSections = activeRegistry().filter((section) => section.archived);
    const sectionRecords = activeSections();
    let learners = 0;
    let totalPeriods = 0;
    let lockedPeriods = 0;
    activeClasses.forEach((section) => {
      const periods = sectionRecords[section.id] && Array.isArray(sectionRecords[section.id].periods) ? sectionRecords[section.id].periods : [];
      totalPeriods += periods.length;
      lockedPeriods += periods.filter((period) => recordCompletion(period).complete).length;
      learners += computeLearnerNumbering(currentRosterOf(periods)).totalLearners;
    });
    const completion = totalPeriods ? Math.round((lockedPeriods / totalPeriods) * 100) : 0;
    return { activeSections: activeClasses, archivedSections, learners, totalPeriods, lockedPeriods, completion };
  }

  function themeColorHex(name) {
    const colors = { purple: "#6a1b9a", green: "#1b5e20", blue: "#0d47a1", red: "#c62828", charcoal: "#263238", "baby-blue": "#0277bd", "deep-red": "#880e4f", black: "#111827", brown: "#4e342e", orange: "#d13f14", pink: "#ad1457", gray: "#374151", yellow: "#b45309" };
    return colors[name] || colors.blue;
  }

  function themeColorInk(name) {
    return "#ffffff";
  }

  // Fixed bright inks for descriptors on the report's navy header, including PNG exports.
  function descriptorReportColor(descriptor) {
    return ({Advancing:'#85d7a0',Benchmarking:'#9cc9ff',Connecting:'#80d7df',Developing:'#ffd080',Emerging:'#ffa5ad'})[descriptor] || '#ffffff';
  }

  function renderDescriptorBadge(descriptor) {
    if (!descriptor || descriptor === "—") return `<span class="descriptor-empty">—</span>`;
    const clsMap = {
      "Advancing": "desc-advancing",
      "Benchmarking": "desc-benchmarking",
      "Connecting": "desc-connecting",
      "Developing": "desc-developing",
      "Emerging": "desc-emerging"
    };
    const cls = clsMap[descriptor] || "";
    return `<span class="descriptor-badge ${cls}">${escapeHtml(descriptor)}</span>`;
  }

  function renderSheetGradeStatus(learner, result) {
    if (!learner.name?.trim() || getRowCategory(learner)) return renderDescriptorBadge("—");
    if (!Number.isFinite(result.initial.transmuted)) return '<small class="sheet-grade-state">Check inputs</small>';
    const pending = ["ww", "pt", "qa"].some(kind => result[kind].missing > 0);
    return renderDescriptorBadge(result.initial.descriptor) + (pending ? '<small class="sheet-grade-state">Pending</small>' : "");
  }

  function getLearnerCategory(name) {
    return window.CSTRRecordTools.getLearnerCategory(name);
  }

  function getRowCategory(learner) { return window.CSTRRecordTools.getRowCategory(learner); }

  // Keep divider rows out of the record tools, including when their labels
  // contain additional words (for example, "Grade 8 Boys").
  function recordablePeriod(period) {
    if (!period || !Array.isArray(period.roster)) return period;
    return { ...period, roster: period.roster.filter((learner) => !getRowCategory(learner)) };
  }

  function recordCompletion(period) {
    const section = activeRegistry().find(item => activeSections()[item.id]?.periods?.includes(period)) || currentSection();
    const learners = (period?.roster || []).filter(item=>String(item.name||"").trim()&&!getRowCategory(item));
    const status = window.CSTRRecordTools.completion(recordablePeriod(period),section?.weights);
    status.complete = status.complete && learners.every(learner=>isLearnerAssessmentComplete(learner,period,section));
    return status;
  }

  function adjustRecordHps(period, kind, index, previous, next) {
    return window.CSTRRecordTools.adjustHps(recordablePeriod(period), kind, index, previous, next);
  }

  function sectionNameShade(accent) {
    return { background: "var(--section-surface)", color: themeColorHex(accent) };
  }

  function themeControl() {
    const dark = document.documentElement.dataset.theme === "dark";
    return `<button type="button" class="theme-toggle" role="switch" data-toggle-theme aria-checked="${dark}"
      aria-label="Dark mode" title="Switch to ${dark ? "light" : "dark"} mode">
      <span class="theme-track" aria-hidden="true"><span class="theme-orb">
        <svg class="theme-day-glyph" viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-width="1.6">
          <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19m0-14-1.4 1.4M6.4 17.6 5 19" stroke="#fff6b0"/>
          <circle cx="12" cy="12" r="4.5" fill="#fff5b0" stroke="#ffe064"/><circle cx="10.8" cy="10.7" r="1.35" fill="#fffbe4"/>
        </svg>
        <svg class="theme-night-glyph" viewBox="0 0 24 24">
          <path d="M19.8 15.5A8.2 8.2 0 0 1 8.7 4.1a8.3 8.3 0 1 0 11.1 11.4Z" fill="#eef4ff" stroke="#b5c9ea"/>
          <circle cx="8.3" cy="13.3" r="1.4" fill="#b6c8e1"/><circle cx="11.2" cy="17.3" r=".9" fill="#b6c8e1"/>
          <path d="M16.7 4.5v5m-2.5-2.5h5" stroke="#d9e8ff" stroke-linecap="round"/>
        </svg>
      </span></span>
    </button>`;
  }

  function computeLearnerNumbering(roster) {
    let count = 0;
    const numbering = roster.map((learner) => {
      const name = (learner.name || "").trim();
      if (!name) return ""; 
      if (getRowCategory(learner)) return "";
      count += 1;
      return count;
    });
    return { numbering, totalLearners: count };
  }

  // Rosters are per grading period, so a class's current headcount comes from
  // the latest period that actually lists learners (someone who left earlier no
  // longer counts). Falls back to the first period for a brand-new class.
  function currentRosterOf(periods) {
    for (let i = periods.length - 1; i >= 0; i -= 1) {
      const roster = periods[i] && periods[i].roster;
      if (Array.isArray(roster) && computeLearnerNumbering(roster).totalLearners > 0) return roster;
    }
    return periods[0] && Array.isArray(periods[0].roster) ? periods[0].roster : [];
  }

  function updateAllNumberingAndCounts() {
    const period = currentPeriod();
    if (!period || !period.roster) return;
    const { numbering, totalLearners } = computeLearnerNumbering(period.roster);
    document.querySelectorAll("tr[data-learner-row]").forEach((row, idx) => {
      const numCell = row.querySelector(".number-cell");
      if (numCell) numCell.textContent = numbering[idx] !== undefined ? numbering[idx] : "";
    });
    const countBadge = document.querySelector("#liveLearnerCount");
    if (countBadge) countBadge.textContent = `${totalLearners} Learner${totalLearners === 1 ? "" : "s"}`;
  }

  // Fit the working sheet to its contents without changing stored values.
  let sheetTextCanvas;
  function sheetTextWidth(input, fonts) {
    const context = (sheetTextCanvas ||= document.createElement("canvas")).getContext("2d");
    const kind = input.dataset.nameRow !== undefined
      ? input.closest('.row-category') ? "category-name" : "name"
      : input.dataset.date ? "date" : input.dataset.hps ? "hps" : "score";
    if (!fonts.has(kind)) {
      const style = getComputedStyle(input);
      fonts.set(kind, `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`);
    }
    context.font = fonts.get(kind);
    return Math.ceil(context.measureText(input.value || input.placeholder || "").width);
  }
  function adjustNameColumnWidth() {
    const table = document.querySelector(".table-wrap:not([hidden]) .record-table");
    if (!table) return;
    const fonts = new Map();
    const inputs = [...table.querySelectorAll("textarea[data-name-row]")];
    const mobile = matchMedia("(max-width: 760px)").matches;
    const minimum = mobile ? 144 : 164;
    let width = minimum;
    const controlsWidth = (table.querySelector('.row-delete-btn')?.offsetWidth || 0) + 28;
    inputs.forEach(input => { width = Math.max(width, sheetTextWidth(input, fonts) + controlsWidth); });
    const maximum = Math.max(minimum, Math.floor(table.parentElement.clientWidth * (mobile ? .6 : .45)));
    width = Math.min(width, maximum);
    adjustEntryColumnWidths(table, fonts);
    const nameWidth = `${width}px`;
    if (table.style.getPropertyValue("--name-col-width") !== nameWidth) table.style.setProperty("--name-col-width", nameWidth);
    if (!window.CSS?.supports('field-sizing', 'content')) inputs.forEach(sizeActivityTextarea);
  }
  function adjustEntryColumnWidths(table, fonts) {
    const columns = new Map();
    table.querySelectorAll("input[data-date],input[data-hps],input[data-score]").forEach(input => {
      const kind = input.dataset.date || input.dataset.hps || input.dataset.score;
      const key = `${kind}:${input.dataset.index}`;
      if (!columns.has(key)) columns.set(key, {width:44, inputs:[]});
      const column = columns.get(key);
      // Extra room covers padding, caret, borders and native number controls.
      column.width = Math.max(column.width, sheetTextWidth(input, fonts) + (input.type === "number" ? 24 : 14));
      column.inputs.push(input);
    });
    columns.forEach(column => column.inputs.forEach(input => {
      const width = `${column.width}px`;
      if (input.style.getPropertyValue("--entry-width") !== width) input.style.setProperty("--entry-width", width);
    }));
  }
  let sheetFitFrame = 0;
  function scheduleSheetFit() {
    cancelAnimationFrame(sheetFitFrame);
    sheetFitFrame = requestAnimationFrame(adjustNameColumnWidth);
  }
  window.addEventListener('resize', scheduleSheetFit, { passive: true });
  document.fonts?.ready.then(scheduleSheetFit);
  app.addEventListener("input", event => {
    if (event.target.closest(".record-table")) scheduleSheetFit();
  });
  app.addEventListener("paste", scheduleSheetFit);
  window.addEventListener("resize", scheduleSheetFit);

  function sanitizeScoreValue(raw) {
    if (raw === "" || raw === null || raw === undefined) return "";
    const trimmed = String(raw).trim();
    const upper = trimmed.toUpperCase();
    if (upper === "A" || upper === "E" || upper === "L" || upper === "M") return upper;
    // Preserve invalid input for correction; never turn a negative, fraction or
    // exponent into a different score by deleting meaningful characters.
    return trimmed;
  }

  const scoreIssueMessage = (value, hps) => ({
    invalidScores: "Enter a nonnegative decimal (up to 15 significant digits) or A, M, E, L.",
    missingHps: "Set a positive highest possible score for this activity.",
    aboveHps: "This score exceeds the highest possible score."
  })[scoreIssue(value, hps)] || "";

  const invalidMaximum = value => String(value ?? "").trim() !== "" && !(window.CSTRGrading.numberOrNull(value) > 0);
  const hpsInputState = value => `aria-invalid="${invalidMaximum(value)}" class="${invalidMaximum(value) ? "invalid" : ""}"`;

  // Scores remain text while a teacher is typing so partial decimals stay
  // usable. This only drives integrity feedback; grading formulas stay intact.
  function getPeriodInputIntegrity(period, details, exportSection) {
    const issues = { invalidHps: 0, invalidScores: 0, aboveHps: 0, missingHps: 0, invalidGroups: 0, pending: 0, unnamed: 0, unconfigured: 0 };
    if (!period) return issues;
    const section = exportSection || activeRegistry().find(item => activeSections()[item.id]?.periods?.includes(period)) || currentSection();
    const hasEntry = value => String(value ?? '').trim() !== '';
    const add = (type, kind, index, row, group) => {
      issues[type]++;
      const examples = details?.[type];
      if (examples && examples.length < 12) examples.push({ kind, index, row, group });
    };
    const learners = (period.roster || []).flatMap((learner, row) => getRowCategory(learner) ? [] : [{ learner, row }]);
    for (const { learner, row } of learners) {
      if (!hasEntry(learner.name) && ['ww', 'pt', 'qa'].some(kind => learner[kind]?.some(hasEntry))) {
        add('unnamed', undefined, undefined, row);
      }
    }
    ["ww", "pt", "qa"].forEach((kind, componentIndex) => {
      if (section?.weights[componentIndex] === 0) return;
      const hpsValues = period[`${kind}Hps`] || [];
      const maxima = hpsValues.map(window.CSTRGrading.numberOrNull);
      if (!maxima.some(value => value > 0)) add('unconfigured', kind);
      const options = window.CSTRGrading.componentOptions(section,period,kind);
      if (options.groups && maxima.some(value => value > 0)) {
        maxima.forEach((value, index) => {
          if (value > 0 && !options.groups.some(group => group.id === options.roles[index])) add('invalidGroups', kind, index);
        });
        options.groups.forEach(group => {
          if (!maxima.some((value, index) => value > 0 && options.roles[index] === group.id)) add('invalidGroups', kind, undefined, undefined, group.id);
        });
      }
      hpsValues.forEach((value, index) => {
        if (hasEntry(value) && !(maxima[index] > 0)) add('invalidHps', kind, index);
      });
      learners.forEach(({ learner, row }) => {
        (learner[kind] || []).forEach((value, index) => {
          const hps = maxima[index];
          if (!hasEntry(value)) {
            if (hps > 0 && hasEntry(learner.name)) add('pending', kind, index, row);
            return;
          }
          const issue = scoreIssue(value, hpsValues[index]);
          if (issue) add(issue, kind, index, row);
        });
      });
    });
    return issues;
  }

  function hasPeriodInputIssues(issues) {
    return issues.invalidHps > 0 || issues.invalidScores > 0 || issues.aboveHps > 0 || issues.missingHps > 0 || issues.invalidGroups > 0 || issues.unnamed > 0;
  }

  const tommyIssueLabels = {
    invalidHps: ['Invalid maximum scores', 'Enter a positive highest possible score (HPS).'],
    invalidScores: ['Invalid score entries', 'Use a valid number or a supported attendance code.'],
    aboveHps: ['Scores above the maximum', 'Compare the score with the highest possible score.'],
    missingHps: ['Marks without a valid maximum', 'Set a positive HPS for this activity.'],
    invalidGroups: ['Assessment setup issues', 'Check the assessment group or competency domain in the activity register.'],
    unnamed: ['Scored rows without a learner name', 'Enter or confirm the learner’s name.'],
    unconfigured: ['Components without a positive maximum', 'Set an HPS for the required assessment component.'],
    pending: ['Blank scores for named learners', 'Enter the result when available or confirm the correct attendance code.']
  };

  function tommyIssueDetails() {
    return Object.fromEntries(Object.keys(tommyIssueLabels).map(type => [type, []]));
  }

  function renderTommySheetCheck() {
    return `<details class="tommy-helper tommy-sheet-helper" id="tommy-sheet-check">
      <summary>${tommyRobot()}<span class="action-label">Check this grade sheet with AI Tommy</span><small data-tommy-count></small></summary>
      <div class="tommy-helper-body" data-tommy-issues data-preserve-children></div>
    </details>`;
  }

  const tommyIssueMarkup = new WeakMap();

  function updateTommySheetCheck(check, period, issues, details, gradingIssue) {
    const count = Object.keys(tommyIssueLabels).reduce((total, type) => total + issues[type], Number(Boolean(gradingIssue)));
    const badge = check.querySelector('[data-tommy-count]');
    const label = count ? `${count} to review` : 'No flags';
    if (badge.textContent !== label) badge.textContent = label;
    if (!details) return;
    const body = check.querySelector('[data-tommy-issues]');
    const groups = Object.entries(tommyIssueLabels).filter(([type]) => issues[type]).map(([type, [title, help]]) => {
      const list = details[type].map(({ kind, index, row, group }) => {
        const student = row === undefined ? '' : `${period.roster[row].name.trim() || 'Unnamed learner'} (row ${row + 1})`;
        const activity = kind ? `${kind.toUpperCase()}${index === undefined ? '' : ` ${index + 1}`}` : '';
        const target = [student, activity, group?.toUpperCase()].filter(Boolean).join(' · ');
        const field = type === 'unnamed' ? `[data-name-row="${row}"]`
          : type === 'invalidHps' || type === 'missingHps' ? `input[data-hps="${kind}"][data-index="${index}"]`
          : row !== undefined ? `input[data-score="${kind}"][data-index="${index}"][data-row="${row}"]` : '';
        return `<li>${field && !period.locked
          ? `<button type="button" class="tommy-find-field" data-action="tommy-find-field" data-field="${escapeHtml(field)}"><span class="action-label">${escapeHtml(target)}</span></button>`
          : escapeHtml(target)}</li>`;
      });
      return `<section><h4>${issues[type]} · ${title}</h4><p>${help}</p><ul>${list.join('')}</ul>
        ${issues[type] > list.length ? `<p>Showing the first ${list.length} of ${issues[type]}.</p>` : ''}</section>`;
    });
    const html = `<p>Checking ${escapeHtml(period.name)}. Tommy flags entries for your review.</p>
      ${gradingIssue ? `<p><strong>Class grading settings</strong> · ${escapeHtml(gradingIssue)}</p>` : ''}
      ${groups.length ? `<div class="tommy-issue-grid">${groups.join('')}</div>` : gradingIssue ? '' : '<p>All clear for the checks I ran.</p>'}`;
    if (tommyIssueMarkup.get(body) !== html) {
      body.innerHTML = html;
      tommyIssueMarkup.set(body, html);
    }
  }

  function periodInputIssueMessage(issues) {
    const parts = [];
    if (issues.invalidHps) parts.push(`${issues.invalidHps} invalid HPS value${issues.invalidHps === 1 ? "" : "s"}`);
    if (issues.invalidScores) parts.push(`${issues.invalidScores} invalid score${issues.invalidScores === 1 ? "" : "s"}`);
    if (issues.missingHps) parts.push(`${issues.missingHps} mark(s) without a positive HPS`);
    if (issues.invalidGroups) parts.push(`${issues.invalidGroups} assessment group/domain assignment(s) or HPS total(s) missing`);
    if (issues.aboveHps) parts.push(`${issues.aboveHps} score${issues.aboveHps === 1 ? "" : "s"} above HPS`);
    if (issues.unnamed) parts.push(`${issues.unnamed} scored row(s) without a learner name`);
    return parts.join(", ");
  }

  function updateSiteBackground() {
    const bg = document.querySelector("#siteBg");
    if (!bg) return;
    const isLoggedIn = sessionStorage.getItem("cstr-class-record-login") === "true";
    bg.className = isLoggedIn ? "bg-sheets" : "bg-login";
  }

  // Authorization is an expiring server-issued ticket; sessionStorage flags
  // and client-side hashes are never accepted as security evidence.
  function render() {
    const focusedGreeting = document.activeElement?.closest('#tommy-welcome > summary')?.parentElement.dataset.tommyView;
    updateSiteBackground();
    ensureActiveSelectionValid();
    const scrollLeft = currentView === "record" ? rememberTableScroll() : null;
    const signedIn = isSignedIn();
    const screen = signedIn ? currentView : "welcome";
    const changedScreen = screen !== lastRenderedScreen;
    if (!signedIn) document.querySelector('.modal-backdrop:has(.search-result-modal)')?.remove();
    const recordKey = signedIn && currentView === "record" ? activeSectionId : "";
    const existing = app.querySelector(".app-layout");
    if (existing && signedIn && recordKey && recordKey === lastRenderedRecord) {
      const template = document.createElement("template");
      template.innerHTML = renderApp();
      window.CSTRStableDOM.patch(existing, template.content.querySelector(".app-layout"));
    } else {
      app.innerHTML = signedIn ? renderApp() : renderLogin();
      const greeting = app.querySelector('#tommy-welcome');
      if (focusedGreeting && greeting?.dataset.tommyView === focusedGreeting) {
        greeting.querySelector('summary').focus({ preventScroll: true });
      }
    }
    lastRenderedRecord = recordKey;
    if (changedScreen && allowsMotion()) {
      if (screen === "welcome") app.querySelector(".login-screen")?.classList.add("welcome-arriving");
      else animatePanel(app.querySelector(".app-shell :is(.dashboard-hero,.record-chooser .section-heading,.class-header-card)"));
    }
    welcomeReveal?.disconnect();
    if (!signedIn) observeWelcomeProject();
    lastRenderedScreen = screen;
    if (sessionStorage.getItem("cstr-class-record-login") === "true") {
      syncSaveControl();
      updateSaveIndicators();
      scheduleSheetFit();
      updateAllNumberingAndCounts();
    }
    updateCompletionIndicators();
    refreshMobileEntry();
    sizeActivityTextareas();
    sizeSheetWorkspace();
    requestAnimationFrame(fitSectionName);
    restoreTableScroll(scrollLeft);
    activityRegisterGrid?.refresh();
  }

  function animatePanel(element, distance = 6) {
    if (!allowsMotion() || !element?.animate) return;
    element.getAnimations().filter(animation => animation.id === "cstr-panel").forEach(animation => animation.cancel());
    const animation = element.animate(
      [{ opacity: .76, translate: `0 ${distance}px` }, { opacity: 1, translate: "none" }],
      { duration: 180, easing: motionEase }
    );
    animation.id = "cstr-panel";
  }

  function observeWelcomeProject() {
    if (!window.IntersectionObserver || !allowsMotion()) return;
    welcomeReveal = new IntersectionObserver((entries, observer) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        if (allowsMotion()) entry.target.classList.add("welcome-revealed");
      }
    }, { threshold: .12 });
    app.querySelectorAll(".project-about :is(h2,h3,.project-subtitle,.project-preview img)").forEach(element => welcomeReveal.observe(element));
  }

  const sidebarLabel = () => sidebarCollapsed ? "Expand navigation" : "Collapse navigation";

  function updateSidebarControl() {
    const toggle = app.querySelector('[data-action="toggle-sidebar"]');
    if (!toggle) return;
    toggle.setAttribute("aria-expanded", String(!sidebarCollapsed));
    toggle.setAttribute("aria-label", sidebarLabel());
    toggle.title = sidebarLabel();
    toggle.innerHTML = icon(sidebarCollapsed ? "rail-expand" : "rail-collapse");
  }

  function setSidebarCollapsed(collapsed, animate = false) {
    const layout = app.querySelector(".app-layout");
    const sidebar = layout?.querySelector(".app-sidebar");
    const move = animate && collapsed !== sidebarCollapsed && sidebar?.animate && innerWidth > 1000 && allowsMotion();
    const before = move ? sidebar.getBoundingClientRect() : null;
    sidebarMotion?.cancel();
    sidebarEdge?.remove();
    sidebarEdge = null;
    sidebarCollapsed = collapsed;
    layout?.classList.toggle("sidebar-collapsed", collapsed);
    updateSidebarControl();
    if (!before?.width) return;

    const after = sidebar.getBoundingClientRect();
    const change = Math.abs(after.width - before.width);
    if (change < 1) return;
    const timing = { duration: 220, easing: motionEase };
    if (!collapsed) {
      sidebarMotion = sidebar.animate([{ clipPath: `inset(0 ${change}px 0 0)` }, { clipPath: "inset(0)" }], timing);
      return;
    }
    const edge = document.createElement("div");
    edge.className = "sidebar-motion-edge";
    edge.setAttribute("aria-hidden", "true");
    Object.assign(edge.style, { top: `${before.top}px`, left: `${after.right}px`, width: `${change}px`, height: `${before.height}px` });
    sidebarEdge = edge;
    app.append(edge);
    sidebarMotion = edge.animate([{ scale: "1 1" }, { scale: "0 1" }], timing);
    sidebarMotion.onfinish = () => edge.remove();
  }

  function fitSectionName() {
    const name = document.querySelector(".class-name");
    if (!name) return;
    const available = name.clientWidth;
    if (!available) return;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    const style = getComputedStyle(name);
    const weight = style.fontWeight || "700";
    const family = style.fontFamily || "sans-serif";
    let low = 12, high = matchMedia("(max-width: 760px)").matches ? 24 : 30;
    while (high - low > 0.5) {
      const size = (low + high) / 2;
      context.font = `${weight} ${size}px ${family}`;
      if (context.measureText(name.textContent).width <= available - 4) low = size;
      else high = size;
    }
    name.style.fontSize = `${Math.floor(low)}px`;
  }

  function sizeActivityTextarea(input) {
    input.style.height = 'auto';
    input.style.height = `${Math.max(44, input.scrollHeight + 2)}px`;
  }
  function sizeActivityTextareas() {
    const inputs = [...document.querySelectorAll('.record-section textarea[data-activity-field]')];
    inputs.forEach(input => { input.style.height = 'auto'; });
    const heights = inputs.map(input => Math.max(44, input.scrollHeight + 2));
    inputs.forEach((input, index) => { input.style.height = `${heights[index]}px`; });
  }
  window.addEventListener('resize', sizeActivityTextareas, { passive: true });

  function renderLogin() {
    const recovering = loginPanel === "legacy";
    const panelBody = recovering ? renderLegacyClaimPanel() : renderSignInPanel();

    return `<header class="welcome-nav"><div class="welcome-brand"><img src="ASSETS/logo-compact.png" alt=""><span class="welcome-brand-copy"><strong>CST-R Class Record</strong><small>Colegio de Sto. Tomás–Recoletos · Unofficial</small></span></div><div class="welcome-tools">${themeControl()}<button type="button" class="welcome-policy" data-open-policies aria-label="Privacy and terms">${icon("lock")}<span>Privacy &amp; terms</span></button></div></header><section class="login-screen${window.CSTRMobile?.native ? " login-native" : ""}">
      <div class="welcome-story"><div class="welcome-story-copy"><h2>Your digital<br>class record</h2><p>Record scores, trace each grade, and prepare learner reports with AI Tommy.</p></div>
        <figure class="welcome-campus">
          <div class="welcome-stage">
            <div class="welcome-plane campus-window"><img src="ASSETS/campus.webp" width="1400" height="788" fetchpriority="high" decoding="async" alt="Colegio de Sto. Tomás – Recoletos campus"></div>
            <div class="welcome-plane welcome-specimen" data-ui>
              <div class="specimen-heading"><span>Sample grade sheet</span><strong>Science · Quarter 1</strong></div>
              <dl><div><dt>Written Work</dt><dd>18.40</dd></div><div><dt>Performance Tasks</dt><dd>44.00</dd></div><div><dt>Examinations</dt><dd>27.30</dd></div></dl>
              <div class="specimen-grade"><span>Initial <b>89.70</b></span><span>Reported <strong>91</strong></span></div>
            </div>
          </div>
          <figcaption><span>Colegio de Sto. Tomás – Recoletos</span><span>Faculty workspace</span></figcaption>
        </figure>
      </div>
      <div class="login-card">
        <h1>${recovering ? "Recover existing records" : "Welcome back"}</h1>
        ${recovering ? "" : '<p class="signin-context">Sign in with your approved teacher account.</p>'}

        ${panelBody}
        ${recovering ? '<p class="login-alternative"><a href="#" class="legacy-toggle-link" data-action="show-signin">Back to sign in</a></p>' : ''}

        <p id="loginError" class="login-error" role="alert"></p>
        <p id="loginSuccess" class="login-success" role="status" style="display: none;"></p>
      </div>
      <article class="project-about" aria-labelledby="projectTitle">
        <h2 id="projectTitle">Inside the class record</h2>
        <p class="project-subtitle">An unofficial digital class record for the faculty of Colegio de Sto. Tomás – Recoletos, Incorporated.</p>
        <figure class="project-preview project-preview-sheet">
          <img src="ASSETS/sample-grade-sheet.webp" width="1000" height="503" loading="lazy" decoding="async" alt="Full grade sheet showing Written Work and Performance Task scores and their weighted totals">
          <figcaption>Full grade sheet · Sample data</figcaption>
        </figure>
        <figure class="project-preview project-preview-phone">
          <img src="ASSETS/sample-assessment.webp" width="376" height="560" loading="lazy" decoding="async" alt="Phone assessment view with individual score fields and reported grades">
          <figcaption>One assessment · Sample data</figcaption>
        </figure>
        <section>
          <h3>Record assessments</h3>
          <p>Organize Junior and Senior High School classes by subject, section, and grading period. Add assessment dates, activities, topics, and highest possible scores. Enter scores in the full class sheet, by assessment, or by learner.</p>
        </section>
        <section>
          <h3>Check how grades add up</h3>
          <p>The record calculates grades from scores and class weights for Written Work, Performance Tasks, and Examinations. Component totals and weighted scores let you trace each result back to the assessments. A pending score is shown separately from a recorded zero.</p>
        </section>
        <section>
          <h3>Meet AI Tommy</h3>
          <p>Tommy checks the current grade sheet for blank scores, invalid entries, scores above the maximum, and setup issues. In Student Lookup, he uses the learner’s recorded results to show strengths, areas to improve, and next steps.</p>
          <p>On supported desktop Chrome, Tommy can draft feedback using the browser’s on-device AI, with no monthly AI fee. Teachers can review the draft and choose to include it in the learner’s PNG. Grade-sheet checks and score-based assessments also work on Android and in browsers without that model.</p>
        </section>
        <section>
          <h3>Prepare records for review</h3>
          <p>Export class records to Excel and prepare grade sheets in PDF or Word. Save an individual learner’s grade report and performance analysis as a PNG. Check names, scores, and incomplete requirements before sharing or submitting a report.</p>
        </section>
        <section>
          <h3>Save and resume anywhere</h3>
          <p>Use your developer-approved teacher account on the website or Android app. Check that your cloud save succeeded before switching devices. Recovery checkpoints and encrypted backup files give you ways to restore earlier work.</p>
          <p><button type="button" class="login-install-link" data-open-install aria-haspopup="dialog">${window.CSTRMobile?.native ? 'App updates' : 'Get the Android app'}</button></p>
          <p>On shared devices, sign out when finished. Use Privacy &amp; terms for details on access, recovery, and handling learner data.</p>
        </section>
        <section class="project-standout">
          <h3>DepEd grading alignment</h3>
          <p>CST-R uses the Quarterly / Semestral workspace for official recording. Trimester and Zero-based are separate options. Subject presets show the applicable component weights, including categories that use only a term exam or have no exam component.</p>
          <p>DepEd Order No. 015, s. 2026 encourages private schools to adopt the guidelines. Changes to those guidelines require approval from the appropriate DepEd regional office. Use CST-R’s approved settings for your grade level, subject, and school year, and verify outputs before submitting.</p>
          <p><a href="https://www.deped.gov.ph/wp-content/uploads/DO_s2026_015r.pdf" target="_blank" rel="noopener noreferrer">Read DepEd Order No. 015, s. 2026 (PDF)</a></p>
        </section>
        <p class="project-subtitle">Developed as a faculty initiative by Sir Ramelito &quot;Johnmil&quot; Jr. C. Sanchez, LPT, a Science and Research educator.</p>
      </article>
    </section>`;
  }

  function renderSignInPanel() {
    const native = window.CSTRMobile?.native;
    return `<form id="signinForm" class="legacy-login-box">
        <label class="field-label" style="text-align: left; margin: 10px 0 6px;">Email
          <input id="signinEmail" type="email" autocomplete="username" placeholder="you@example.com" required>
        </label>
        <label class="field-label" style="text-align: left; margin: 10px 0 6px;">Password
          <input id="signinPassword" type="password" autocomplete="current-password" placeholder="Your password" required>
        </label>
        <button type="submit" class="button button-primary" data-action="email-signin" style="width: 100%; margin-top: 6px;">Sign In</button>
      </form>
      <p style="text-align: center; margin-top: 8px;"><a href="#" class="legacy-toggle-link" data-action="forgot-password">Forgot password?</a></p>

      ${native ? `<p class="native-signin-note">Use your approved email and password. If you use Google, add a password in website Settings first, then return here.</p><button type="button" class="button button-secondary" data-action="open-web-workspace">Open website sign-in</button>` : `<div class="login-divider"><span>OR</span></div>
      <div class="login-cta-group">
        <button type="button" class="button-google" data-action="google-login" aria-haspopup="dialog">
          <svg class="google-icon" viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">
            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
            <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.79l7.97-6.2z"/>
            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
          </svg>
          <span>Continue with Google</span>
        </button>
      </div>`}

      <nav class="login-support" aria-label="Account help">
        <a href="mailto:${window.CSTRRegistration.email}" class="legacy-toggle-link" data-action="request-teacher-access" aria-haspopup="dialog">Request a teacher account</a>
        <a href="#" class="legacy-toggle-link" data-action="show-legacy-claim">Recover existing records</a>
      </nav>`;
  }

  function renderLegacyClaimPanel() {
    return `<p>Sign in with your existing approved account. If your records are missing, contact the developer to verify ownership and reconnect your workspace.</p><p><a href="mailto:SANCHEZRAMIL2202@GMAIL.COM?subject=Class%20record%20recovery">SANCHEZRAMIL2202@GMAIL.COM</a></p><p>Send your sign-in email and a brief description. Never email passwords, account codes, learner lists, or grade files.</p>`;
  }

  function showSignInPanel() { loginPanel = "signin"; render(); }
  function showLegacyClaimPanel() { loginPanel = "legacy"; render(); }

  // Turns a raw Firebase/JS error into user-facing text. Specifically catches
  // the case where the Firebase scripts themselves failed to load (flaky
  // connection, ad-blocker, etc.) — window.CSTRSync's fallback throws
  // "Firebase SDK not loaded" for every method in that case — and shows a
  // plain, actionable message instead of that internal-sounding string.
  function friendlyAuthErrorMessage(err, fallbackPrefix) {
    const sdkDown = !window.CSTRSync || !window.CSTRSync.configured || err?.message === "Firebase SDK not loaded";
    if (sdkDown) {
      return "Sign-in service unavailable. Check your connection and reload.";
    }
    return `${fallbackPrefix}: ${err.message}`;
  }

  // Shared "finish signing in" step used by every successful sign-in/sign-up path.
  function completeSignInSession(profile, user) {
    sessionStorage.setItem("cstr-class-record-login", "true");
    sessionStorage.setItem("cstr-class-record-user", profile.dataKey);
    sessionStorage.setItem("cstr-class-record-email", user.email || "");
    sessionStorage.setItem("cstr-class-record-name", profile.name || user.displayName || "");
    render();
    if (!hasSeenWelcome()) {
      markWelcomeSeen();
      showWelcomeModal();
    }
    subscribeToSync();
    startSaveIndicatorTicker();
  }

  function showTeacherAccess({ allowGoogle = false, opener = document.activeElement } = {}) {
    if (document.querySelector(".teacher-access-dialog[open]")) return;
    const address = window.CSTRRegistration.email.replace("@", "+cstr-teacher-access@");
    const subject = "CST-R Class Record access request";
    const native = window.CSTRMobile?.native;
    const dialog = document.createElement("dialog");
    dialog.className = "install-dialog teacher-access-dialog";
    dialog.setAttribute("aria-labelledby", "teacherAccessTitle");
    dialog.setAttribute("aria-describedby", "teacherAccessDescription");
    dialog.innerHTML = `
      <h2 id="teacherAccessTitle">Developer approval required</h2>
      <p id="teacherAccessDescription">Teacher accounts are by invitation. Use the same email address to send the request and sign in to the class record.</p>
      <div class="teacher-access-actions">
        ${allowGoogle ? '<button type="button" class="button button-primary" data-approved-google>Sign in with approved Google account</button>' : ""}
        <form class="teacher-access-form" action="https://accounts.google.com/AccountChooser" target="_blank" rel="noopener noreferrer">
          <label class="field-label">Full name<input id="requestFullName" type="text" autocomplete="name" maxlength="120" pattern=".*\\S.*" required></label>
          <label class="field-label">Faculty role<input id="requestFacultyRole" type="text" maxlength="120" pattern=".*\\S.*" required></label>
          <label class="field-label">Sign-in email<input id="requestEmail" type="email" autocomplete="email" maxlength="254" required></label>
          <p class="teacher-access-note">${native ? "Check the From address before sending." : "If Google asks you to choose an account, select your sign-in email or choose Use another account. Check the From address before sending."} Keep passwords, account codes, and learner records out of the request.</p>
          <input type="hidden" name="Email">
          <input type="hidden" name="continue">
          ${native
            ? '<button class="button button-primary" type="submit" value="mail-app">Email access request</button>'
            : `<button class="button ${allowGoogle ? "button-secondary" : "button-primary"}" type="submit">Open request in Gmail</button>
               <button class="button button-secondary" type="submit" value="mail-app">Use another email app</button>`}
        </form>
        <button type="button" class="button button-secondary" data-close-access>Back to sign in</button>
      </div>`;
    const form = dialog.querySelector("form");
    form.addEventListener("submit", event => {
      const name = form.querySelector("#requestFullName").value.trim();
      const role = form.querySelector("#requestFacultyRole").value.trim();
      const email = form.querySelector("#requestEmail").value.trim();
      const body = [
        "I’d like to request teacher access to the CST-R Class Record.",
        "",
        `Full name: ${name}`,
        `Faculty role: ${role}`,
        `Email I will use to sign in: ${email}`
      ].join("\r\n");
      if (native || event.submitter?.value === "mail-app") {
        event.preventDefault();
        window.location.href = `mailto:${address}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
        return;
      }
      const gmail = new URL("https://mail.google.com/mail/");
      gmail.search = new URLSearchParams({ view: "cm", fs: "1", to: address, su: subject, body });
      form.elements.namedItem("Email").value = email;
      form.elements.namedItem("continue").value = gmail.href;
    });
    dialog.querySelector("[data-close-access]").addEventListener("click", () => dialog.close());
    dialog.querySelector("[data-approved-google]")?.addEventListener("click", () => {
      dialog.close();
      dialog.remove();
      performGoogleLogin();
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (opener?.isConnected && !opener.disabled) opener.focus();
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }

  function isApprovalError(error) {
    return ["cstr/approval-required", "auth/admin-restricted-operation"].includes(error?.code);
  }

  async function authFeedback(action, label, operation) {
    const control = document.querySelector(`[data-action="${action}"]`);
    if (signInInProgress) return;
    signInInProgress = true;
    const original = control?.innerHTML;
    if (control) { control.setAttribute("aria-busy", "true"); control.disabled = true; control.textContent = label; }
    try { return await operation(); }
    finally {
      signInInProgress = false;
      if (control) { control.removeAttribute("aria-busy"); control.disabled = false; control.innerHTML = original; }
    }
  }
  function performGoogleLogin() { return authFeedback("google-login", "Connecting…", performGoogleLoginRequest); }
  function performEmailSignIn() { return authFeedback("email-signin", "Signing in…", performEmailSignInRequest); }

  async function performGoogleLoginRequest() {
    const error = document.querySelector("#loginError");
    const success = document.querySelector("#loginSuccess");
    if (error) { error.textContent = ""; error.classList.remove("error"); }
    if (success) { success.textContent = ""; success.style.display = "none"; }

    try {
      setStatus("Signing in with Google...", "saving");
      const user = await window.CSTRSync.signInWithGoogle();
      if (!user) return;

      const profile = await window.CSTRSync.getUserProfile(user.uid);
      if (profile && profile.dataKey) {
        completeSignInSession(profile, user);
      } else {
        showOnboardingModal(user);
      }
    } catch (err) {
      if (isApprovalError(err)) {
        showTeacherAccess({ opener: document.querySelector('[data-action="google-login"]') });
        return;
      }
      console.error("Google sign-in error:", err.code || "unknown");
      if (error) {
        if (err.code === "auth/popup-closed-by-user" || err.code === "auth/cancelled-popup-request") {
          error.textContent = "Sign-in cancelled. Please try again.";
        } else if (err.code === "auth/unauthorized-domain") {
          error.textContent = "Sign-in is unavailable on this domain. Contact support.";
        } else if (err.code === "auth/account-exists-with-different-credential") {
          error.textContent = "Sign in using the email and password approved for your account.";
        } else {
          error.textContent = "Google sign-in failed. Check your connection and try again.";
        }
        error.classList.add("error");
      }
    }
  }

  async function performEmailSignInRequest() {
    const emailInput = document.querySelector("#signinEmail");
    const passwordInput = document.querySelector("#signinPassword");
    const email = emailInput ? emailInput.value.trim() : "";
    const password = passwordInput ? passwordInput.value : "";
    const error = document.querySelector("#loginError");
    const success = document.querySelector("#loginSuccess");
    if (error) { error.textContent = ""; error.classList.remove("error"); }
    if (success) { success.textContent = ""; success.style.display = "none"; }

    if (!email || !password) {
      if (error) { error.textContent = "Please enter your email and password."; error.classList.add("error"); }
      return;
    }

    try {
      setStatus("Signing in...", "saving");
      const user = await window.CSTRSync.signInWithEmail(email, password);
      if (!user) return;
      const profile = await window.CSTRSync.getUserProfile(user.uid);
      if (profile && profile.dataKey) {
        completeSignInSession(profile, user);
      } else {
        showOnboardingModal(user);
      }
    } catch (err) {
      if (isApprovalError(err)) {
        showTeacherAccess({ opener: document.querySelector('[data-action="email-signin"]') });
        return;
      }
      console.error("Email sign-in error:", err.code || "unknown");
      if (error) {
        if (["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found"].includes(err.code)) {
          error.textContent = "Incorrect email or password.";
        } else if (err.code === "auth/too-many-requests") {
          error.textContent = "Too many attempts. Please wait a moment and try again.";
        } else if (err.code === "auth/invalid-email") {
          error.textContent = "Please enter a valid email address.";
        } else {
          error.textContent = "Sign-in failed. Check your connection and try again.";
        }
        error.classList.add("error");
      }
    }
  }

  async function performForgotPassword() {
    const emailInput = document.querySelector("#signinEmail");
    let email = emailInput ? emailInput.value.trim() : "";
    if (!email) {
      email = (prompt("Enter the email address for your account:") || "").trim();
    }
    const error = document.querySelector("#loginError");
    const success = document.querySelector("#loginSuccess");
    if (error) { error.textContent = ""; error.classList.remove("error"); }
    if (success) { success.textContent = ""; success.style.display = "none"; }
    if (!email) return;

    try {
      await window.CSTRSync.sendPasswordResetEmail(email);
    } catch (err) {
      if (err.code !== "auth/user-not-found") {
        if (error) {
          error.textContent = friendlyAuthErrorMessage(err, "Couldn't send reset email");
          error.classList.add("error");
        }
        return;
      }
    }
    if (success) {
      success.textContent = "If this email has a password account, Firebase will send a reset link. Check your inbox and spam folder.";
      success.style.display = "block";
    }
  }

  function showOnboardingModal(user) {
    document.querySelector(".onboarding-modal")?.remove();
    const backdrop = document.createElement("div"); backdrop.className = "modal-backdrop onboarding-modal";
    backdrop.innerHTML = `<section class="modal" role="dialog" aria-modal="true" aria-labelledby="onboardTitle"><h2 id="onboardTitle">Create your workspace</h2><p>Approved account: ${safeValue(user.email || "")}</p><p>If you have existing records, contact <a href="mailto:SANCHEZRAMIL2202@GMAIL.COM">the developer</a> before creating an empty workspace.</p><label>Teacher name<input id="onboardTeacherName" maxlength="120" value="${safeValue(user.displayName || "")}"></label><div class="stack-actions"><button type="button" class="button button-primary" data-action="complete-new-teacher">Create workspace</button><button type="button" class="button button-secondary" data-action="onboard-cancel">Sign out</button></div><p id="onboardError" role="alert"></p></section>`;
    document.body.append(backdrop);
  }

  async function completeNewTeacherSignup(user) {
    const nameInput = document.querySelector("#onboardTeacherName");
    const teacherName = nameInput ? nameInput.value.trim() : (user.displayName || "Teacher");
    const error = document.querySelector("#onboardError");

    try {
      const profile = await window.CSTRSync.registerNewTeacher(user, teacherName);
      document.querySelector(".modal-backdrop.onboarding-modal")?.remove();

      state = createInitialState();
      state.teacher.name = profile.name;

      completeSignInSession(profile, user);
    } catch (err) {
      if (isApprovalError(err)) {
        document.querySelector(".onboarding-modal")?.remove();
        showTeacherAccess({ opener: document.querySelector('[data-action="request-teacher-access"]') });
        return;
      }
      if (error) {
        error.textContent = friendlyAuthErrorMessage(err, "Setup failed");
        error.classList.add("error");
      }
    }
  }

  async function completeOnboardLegacyLink() { alert("Record recovery requires developer verification. Contact SANCHEZRAMIL2202@GMAIL.COM."); }

  function renderApp() {
    if (currentView === 'record') tommyVisit = undefined;
    const content = currentView === "home" ? renderHome() : currentView === "chooser" ? renderClassRecord() : renderSectionRecord();
    const viewTitle = currentView === "home" ? "Overview" : currentView === "chooser" ? "Class records" : "Grade sheet";
    return `<div class="aura-bg"><div class="aura-content app-layout ${sidebarCollapsed ? "sidebar-collapsed" : ""} ${currentView === "record" ? "sheet-layout" : ""}" data-calendar-mode="${state.calendarMode}">
      <aside class="app-sidebar" aria-label="Application navigation" id="workspaceSidebar">
        <div class="sidebar-brand"><span class="sidebar-logo"><img src="ASSETS/logo-compact.png" alt="CST-R crest"></span><span class="sidebar-brand-copy"><strong>CST-R</strong><small>Digital Class Record</small></span></div>
        <section class="sidebar-search-block" aria-label="Find a learner"><p class="sidebar-label">Learner lookup</p>
          <button type="button" class="sidebar-link search-expand" data-action="expand-search" aria-label="Expand learner search" title="Find a learner">${icon("search")}<span>Find a learner</span></button>
          <div class="header-search sidebar-search" role="search"><label for="studentSearch">Find a learner by complete name</label><input id="studentSearch" type="search" autocomplete="off" placeholder="Full student name"><button type="button" class="button button-secondary" data-action="search-student" aria-label="Search learner" title="Search learner">${icon("search")}<span>Search learner</span></button></div>
        </section>
        <button type="button" class="sidebar-toggle sidebar-link" data-action="toggle-sidebar" aria-controls="workspaceSidebar" aria-expanded="${!sidebarCollapsed}" aria-label="${sidebarLabel()}" title="${sidebarLabel()}">${icon(sidebarCollapsed ? "rail-expand" : "rail-collapse")}</button>
        <nav class="sidebar-nav" aria-label="Workspace"><p class="sidebar-label">Workspace</p>
          <button class="sidebar-link" type="button" data-action="go-home" aria-current="${currentView === "home" ? "page" : "false"}" title="Overview">${icon("home")}<span>Overview</span></button>
          <button class="sidebar-link" type="button" data-action="go-records" aria-current="${currentView !== "home" ? "page" : "false"}" title="Class records">${icon("records")}<span>Class records</span></button>
          <div class="sidebar-mode-switch" role="group" aria-label="Grading system">
            <p class="sidebar-label">Grading system</p>
            <button class="sidebar-link sidebar-mode-option" type="button" data-action="select-calendar-mode" data-mode="legacy" aria-label="Quarterly / Semestral mode" aria-pressed="${state.calendarMode === "legacy"}" title="Quarterly / Semestral mode">${icon("calendar")}<span>Quarterly / Semestral</span></button>
            <button class="sidebar-link sidebar-mode-option" type="button" data-action="select-calendar-mode" data-mode="trimester" aria-label="Trimester mode" aria-pressed="${state.calendarMode === "trimester"}" title="Trimester mode">${icon("terms")}<span>Trimester</span></button>
          </div>
        </nav>
        <nav class="sidebar-account-tools" aria-label="Account"><p class="sidebar-label">Account</p>
          <button class="sidebar-link" type="button" data-action="open-settings" title="Settings">${icon("settings")}<span>Settings</span></button>
          <button class="sidebar-link policy-sidebar-link" type="button" data-open-policies title="Privacy, terms and data protection" aria-label="Privacy, terms and data protection">${icon("lock")}<span>Privacy &amp; terms</span></button>
          <button class="sidebar-link" type="button" data-action="logout" title="Log out">${icon("logout")}<span>Log out</span></button>
          <p class="sidebar-owner">${escapeHtml(currentUserName() || state.teacher.name || "Teacher")}</p>
        </nav>
      </aside>
      <div class="app-main"><header class="app-header"><div class="app-header-inner">
        <div class="page-context"><h1 class="app-title">${viewTitle}</h1></div>
        <p class="policy-note" role="note" aria-label="Grading policy reference"><em>DepEd Order No. 015, s. 2026</em></p>
        <div class="header-actions-wrap"><div class="save-feedback"><p id="statusMessage" class="save-status" role="status" aria-live="polite"></p><p id="saveMeta" class="save-meta" aria-live="polite"></p></div>
          ${themeControl()}
          ${button(`${icon("save")}<span>Save changes</span>`, "save-changes", "button button-primary", 'id="saveChanges"')}
        </div>
      </div></header><div class="app-shell">${currentView === 'record' ? '' : renderTommyWelcome(currentView)}${content}</div></div>
    </div>${renderMobileNavigation()}</div>`;
  }

  function renderMobileNavigation() {
    return `<nav class="mobile-navigation" aria-label="Mobile workspace">${[
      ['go-home','home','Overview',currentView==='home'],['go-records','records','Classes',currentView!=='home'],
      ['mobile-find','search','Find',false],['mobile-more','panel','More',false]
    ].map(([action,glyph,label,active])=>`<button type="button" data-action="${action}" aria-current="${active?'page':'false'}">${icon(glyph)}<span>${label}</span></button>`).join('')}</nav>`;
  }

  function openMobileMore(find = false) {
    const modal = document.createElement('div'); modal.className='modal-backdrop mobile-menu-backdrop';
    modal.innerHTML=`<section class="modal mobile-menu" role="dialog" aria-modal="true" aria-labelledby="mobileMenuTitle"><div class="section-heading"><h2 id="mobileMenuTitle">${find?'Find a learner':'Your workspace'}</h2>${button(icon('close'),'close-modal','icon-button','aria-label="Close"')}</div>${find?
      '<form data-mobile-search><label for="mobileStudentSearch">Complete learner name<input id="mobileStudentSearch" type="search" autocomplete="off" required></label><p>Check class and roster position when names match.</p><button type="submit" class="button button-primary">Find results</button></form>':
      `<p>${escapeHtml(currentUserName() || 'Teacher')}</p>${themeControl()}<div class="mobile-menu-actions">${button('Settings and recovery','open-settings','button button-secondary')}${button('Quarterly / Semestral','select-calendar-mode','button button-secondary',`data-mode="legacy" aria-pressed="${state.calendarMode==='legacy'}"`)}${button('Trimester','select-calendar-mode','button button-secondary',`data-mode="trimester" aria-pressed="${state.calendarMode==='trimester'}"`)}<button type="button" class="button button-secondary" data-open-policies>Privacy and terms</button><button type="button" class="button button-secondary" data-open-install>Android app and updates</button>${button('Log out','logout','button button-secondary')}</div>`}</section>`;
    document.body.append(modal);
  }

  function activeClassRow(section) {
    const periods = activeSections()[section.id] && activeSections()[section.id].periods ? activeSections()[section.id].periods : [];
    const learnerCount = computeLearnerNumbering(currentRosterOf(periods)).totalLearners;
    const locked = periods.filter((period) => recordCompletion(period).complete).length;
    return `<button type="button" class="recent-class-row" data-action="select-section" data-section="${safeValue(section.id)}">
      <span class="recent-class-accent accent-${safeValue(section.accent || section.theme)}" aria-hidden="true"></span>
      <span class="recent-class-main"><strong data-action-emphasis>${escapeHtml(section.subject)}</strong><small>${escapeHtml(section.level)}${section.section ? ` · ${escapeHtml(section.section)}` : ""}</small></span>
      <span class="recent-class-stat"><strong>${learnerCount}</strong><small>Learners</small></span>
      <span class="recent-class-stat"><strong>${locked}/${periods.length}</strong><small>Complete</small></span>
      ${icon("arrow", "ui-icon row-arrow")}
    </button>`;
  }

  // Renders every active class on the Overview page (both JHS and SHS), grouped
  // under a small level heading so long lists stay scannable instead of being
  // silently cut off to the first few sections.
  function buildActiveClassRows(sections) {
    if (!sections.length) return "";
    const groupOrder = [{ key: "JHS", label: "Junior High School" }, { key: "SHS", label: "Senior High School" }];
    const claimed = new Set();
    const blocks = [];
    groupOrder.forEach(({ key, label }) => {
      const groupSections = sections.filter((section) => section.group === key);
      if (!groupSections.length) return;
      groupSections.forEach((section) => claimed.add(section.id));
      blocks.push(`<div class="recent-class-group-heading">${escapeHtml(label)}</div>${groupSections.map(activeClassRow).join("")}`);
    });
    const leftover = sections.filter((section) => !claimed.has(section.id));
    if (leftover.length) {
      blocks.push(`${blocks.length ? `<div class="recent-class-group-heading">Other</div>` : ""}${leftover.map(activeClassRow).join("")}`);
    }
    return blocks.join("");
  }

  function renderHome() {
    const metrics = dashboardMetrics();
    const portrait = state.photo ? `<img class="profile-photo" src="${safeValue(state.photo)}" alt="Teacher portrait">` : `<span class="photo-placeholder" aria-hidden="true">${icon("users")}</span><span class="photo-caption">Upload photo</span>`;
    const recentClasses = buildActiveClassRows(metrics.activeSections);

    return `<section class="dashboard">
      <section class="dashboard-hero" aria-labelledby="ownerTitle">
        <div class="owner-intro">
          <p class="eyebrow">Teacher profile</p>
          <h2 id="ownerTitle">Teacher details</h2>
          <p class="owner-context">${state.calendarMode === "trimester" ? "Trimester" : "Quarterly / Semestral"} workspace</p>
          <input id="photoInput" type="file" accept=".png,.jpg,.jpeg,image/png,image/jpeg" hidden>
          <button class="photo-frame" type="button" data-action="choose-photo" data-has-photo="${Boolean(state.photo)}" aria-label="${state.photo ? "Change" : "Upload"} teacher photo" title="${state.photo ? "Change" : "Upload"} teacher photo">${portrait}</button>
        </div>
        <div class="owner-workspace">
          <p class="teacher-welcome">The teacher behind every class.</p>
          <div class="profile-editor">
            <div class="teacher-block">
              <label class="profile-field"><span>Export title</span>${exportTitleSelect('data-teacher="title"',state.teacher.title,state.teacher.name)}</label>
              <label class="profile-field profile-name-field"><span>Full name</span><input type="text" class="teacher-name-input" data-teacher="name" value="${safeValue(state.teacher.name)}" placeholder="Full name"></label>
              <label class="profile-field"><span>School level</span><select class="teacher-meta-input" data-teacher="level"><option value="Elementary" ${state.teacher.level === "Elementary" ? "selected" : ""}>Elementary</option><option value="Secondary" ${state.teacher.level === "Secondary" ? "selected" : ""}>Secondary</option></select></label>
              <label class="profile-field"><span>Specialization</span><input type="text" class="teacher-meta-input" data-teacher="specialization" value="${safeValue(state.teacher.specialization)}" placeholder="e.g. Science and Research"></label>
              <label class="profile-field profile-bio-field"><span>Professional bio</span><textarea class="teacher-bio-input" data-teacher="bio" placeholder="Short bio or role description">${safeValue(state.teacher.bio)}</textarea></label>
            </div>
          </div>
          <div class="owner-footer"><div class="dashboard-hero-actions">
            ${button(`${icon("download")}<span>Bulk download completed records</span>`, "open-bulk-export", "button button-secondary")}
            ${button(`${icon("records")}<span>Open class records</span>`, "go-records", "button button-primary")}
            ${!window.CSTRMobile?.native && window.CSTROfficialSync ? button('Fill official gradesheets', 'fill-official-sheets', 'button button-secondary') : ''}
            ${!window.CSTRMobile?.native && window.CSTRConsolidatedPrint ? button('Print consolidated ratings', 'open-consolidated-print', 'button button-secondary') : ''}
            ${button(`${icon("plus")}<span>Add class</span>`, "open-add-class", "button button-secondary")}
          </div></div>
        </div>
      </section>
      <div class="workspace-intro"><div><h2>Your teaching desk</h2><p>${state.calendarMode === "trimester" ? "Trimester" : "Quarterly / Semestral grading"}.</p></div>${button(`${icon("plus")}<span>Add class</span>`, "open-add-class", "button button-primary")}</div>
      <div class="metric-grid" aria-label="Class record overview">
        <article class="metric-card metric-primary"><span class="metric-icon">${icon("classes")}</span><div><p>Active classes</p><strong>${metrics.activeSections.length}</strong><small>${metrics.archivedSections.length} archived record${metrics.archivedSections.length === 1 ? "" : "s"}</small></div></article>
        <article class="metric-card"><span class="metric-icon">${icon("users")}</span><div><p>Total learners</p><strong>${metrics.learners}</strong><small>Across active class rosters</small></div></article>
        <article class="metric-card"><span class="metric-icon">${icon("chart")}</span><div><p>Complete periods</p><strong>${metrics.lockedPeriods}<span> / ${metrics.totalPeriods}</span></strong><small>All required entries present</small></div></article>
        <article class="metric-card metric-progress"><span class="metric-icon">${icon("chart")}</span><div><p>Entry completion</p><strong>${metrics.completion}%</strong><div class="progress-track" aria-label="${metrics.completion}% of periods complete"><span style="width:${metrics.completion}%"></span></div></div></article>
      </div>

      <div class="dashboard-grid">
        <section class="dashboard-panel recent-panel">
          <div class="panel-heading"><div><h3>Active class records${metrics.activeSections.length ? ` <span class="panel-count">${metrics.activeSections.length}</span>` : ""}</h3></div>${button(`View all ${icon("arrow")}`, "go-records", "button button-ghost button-small")}</div>
          <div class="recent-class-list">${recentClasses || `<div class="empty-state compact-empty"><span class="empty-icon">${icon("classes")}</span><h4>No classes yet</h4>${button(`${icon("plus")}<span>Create first class</span>`, "open-add-class", "button button-primary")}</div>`}</div>
        </section>
      </div>



    </section>`;
  }

  function renderClassRecord() {
    const edge = (group) => group === "JHS" ? `<span class="level-edge edge-green"></span><span class="level-edge edge-yellow"></span><span class="level-edge edge-red"></span><span class="level-edge edge-blue"></span>` : `<span class="level-edge edge-charcoal"></span><span class="level-edge edge-baby-blue"></span><span class="level-edge edge-deep-red"></span>`;
    const groupCards = ["JHS", "SHS"].map((group) => `<button type="button" class="level-card level-card-${group.toLowerCase()} ${activeGroup === group ? "is-active" : ""}" data-action="select-group" data-group="${group}">${edge(group)}<span class="level-card-kicker">${group}</span><strong data-action-emphasis>${group === "JHS" ? "Junior High School" : "Senior High School"}</strong></button>`).join("");

    const groupSections = activeRegistry().filter((section) => section.group === activeGroup);
    const activeCount = groupSections.filter((section) => !section.archived).length;
    const archivedCount = groupSections.filter((section) => Boolean(section.archived)).length;

    const visibleSections = groupSections.filter((section) => archiveFilter === "archived" ? Boolean(section.archived) : !section.archived);

    const sectionCards = visibleSections.length > 0 ? visibleSections.map((section) => `
      <div class="section-card-wrap">
        <button type="button" class="kebab-btn" data-action="open-edit-section" data-section="${safeValue(section.id)}" aria-label="Edit or archive class">${icon("more")}</button>
        <button type="button" class="section-card accent-${safeValue(section.accent || section.theme)}" data-action="select-section" data-section="${safeValue(section.id)}">
          <span class="class-card-edge" aria-hidden="true"></span><div class="section-card-header">
            <span class="card-level-badge">${escapeHtml(section.level)}</span>
            ${section.archived ? `<span class="card-archived-badge">${icon("archive")} Archived</span>` : ""}
          </div>
          <strong data-action-emphasis>${escapeHtml(section.subject)}</strong>
          ${section.section ? `<span class="section-card-section">${escapeHtml(section.section)}</span>` : ""}
          <div class="section-card-weights">
            <span class="weight-pill">WW: ${section.weights[0]}%</span>
            <span class="weight-pill">PT: ${section.weights[1]}%</span>
            <span class="weight-pill">EX: ${section.weights[2]}%</span>
          </div>
          <small class="section-card-link" aria-hidden="true">${icon("arrow")}</small>
        </button>
      </div>`).join("") : `<div class="empty-state chooser-empty"><span class="empty-icon">${icon(archiveFilter === "archived" ? "archive" : "classes")}</span><h3>No ${archiveFilter === "archived" ? "archived" : "active"} ${activeGroup} classes</h3>${archiveFilter === "active" ? button(`${icon("plus")}<span>Add a class</span>`, "open-add-class", "button button-primary") : ""}</div>`;

    return `<section class="record-chooser">
      <div class="section-heading">
        <div>
          <h2>Your class records</h2>

        </div>
        ${button(`${icon("plus")}<span>Add class</span>`, "open-add-class", "button button-primary")}
      </div>
      <div class="level-grid" aria-label="School levels">${groupCards}</div>

      <div class="archive-toggle-bar">
        <div class="archive-pills">
          <button type="button" class="archive-pill" data-action="set-archive-filter" data-filter="active" aria-pressed="${archiveFilter === "active"}"><span data-action-emphasis>Active classes</span> <span data-action-secondary>(${activeCount})</span></button>
          <button type="button" class="archive-pill" data-action="set-archive-filter" data-filter="archived" aria-pressed="${archiveFilter === "archived"}">${icon("archive")} <span data-action-emphasis>Archived classes</span> <span data-action-secondary>(${archivedCount})</span></button>
        </div>
        ${archiveFilter === "archived" ? `<span style="font-size:0.8rem;color:var(--muted);">Showing archived records. Stored safely for future reference.</span>` : ""}
      </div>

      <div class="chooser-divider"><span>${activeGroup === "JHS" ? "Junior High School sections" : "Senior High School sections"} (${archiveFilter === "archived" ? "Archived" : "Active"})</span></div>
      <div class="section-card-grid" aria-label="${activeGroup} sections">${sectionCards}</div>
    </section>`;
  }

  function renderSectionRecord() {
    const section = currentSection();
    const periods = activeSections()[section.id].periods;
    if (activePeriodIndex >= periods.length) activePeriodIndex = 0;
    const period = currentPeriod();
    const { totalLearners } = computeLearnerNumbering(period.roster);

    const sectionColorHex = themeColorHex(section.accent || section.theme);
    const sectionLocked = sectionHasLockedPeriod(section);
    const inputIntegrity = getPeriodInputIntegrity(period);
    const gradingIssue = window.CSTRGrading.gradingIssue(section);
    const integrityNote = gradingIssue ? `<p class="integrity-note" role="status">${escapeHtml(gradingIssue)}</p>` : hasPeriodInputIssues(inputIntegrity)
      ? `<p class="integrity-note" role="status"><strong>Review needed before locking:</strong> ${escapeHtml(periodInputIssueMessage(inputIntegrity))}.</p>`
      : "";

    const shade = sectionNameShade(section.accent || section.theme);
    const sectionColorInk = themeColorInk(section.accent || section.theme);
    return `<div class="record-section" data-record-period="${activePeriodIndex}" style="--class-color:${sectionColorHex};--class-on:${sectionColorInk};--class-surface:${shade.background};--class-ink:${shade.color}">
      <section class="class-header-card" style="--class-color:${sectionColorHex};--class-on:${sectionColorInk};--class-surface:${shade.background};--class-ink:${shade.color}">
        ${section.archived ? `<div class="archive-banner"><span>Archived class</span>${button("Restore class", "unarchive-section", "button", `data-section="${safeValue(section.id)}"`)}</div>` : ""}
        <div class="class-identity">
          <div class="class-subject-line"><details class="subject-picker"><summary aria-label="Change subject"><span>${escapeHtml(section.subject)}</span>${icon("chevron")}</summary>
            <div class="subject-menu" aria-label="Subject choices">
              ${SUBJECT_PRESETS.map(p => `<button type="button" data-action="choose-sheet-subject" data-subject="${escapeHtml(p.name)}" ${sectionLocked ? "disabled" : ""}><span>${escapeHtml(p.name)}</span><span class="weight-preview" role="tooltip">WW ${p.weights[0]}% · PT ${p.weights[1]}% · QA ${p.weights[2]}%</span></button>`).join("")}
              <button type="button" data-action="choose-sheet-subject" data-subject="custom" ${sectionLocked ? "disabled" : ""}>Other / Custom<span class="weight-preview">Review subject settings</span></button>
              ${sectionLocked ? '<p>Unlock all periods to change grading weights.</p>' : ""}
            </div>
          </details><div class="class-weights" tabindex="0" aria-label="${escapeHtml(section.subject)} grading weights: Written Works ${section.weights[0]}%, Performance Tasks ${section.weights[1]}%, ${state.calendarMode === "trimester" ? "Term" : "Quarterly"} Assessment ${section.weights[2]}%"><span aria-hidden="true">${icon("info")}</span><div class="class-weights-popover" role="tooltip"><strong>${escapeHtml(section.subject)} grading weights</strong><span>Written Works ${section.weights[0]}%</span><span>Performance Tasks ${section.weights[1]}%</span><span>${state.calendarMode === "trimester" ? "Term" : "Quarterly"} Assessment ${section.weights[2]}%</span></div></div></div>
          <p class="class-level">${escapeHtml(section.level)}</p>
          <h2 class="class-name" title="${escapeHtml(section.section || section.level)}">${escapeHtml(section.section || section.level)}</h2>
          <div class="class-context-line"><span id="liveLearnerCount">${totalLearners} learner${totalLearners === 1 ? "" : "s"}</span><span>${escapeHtml(section.subject)}</span><span>${usesTransmutation(section) ? "School transmutation" : "Zero-based grading"}</span></div>
        </div>
        <div class="class-period-area">
          <div class="period-tabs" role="group" aria-label="Grading periods">${periods.map((entry,index) => `<button type="button" class="tab" data-action="select-period" data-period="${index}" aria-pressed="${activePeriodIndex === index}">${entry.locked ? icon("lock") : ""}<span>${escapeHtml(window.CSTRRecordTools.periodLabel(entry, section.group, index, state.calendarMode))}</span><span class="period-completion-dot" data-period-dot="${index}" aria-label="${recordCompletion(entry).complete ? "Complete" : "In progress"}">${recordCompletion(entry).complete ? "✓" : "·"}</span></button>`).join("")}</div>
          <label class="phone-period-select">Period<select data-mobile-period aria-label="Grading period">${periods.map((entry,index)=>`<option value="${index}" ${index===activePeriodIndex?'selected':''}>${escapeHtml(window.CSTRRecordTools.periodLabel(entry,section.group,index,state.calendarMode))}${entry.locked?' · Locked':''}</option>`).join('')}</select></label>

        </div>
      </section>
      <section class="sheet-folder" aria-label="Class record folder">
        <div class="folder-toolbar">
          <div class="folder-tabs" role="tablist" aria-label="Grade sheet views">
            ${[['sheet','Full grade sheet'],['activity','One assessment'],['one','One learner']].map(([view,label]) => `<button type="button" class="folder-tab" role="tab" id="view-tab-${view}" aria-controls="record-paper" aria-selected="${sheetEntryView === view}" tabindex="${sheetEntryView === view ? 0 : -1}" data-action="select-entry-view" data-view="${view}">${escapeHtml(label)}</button>`).join('')}
          </div>
          <details class="period-settings"><summary aria-label="Period options">${icon("settings")}<span class="period-options-label">Period options</span><span class="phone-options-label">Options</span>${icon("chevron")}</summary><div class="period-toolbar">
            <label class="period-name-field" for="periodName"><span>Period name</span><input id="periodName" class="period-name" value="${safeValue(period.name)}" data-period-name ${period.locked ? "disabled" : ""}></label>
            <div id="periodCompletion" class="period-completion" role="status">${renderCompletionLabel(period, section, activePeriodIndex)}</div>
            <div class="period-actions">
              ${button(`${icon("plus")} Add period`, "add-period", "button button-secondary", state.calendarMode === "trimester" && periods.length >= trimesterTermNames(section).length ? 'disabled title="Three terms is the maximum"' : "")}
              ${button(`${icon(period.locked ? "unlock" : "lock")} ${period.locked ? "Unlock" : "Lock"} period`, "toggle-lock-period", "button button-secondary")}
              ${button(`${icon("trash")} Delete period`, "delete-period", "button button-danger", period.locked ? "disabled" : "")}
              ${button(`${icon("download")} Excel`, "export-excel", "button button-secondary", 'aria-label="Download print-ready Excel sheet" title="Download print-ready Excel sheet"')}
              ${button(`${icon("download")} Export to Official E-Gradesheet`, "export-official", "button button-primary", 'aria-label="Export this class as the official e-gradesheet in PDF or Word" title="Export this class as the official e-gradesheet in PDF or Word"')}
              ${!window.CSTRMobile?.native && window.CSTROfficialSync ? button('Fill official gradesheets', 'fill-official-sheets', 'button button-secondary') : ''}
            </div>
          </div></details>
        </div>
        <div class="sheet-paper" id="record-paper" role="tabpanel" aria-labelledby="view-tab-${sheetEntryView}">
        <div class="paper-heading"><h3>${escapeHtml(window.CSTRRecordTools.periodLabel(period, section.group, activePeriodIndex, state.calendarMode))}</h3><span>${period.locked ? icon('lock') + ' Locked record' : 'Assessment entries'}</span></div>

      ${period.locked ? '<p class="locked-period-note">Period locked.</p>' : ""}
      <div id="periodIntegrity">${integrityNote}</div>
      ${renderTommySheetCheck()}
      <details class="phone-class-tools" ${matchMedia("(max-width: 1000px)").matches ? "" : "open"}><summary>Class tools</summary><div class="sheet-utilities">
        ${button(`${icon("back")}<span>Sections</span>`, "go-records", "button button-ghost")}
        <details class="roster-options"><summary>Manage rows ${icon("chevron")}</summary><div class="bulk-column-tools roster-slots-tools"><label for="rosterSlotCount">Add learner rows (this period only)</label><input id="rosterSlotCount" type="number" min="1" max="100" value="10" data-column-count="roster" ${period.locked ? "disabled" : ""}>${button("Add rows","add-roster-slots","button button-secondary",period.locked ? "disabled" : "")}</div></details>
        <details class="column-options"><summary>Manage columns ${icon("chevron")}</summary><div class="bulk-column-tools" aria-label="Bulk column controls">${renderBulkColumnControl("ww","WW",period.wwDates.length,period.locked)}${renderBulkColumnControl("pt","PT",period.ptDates.length,period.locked)}${renderBulkColumnControl("qa","QA",period.qaDates.length,period.locked)}</div></details>
        <span class="sheet-caption">Assessment entries</span>
        <details class="sheet-help"><summary aria-label="Grade sheet help and legend" title="Grade sheet help and legend">?</summary><div class="sheet-help-panel">
          <h3>Keyboard &amp; selection</h3>
          <p>Drag to select · Ctrl+C copy · Ctrl+X cut · Ctrl+V paste · Delete clear.</p>
          <p>Enter / Tab fills the selection from its first cell.</p>
          <h3>Score legend</h3><dl><dt>Red outline</dt><dd>Score above HPS or invalid value. Correct before finalizing.</dd><dt>A — Absent · M — Missing</dt><dd>Counted as zero against HPS.</dd><dt>E — Excused · L — Late</dt><dd>Excluded from the grade calculation.</dd><dt>${state.calendarMode === "trimester" ? "Term assessment" : "Quarterly assessment"}</dt><dd>Assign ST1, ST2 or TE in the activity register. Each group pools its own raw scores and HPS, then contributes 30%, 30% or 40%. E/L remove an activity only for that learner. TE-only SHS subjects use 100% TE. Blank marks count as zero against configured HPS; unused columns with no HPS do not count.</dd></dl>
          <p>Complete: all named learners have entries for every activity, with valid HPS.</p>
          <p>Lowering HPS caps scores above it when you leave the field. Restoring the original HPS restores those original scores unless you explicitly edited them afterward.</p>
        </div></details>
      </div>
      </details>${renderEntryViewControls(period)}

      ${renderEntryPanel(section, period)}
      ${renderRecordTable(section, period, sheetEntryView !== "sheet")}
      ${sheetEntryView === "activity" ? '' : renderActivityRegister(section, period)}
        </div>
      </section>
    </div>`;
  }

  function selectRecordPeriod(index) {
    const periods = activeSections()[currentSection()?.id]?.periods;
    if (!Number.isInteger(index) || !periods?.[index] || index === activePeriodIndex) return;
    commitHpsField(document.activeElement);
    commitActiveFieldEdit();
    const focusPeriod = document.activeElement?.matches('[data-action="select-period"], [data-mobile-period]');
    activePeriodIndex = index;
    render();
    animatePanel(app.querySelector(".paper-heading"), 3);
    if (focusPeriod) {
      const selector = window.innerWidth <= 1000 ? '[data-mobile-period]' : `[data-action="select-period"][data-period="${index}"]`;
      app.querySelector(selector)?.focus({preventScroll: true});
    }
  }

  function selectEntryView(view, focusTab = false) {
    if (!['one','activity','sheet'].includes(view)) return;
    if (view === sheetEntryView) {
      if (focusTab) {
        app.querySelectorAll('.folder-tab').forEach(tab => { tab.tabIndex = tab.dataset.view === view ? 0 : -1; });
        app.querySelector(`#view-tab-${view}`)?.focus({preventScroll: true});
      }
      return;
    }
    commitHpsField(document.activeElement);
    commitActiveFieldEdit();
    sheetEntryView = view;
    const paper = app.querySelector('.sheet-paper');
    const table = paper?.querySelector('.table-wrap');
    const section = currentSection(), period = currentPeriod();
    if (table && period) {
      const position = rememberTableScroll();
      const tabId = `view-tab-${view}`;
      paper.setAttribute('aria-labelledby', tabId);
      app.querySelectorAll('.folder-tab').forEach(tab => {
        tab.setAttribute('aria-selected', String(tab.id === tabId));
        tab.tabIndex = tab.id === tabId ? 0 : -1;
      });
      const template = document.createElement('template');
      template.innerHTML = renderEntryViewControls(period);
      window.CSTRStableDOM.patch(paper.querySelector('.entry-focus-controls'), template.content.firstElementChild);
      paper.querySelector('.phone-entry,.editable-student-report')?.remove();
      table.hidden = view !== 'sheet';
      table.tabIndex = table.hidden ? -1 : 0;
      table.insertAdjacentHTML('beforebegin', renderEntryPanel(section, period));
      const register = paper.querySelector('.activity-register');
      if (view === 'activity') register?.remove();
      else if (!register) table.insertAdjacentHTML('afterend', renderActivityRegister(section, period));
      refreshMobileEntry();
      sizeActivityTextareas();
      if (!table.hidden) scheduleSheetFit();
      restoreTableScroll(position);
      const heading = { sheet: ".paper-heading", activity: ".phone-roster-heading", one: ".report-heading" }[view];
      animatePanel(paper.querySelector(heading), 3);
    } else {
      render();
    }
    if (focusTab) app.querySelector(`#view-tab-${view}`)?.focus({preventScroll: true});
  }

  function renderEntryPanel(section, period) {
    if (sheetEntryView === 'one') return renderEditableStudentReport(section, period);
    if (sheetEntryView === 'activity') return renderMobileEntry(section, period);
    return '';
  }

  app.addEventListener('keydown', event => {
    const tab = event.target.closest('.folder-tab');
    if (!tab || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const tabs = Array.from(tab.parentElement.querySelectorAll('[role="tab"]'));
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (tabs.indexOf(tab) + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs.forEach((item, i) => { item.tabIndex = i === index ? 0 : -1; });
    tabs[index].focus(); // Manual activation: Enter/Space uses the normal click handler.
  });

  app.addEventListener('toggle', event => {
    if (event.target.id === 'tommy-sheet-check' && event.target.open) {
      const period = currentPeriod(), details = tommyIssueDetails();
      if (period) updateTommySheetCheck(event.target, period, getPeriodInputIntegrity(period, details), details, window.CSTRGrading.gradingIssue(currentSection()));
    }
    if (!event.target.matches('.period-settings') || !event.target.open || keyboardInteraction || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    event.target.querySelector('.period-toolbar')?.animate?.(
      [{opacity: .8, transform: 'translateY(-3px)'}, {opacity: 1, transform: 'none'}],
      {duration: 160, easing: 'cubic-bezier(.23,1,.32,1)'}
    );
  }, true);


  function renderCompletionLabel(period, section, index) {
    const result = recordCompletion(period);
    const label = escapeHtml(window.CSTRRecordTools.periodLabel(period, section.group, index, state.calendarMode));
    return `<span class="${result.complete ? "is-complete" : "is-incomplete"}">${result.complete ? "Complete" : "In progress"} · ${label}</span><small>${result.filled} / ${result.expected} score entries</small>`;
  }

  function entryLearnerRows(period) {
    return period.roster.map((learner, index) => ({ learner, index }))
      .filter(({ learner }) => !getRowCategory(learner));
  }

  function selectedEntryRow(period) {
    const rows = entryLearnerRows(period);
    if (!rows.some(({ index }) => index === activeOneLearnerRowIndex)) activeOneLearnerRowIndex = rows[0]?.index ?? null;
    return activeOneLearnerRowIndex;
  }

  function renderEntryViewControls(period) {
    const rows = entryLearnerRows(period), selected = selectedEntryRow(period);
    return `<div class="entry-focus-controls" role="group" aria-label="Grade sheet view">
      <label>Entry view<select data-entry-view aria-label="Entry view"><option value="activity" ${sheetEntryView === "activity" ? "selected" : ""}>One assessment</option><option value="sheet" ${sheetEntryView === "sheet" ? "selected" : ""}>Full grade sheet</option><option value="one" ${sheetEntryView === "one" ? "selected" : ""}>One learner</option></select></label>
      ${sheetEntryView === "one" ? `<label>Learner<select data-entry-row aria-label="Learner to display">${rows.map(({ learner, index }) => `<option value="${index}" ${index === selected ? "selected" : ""}>${escapeHtml(learner.name.trim() || `Learner ${index + 1}`)}</option>`).join("")}</select></label>` : ""}
    </div>`;
  }

  function renderMobileEntry(section, period) {
    const kinds=[['ww','Written Works'],['pt','Performance Tasks'],['qa',state.calendarMode==='trimester'?'Term Assessment':'Quarterly Assessment']];
    if (!kinds.some(([kind])=>kind===mobileEntryKind)) mobileEntryKind='ww';
    const kind=mobileEntryKind, dates=period[kind+'Dates'];
    mobileEntryIndex=Math.max(0,Math.min(mobileEntryIndex,dates.length-1));
    if(!dates.length) return '<section class="phone-entry"><p>No assessment columns. Add a column using Manage columns.</p></section>';
    const index=mobileEntryIndex, info=period.activityMeta[kind][index], slot=`${kind.toUpperCase()} ${index+1}`, disabled=period.locked?'disabled':'';
    const rows=entryLearnerRows(period), number=computeLearnerNumbering(period.roster).numbering;
    return `<section class="phone-entry" aria-label="Assessment score entry"><div class="phone-assessment"><div class="phone-entry-selectors"><label>Component<select data-mobile-kind>${kinds.map(([key,label])=>`<option value="${key}" ${key===kind?'selected':''}>${label}</option>`).join('')}</select></label><label>Assessment<select data-mobile-activity>${dates.map((_,i)=>`<option value="${i}" ${i===index?'selected':''}>${kind.toUpperCase()} ${i+1}${period.activityMeta[kind][i].title?' · '+escapeHtml(period.activityMeta[kind][i].title):''}</option>`).join('')}</select></label></div>
      <details class="phone-assessment-details"><summary>Activity details · HPS <span data-mobile-hps-label>${escapeHtml(period[kind+"Hps"][index]||"—")}</span></summary><label>Activity title<textarea rows="1" data-activity-kind="${kind}" data-activity-index="${index}" data-activity-field="title" aria-label="${slot} title" ${disabled}>${safeValue(info.title)}</textarea></label>
      <div class="phone-assessment-meta"><label>Date<input type="date" data-date="${kind}" data-index="${index}" value="${safeValue(calendarDate(dates[index]))}" aria-label="${slot} date" ${disabled}></label><label>HPS<input type="text" inputmode="decimal" data-hps="${kind}" data-index="${index}" value="${safeValue(period[kind+'Hps'][index])}" aria-label="${slot} highest possible score" ${hpsInputState(period[kind+'Hps'][index])} ${disabled}></label></div>
      ${renderActivityRole(section,period,kind,index)}<details class="phone-activity-details"><summary>Topic</summary>${[['topic','Topic']].map(([field,label])=>`<label>${label}<textarea rows="2" data-activity-kind="${kind}" data-activity-index="${index}" data-activity-field="${field}" ${disabled}>${safeValue(info[field])}</textarea></label>`).join('')}</details>
      </details>${bulkPointsButton(kind, index, period.locked, true)}<p class="phone-entry-legend" id="phoneScoreLegend">A absent · M missing = zero. E excused · L late = excluded.</p></div>
      <div class="phone-roster-heading"><h3>Enter scores</h3><p data-mobile-entry-count role="status"></p></div><label class="phone-learner-filter">Find in this roster<input type="search" data-mobile-filter value="${safeValue(mobileFilter)}" autocomplete="off" placeholder="Learner name"></label>
      <ol class="phone-score-list">${rows.map(({learner,index:row})=>`<li class="phone-score-row" data-mobile-row="${row}" data-filter-name="${safeValue(learner.name.toLocaleLowerCase())}"><div class="phone-learner-name"><span>${number[row] || row+1}</span>${learner.name.trim()?`<strong class="phone-learner-title">${escapeHtml(learner.name)}</strong>`:`<label><span class="sr-only">Unnamed learner</span><input class="phone-roster-name" data-name-row="${row}" value="" aria-label="Learner row ${row+1} name" placeholder="Enter learner name" ${disabled}></label>`}<small data-mobile-grade="${row}"></small></div><div class="phone-score-control"><label class="sr-only" for="phone-score-${row}">${slot} score for ${escapeHtml(learner.name.trim()||`learner row ${row+1}`)}</label><input id="phone-score-${row}" type="text" inputmode="decimal" enterkeyhint="next" autocomplete="off" data-score="${kind}" data-row="${row}" data-index="${index}" value="${safeValue(learner[kind][index])}" aria-describedby="phoneScoreLegend phone-error-${row}" ${disabled}><small id="phone-error-${row}" class="phone-score-error"></small>${scoreAdjustmentControl(learner,kind,row,index,period.locked)}</div></li>`).join('')}</ol><p class="phone-no-matches" hidden>No learners match. Clear the roster search to see every row.</p>
      ${period.locked?'<p>Unlock this period in Period options to edit.</p>':'<div class="phone-code-tools" role="group" aria-label="Attendance code for selected score"><span>Selected score</span>'+['A','M','E','L',''].map(code=>`<button type="button" data-mobile-code="${code}" aria-label="${code?'Set '+code+' attendance code':'Clear selected score'}">${code||'Clear'}</button>`).join('')+'</div>'}
      <div class="phone-assessment-pagination">${button('Previous assessment','mobile-previous','button button-secondary',index===0?'disabled':'')}${button('Next assessment','mobile-next','button button-primary',index===dates.length-1?'disabled':'')}</div><p>Changes use the same cloud save as your full grade sheet. Check Save status before switching devices.</p></section>`;
  }

  function refreshMobileEntry(changedRow) {
    const panel=document.querySelector('.phone-entry');
    if(!panel || !currentPeriod())return;
    const period=currentPeriod(),section=currentSection(),kind=mobileEntryKind,index=mobileEntryIndex;
    if(!period[kind+'Dates'].length)return;
    panel.querySelector('[data-mobile-hps-label]').textContent=String(period[kind+'Hps'][index]||'—');
    let entered=0,total=0,visible=0;
    panel.querySelectorAll('[data-mobile-row]').forEach(row=>{
      const rowIndex=Number(row.dataset.mobileRow), learner=period.roster[rowIndex],input=row.querySelector('[data-score]');
      const value=learner[kind][index],hps=period[kind+'Hps'][index];
      const message=scoreIssueMessage(value,hps),invalid=Boolean(message);
      input.classList.toggle('invalid',invalid); input.setAttribute('aria-invalid',String(invalid));
      row.querySelector('.phone-score-error').textContent=message;
      row.dataset.filterName=learner.name.toLocaleLowerCase();
      row.hidden=!row.dataset.filterName.includes(mobileFilter.toLocaleLowerCase()); if(!row.hidden)visible++;
      if (changedRow === undefined || changedRow === rowIndex) {
        row.querySelector('[data-mobile-grade]').textContent=`Reported: ${format(learnerResult(learner,period,section).initial.transmuted,0)} · ${period.locked?'Locked':'Provisional'}`;
      }
      if(learner.name.trim()){total++;if(String(value).trim()!=='')entered++;}
    });
    panel.querySelector('[data-mobile-entry-count]').textContent=`${entered} / ${total} named learners entered`;
    panel.querySelector('.phone-no-matches').hidden=visible>0;
  }

  function studentReportEntry(section, period, periodIndex, learner, rowIndex) {
    return { section, period, periodIndex, learner, rowIndex, result: learnerResult(learner, period, section),
      complete: Boolean(learner.name.trim()) && isLearnerAssessmentComplete(learner, period, section) };
  }

  function renderEditableStudentReport(section, period) {
    const rowIndex = selectedEntryRow(period);
    if (rowIndex === null) return `<section class="editable-student-report empty-state"><h3>No learner rows</h3></section>`;
    const learner = period.roster[rowIndex];
    const entry = studentReportEntry(section, period, activePeriodIndex, learner, rowIndex);
    const { result } = entry;
    const analysis = studentAnalysis(entry);
    const categories = [
      { key: "ww", label: "Written Works" },
      { key: "pt", label: "Performance Tasks" },
      { key: "qa", label: state.calendarMode === "trimester" ? "Term Assessment" : "Quarterly Assessment" }
    ];
    const pct = value => Number.isFinite(value) ? `${format(value, 1)}%` : "—";
    const components = categories.map(cat => `<div class="report-component report-${cat.key}"><strong>${escapeHtml(cat.label)}</strong><span>${pct(result[cat.key].percentage)} · ${Number.isFinite(result[cat.key].weighted) ? `${format(result[cat.key].weighted, 2)} weighted` : "— weighted"}</span><small>${scoreTotal(result[cat.key])} raw / HPS</small></div>`).join("");
    const inputs = `<div class="report-edit-scores"><h4>Edit ${escapeHtml(period.name)} activities and scores</h4><div class="report-score-groups">${categories.map(cat => `<fieldset class="report-score-group report-${cat.key}"><legend>${escapeHtml(cat.label)}</legend><div class="report-score-grid">${learner[cat.key].map((value, index) => {
        const hps = period[cat.key + "Hps"][index];
        const info = period.activityMeta[cat.key][index];
        const date = period[cat.key + "Dates"][index];
        const slot = `${cat.key.toUpperCase()} ${index + 1}`;
        const invalid = Boolean(scoreIssue(value, hps));
        const locked = period.locked ? "disabled" : "";
        const hpsLabel = hps === "" || hps === null || hps === undefined ? "—" : String(hps);
        return `<div class="report-activity-row" data-report-kind="${cat.key}" data-report-index="${index}">
          <div class="report-activity-name"><strong>${slot}</strong>${renderActivityRole(section,period,cat.key,index)}<label>Activity title<textarea class="activity-register-input" rows="1" data-activity-kind="${cat.key}" data-activity-index="${index}" data-activity-field="title" aria-label="${slot} activity title" placeholder="Activity title" ${locked}>${safeValue(info.title)}</textarea></label></div>
          <label>Date<input type="date" data-calendar-date data-date="${cat.key}" data-index="${index}" value="${safeValue(calendarDate(date))}" aria-label="${slot} date" placeholder="Date" ${locked}></label>
          <label>HPS<input type="text" inputmode="decimal" data-hps="${cat.key}" data-index="${index}" value="${safeValue(hps)}" aria-label="${slot} highest possible score" ${hpsInputState(hps)} ${locked}></label>
          <label>Score <small class="score-hps">/ ${escapeHtml(hpsLabel)}</small><input type="text" inputmode="text" autocomplete="off" data-score="${cat.key}" data-row="${rowIndex}" data-index="${index}" value="${safeValue(value)}" aria-label="${slot} score for ${escapeHtml(learner.name.trim() || `Learner ${rowIndex + 1}`)}" aria-invalid="${invalid}" class="${invalid ? "invalid" : ""}" data-mark="${safeValue(String(value).toUpperCase())}" ${locked}>${scoreAdjustmentControl(learner, cat.key, rowIndex, index, period.locked)}</label>
        </div>`;
      }).join("")}</div></fieldset>`).join("")}</div></div>`;
    return `<section class="editable-student-report" aria-label="Editable individual grade report">
      <div class="report-heading"><p>Individual grade report</p><label>Learner name<input data-name-row="${rowIndex}" value="${safeValue(learner.name)}" aria-label="Learner ${rowIndex + 1} name" ${period.locked ? "disabled" : ""}></label><span>${escapeHtml(section.level)} · ${escapeHtml(section.subject)}${section.section ? ` · ${escapeHtml(section.section)}` : ""}</span></div>
      <article class="report-period-card is-current">
        <div data-report-live="grade">${renderReportResultHtml(entry)}</div>
        <div data-report-live="analysis">${renderStudentAnalysis(analysis, entry)}</div>
        <div data-report-live="overview"><div class="report-components">${components}</div>${renderDetailedChart([entry], section)}</div>
        <div data-report-live="ledger">${renderScoreLedgerHtml(period, learner)}</div>
        <div data-report-live="one-export">${renderStudentExport(entry, analysis, 'Save this period PNG')}</div>
        ${renderTeacherRemarks(entry)}
        ${inputs}
      </article>
    </section>`;
  }

  let reportRefreshFrame = 0;
  function refreshEditableStudentReport() {
    cancelAnimationFrame(reportRefreshFrame);
    reportRefreshFrame = requestAnimationFrame(refreshEditableStudentReportNow);
  }
  function refreshEditableStudentReportNow() {
    const report = document.querySelector(".editable-student-report");
    if (!report || !currentPeriod()) return;
    const template = document.createElement("template");
    template.innerHTML = renderEditableStudentReport(currentSection(), currentPeriod());
    template.content.querySelectorAll("[data-report-live]").forEach(fresh => {
      const old = report.querySelector(`[data-report-live="${fresh.dataset.reportLive}"]`);
      if (old && old.innerHTML !== fresh.innerHTML) old.innerHTML = fresh.innerHTML;
    });
    template.content.querySelectorAll('.report-activity-row').forEach(fresh => {
      const input = fresh.querySelector('input[data-score]');
      const current = input && report.querySelector(`.report-score-group input[data-score="${input.dataset.score}"][data-index="${input.dataset.index}"]`);
      if (current) {
        current.closest('.report-activity-row').querySelector('.score-hps').textContent = fresh.querySelector('.score-hps').textContent;
        current.classList.toggle('invalid', input.classList.contains('invalid'));
        current.setAttribute('aria-invalid', input.getAttribute('aria-invalid'));
        current.dataset.mark = input.dataset.mark;
        const oldControl = current.closest('label').querySelector('.score-adjustment');
        const freshControl = fresh.querySelector('.score-adjustment');
        if (oldControl && freshControl) oldControl.outerHTML = freshControl.outerHTML;
      }
    });
  }

  function updateCompletionIndicators() {
    if (currentView !== "record" || !currentPeriod()) return;
    const section = currentSection(), period = currentPeriod();
    const node = document.querySelector("#periodCompletion");
    if (node) node.innerHTML = renderCompletionLabel(period, section, activePeriodIndex);
    const complete = recordCompletion(period).complete;
    const previous = completionSeen.get(period);
    completionSeen.set(period, complete);
    if (previous === false && complete) showSaveToast(`All required entries complete: ${window.CSTRRecordTools.periodLabel(period, section.group, activePeriodIndex, state.calendarMode)}`);
    document.querySelectorAll("[data-period-dot]").forEach(dot => {
      const value = recordCompletion(activeSections()[section.id].periods[Number(dot.dataset.periodDot)]).complete;
      dot.textContent = value ? "✓" : "·";
      dot.setAttribute("aria-label", value ? "Complete" : "In progress");
    });
    const check = document.querySelector('#tommy-sheet-check');
    const details = check?.open ? tommyIssueDetails() : undefined;
    const issues = getPeriodInputIntegrity(period, details), integrity = document.querySelector("#periodIntegrity");
    const gradingIssue = window.CSTRGrading.gradingIssue(section);
    if (integrity) integrity.innerHTML = gradingIssue ? `<p class="integrity-note">${escapeHtml(gradingIssue)}</p>`
      : hasPeriodInputIssues(issues) ? `<p class="integrity-note">Review needed: ${escapeHtml(periodInputIssueMessage(issues))}.</p>` : '';
    if (check) updateTommySheetCheck(check, period, issues, details, gradingIssue);
  }

  function calendarDate(value) {
    const text = String(value || '').trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!match) return '';
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return date.getFullYear() === Number(match[1]) && date.getMonth() === Number(match[2]) - 1 && date.getDate() === Number(match[3]) ? text : '';
  }

  function activityRegisterRows(period=currentPeriod()) {
    return period?['ww','pt','qa'].flatMap(kind=>period[kind+'Hps'].map((_,index)=>({kind,index}))):[];
  }
  function activityRegisterValue(row,col) {
    const period=currentPeriod(),slot=activityRegisterRows(period)[row];if(!slot)return '';
    if(col<2)return period.activityMeta[slot.kind][slot.index][col===0?'title':'topic']||'';
    return period[slot.kind+(col===2?'Dates':'Hps')][slot.index]??'';
  }
  function applyActivityRegisterChanges(changes) {
    const period=currentPeriod(),slots=activityRegisterRows(period);
    if(!period||period.locked)throw new Error('Unlock this grading period before editing the activity register.');
    // Validate the complete rectangle before touching teacher data or scores.
    const plan=changes.map(change=>{
      const slot=slots[change.row];if(!slot||!Number.isInteger(change.col)||change.col<0||change.col>3)throw new Error('Choose cells inside the activity register.');
      let value=String(change.value??'');const label=`${slot.kind.toUpperCase()} ${slot.index+1}`;
      if(change.col===2){
        value=value.trim();
        const slash=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
        if(slash)value=`${slash[3]}-${slash[1].padStart(2,'0')}-${slash[2].padStart(2,'0')}`;
        if(value&&!calendarDate(value))throw new Error(`${label} date: use YYYY-MM-DD or MM/DD/YYYY and a real calendar date. No cells were pasted.`);
      }
      if(change.col===3){value=value.trim();if(invalidMaximum(value))throw new Error(`${label} HPS: enter a positive number or leave it blank. No cells were pasted.`);}
      return {...change,...slot,value};
    });
    commitHpsField(document.activeElement);commitActiveFieldEdit();
    let changed=false;
    for(const {row,col,kind,index,value} of plan){
      if(String(activityRegisterValue(row,col))===value)continue;
      if(col<2)period.activityMeta[kind][index][col===0?'title':'topic']=value;
      else if(col===2)period[kind+'Dates'][index]=value;
      else adjustRecordHps(period,kind,index,period[kind+'Hps'][index],value);
      changed=true;
    }
    if(!changed)return;
    // One undo entry / logical save operation for the whole pasted rectangle.
    markStateDirty();render();
  }
  activityRegisterGrid=window.CSTRActivityGrid?.mount(app,{
    context:()=>({key:`${state.calendarMode}:${activeSectionId}:${activePeriodIndex}`,locked:!currentPeriod()||currentPeriod().locked}),
    read:activityRegisterValue,apply:applyActivityRegisterChanges,status:setStatus,
    activate(){commitHpsField(document.activeElement);commitActiveFieldEdit();commitPendingBulkFill();clearSelection();}
  });

  function scoreAdjustmentControl(learner, kind, row, index, locked) {
    const ledger = learner.scoreAdjustments?.[kind]?.[index];
    const total = (ledger?.entries || []).reduce((sum, e) => sum + e.points, 0);
    const totalText = addedPointsText(ledger?.entries || []);
    const reason = (ledger?.entries || []).map(e => `+${addedPointsText([e])}: ${e.reason}`).join('; ');
    const label = `${total ? 'Manage added points for' : 'Add points to'} ${learner.name || 'learner ' + (row + 1)}, ${kind.toUpperCase()} ${index + 1}`;
    const title = total ? `${reason}. Click + to add more or cancel added points.` : 'Add points with a reason';
    return `<span class="score-adjustment"><button type="button" class="score-plus" data-action="add-score-points" data-kind="${kind}" data-row="${row}" data-index="${index}" ${locked ? 'disabled' : ''} aria-label="${escapeHtml(label)}" title="${escapeHtml(title)}"><span aria-hidden="true">+</span></button>${total ? `<small class="score-plus-note" title="${escapeHtml(reason)}" aria-label="${escapeHtml('Added ' + totalText + ' points. ' + reason)}">+${totalText}*</small>` : ''}</span>`;
  }

  function bulkPointsButton(kind, index, locked, showLabel = false) {
    const label = `Add points in bulk for ${kind.toUpperCase()} ${index + 1}`;
    return `<button type="button" class="${showLabel ? 'button button-secondary' : 'col-btn'} bulk-points-button" data-action="add-bulk-points" data-kind="${kind}" data-index="${index}" aria-label="${label}" title="${label}" ${locked ? 'disabled' : ''}>${showLabel ? '+ Add points in bulk' : '+ Points'}</button>`;
  }

  function openBulkPoints(trigger) {
    commitActiveFieldEdit();
    const period = currentPeriod(), { kind } = trigger.dataset, index = Number(trigger.dataset.index);
    if (!period || period.locked) return;
    const title = period.activityMeta[kind][index].title;
    const hps = period[kind + 'Hps'][index];
    const hasHps = window.CSTRGrading.numberOrNull(hps) > 0;
    const dialog = document.createElement('dialog');
    dialog.className = 'modal points-dialog';
    dialog.setAttribute('aria-labelledby', 'bulkPointsTitle');
    dialog.innerHTML = `<form novalidate>
      <h2 id="bulkPointsTitle">Add points in bulk</h2>
      <p><strong>${kind.toUpperCase()} ${index + 1}${title ? ' · ' + escapeHtml(title) : ''}</strong> · HPS ${hasHps ? escapeHtml(String(hps)) : '—'}</p>
      <p>Apply the same points and reason to eligible scores across the entire roster.</p>
      <label>Points per learner<input name="points" type="text" inputmode="decimal" required ${hasHps ? '' : 'disabled'}></label>
      <label>Reason<textarea name="reason" rows="3" maxlength="500" required ${hasHps ? '' : 'disabled'}></textarea></label>
      <p class="bulk-points-preview" role="status"></p><p class="points-error" role="alert"></p>
      <div class="stack-actions"><button type="button" class="button" data-points-cancel>Close</button><button type="submit" class="button button-primary" disabled>Apply points</button></div>
    </form>`;
    const form = dialog.querySelector('form');
    const { points, reason } = form.elements;
    const apply = form.querySelector('[type="submit"]');
    const preview = form.querySelector('.bulk-points-preview'), error = form.querySelector('.points-error');
    const close = form.querySelector('[data-points-cancel]');
    const tools = window.CSTRRecordTools;
    const refresh = () => {
      apply.disabled = true;
      preview.textContent = '';
      error.textContent = hasHps ? '' : 'Set a positive HPS for this activity first.';
      if (!hasHps || !points.value.trim()) return;
      try {
        const { count, skipped } = tools.previewBulkPoints(period, kind, index, points.value);
        const notes = [
          skipped.noNumericScore && `${skipped.noNumericScore} without a valid numeric score`,
          skipped.aboveHps && `${skipped.aboveHps} would exceed HPS`,
          skipped.precision && `${skipped.precision} would exceed Excel’s score precision`
        ].filter(Boolean);
        preview.textContent = `${count} learner${count === 1 ? '' : 's'} eligible.${notes.length ? ' Skipped: ' + notes.join(', ') + '.' : ''}`;
        apply.textContent = count ? `Apply to ${count} learner${count === 1 ? '' : 's'}` : 'Apply points';
        apply.disabled = !count || !reason.value.trim();
      } catch (e) { error.textContent = e.message; }
    };
    form.addEventListener('input', refresh);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (apply.disabled) return;
      try {
        if (period !== currentPeriod()) throw new Error('The selected period changed. Reopen this dialog.');
        const { count } = tools.addBulkPoints(period, kind, index, points.value, reason.value, currentUserEmail());
        markStateDirty();
        dialog.close();
        render();
        showSaveToast(`Points added to ${count} learner${count === 1 ? '' : 's'} with the recorded reason.`);
      } catch (e) { error.textContent = e.message; }
    });
    close.onclick = () => dialog.close();
    for (const type of ['keydown', 'copy', 'cut', 'paste']) dialog.addEventListener(type, event => event.stopPropagation());
    dialog.addEventListener('close', () => { dialog.remove(); trigger.focus({ preventScroll: true }); });
    refresh();
    document.body.append(dialog);
    dialog.showModal();
    (hasHps ? points : close).focus();
  }

  function openScoreAdjustment(trigger, cancelMode = false) {
    commitActiveFieldEdit();
    const period = currentPeriod(), kind = trigger.dataset.kind, row = Number(trigger.dataset.row), index = Number(trigger.dataset.index);
    const learner = period?.roster[row];
    if (!learner || period.locked || getRowCategory(learner)) { showSaveToast('This score is not editable.', 'error'); return; }
    const ledger = learner.scoreAdjustments?.[kind]?.[index];
    const hasPoints = Boolean(ledger?.entries?.length);
    if (cancelMode && !hasPoints) { showSaveToast('There are no active added points to cancel.', 'error'); return; }
    const valid = learner[kind][index] !== '' && learner[kind][index] != null && Number.isFinite(Number(learner[kind][index])) && Number(learner[kind][index]) >= 0;
    const maximum = Number(period[kind + 'Hps'][index]), remaining = maximum - Number(learner[kind][index]);
    const dialog = document.createElement('dialog');
    dialog.className = 'modal points-dialog'; dialog.setAttribute('aria-label', cancelMode ? 'Cancel added points' : 'Add score points with a reason');
    const score = learner[kind][index] === '' || learner[kind][index] == null ? 'Blank' : learner[kind][index];
    dialog.innerHTML = `<form novalidate><h2>${cancelMode ? 'Cancel added points' : 'Add score points'}</h2><p>${escapeHtml(learner.name || 'Unnamed learner')} · ${kind.toUpperCase()} ${index + 1}</p><p>Current score: <strong>${safeValue(score)}</strong> / ${safeValue(period[kind + 'Hps'][index] || 'No HPS')}${hasPoints ? ` · Original raw score: <strong>${safeValue(ledger.raw)}</strong>` : ''}</p>${cancelMode ? '<p>Restore the raw score. Cancelled additions remain in the report history.</p>' : '<label>Points to add<input name="points" type="number" inputmode="decimal" min="0.00000001" step="any" required></label>'}<label>${cancelMode ? 'Cancellation note (optional)' : 'Reason (required)'}<textarea name="reason" rows="3" maxlength="500" ${cancelMode ? '' : 'required'}></textarea></label><p class="points-error" role="alert"></p><div class="stack-actions"><button type="button" class="button" data-points-cancel>Close</button>${!cancelMode && hasPoints ? '<button type="button" class="button button-danger" data-points-remove>Cancel added points</button>' : ''}<button type="submit" class="button ${cancelMode ? 'button-danger' : 'button-primary'}" ${!cancelMode && (!valid || !Number.isFinite(maximum) || remaining <= 0) ? 'disabled' : ''}>${cancelMode ? 'Restore raw score' : 'Apply points'}</button></div></form>`;
    const error = dialog.querySelector('.points-error');
    if (!cancelMode && !valid) error.textContent = 'Enter a numeric raw score first. Attendance codes and blanks cannot receive points.';
    else if (!cancelMode && remaining <= 0) error.textContent = 'This score is at or above HPS. You can still cancel its added points.';
    const finish = remove => {
      try {
        if (period !== currentPeriod()) throw new Error('The selected period changed. Reopen this dialog.');
        const reason = dialog.querySelector('[name="reason"]').value.trim();
        if (remove) window.CSTRRecordTools.removePoints(period, kind, row, index, reason || 'Added points cancelled by the teacher');
        else window.CSTRRecordTools.addPoints(period, kind, row, index, dialog.querySelector('[name="points"]').value, reason, currentUserEmail());
        markStateDirty(); dialog.close(); render();
        showSaveToast(remove ? 'Added points cancelled. Raw score restored; history retained.' : 'Points added with a recorded reason.');
      } catch (e) { error.textContent = e.message; }
    };
    dialog.querySelector('form').addEventListener('submit', event => { event.preventDefault(); finish(cancelMode); });
    dialog.querySelector('[data-points-cancel]').onclick = () => dialog.close();
    dialog.querySelector('[data-points-remove]')?.addEventListener('click', () => finish(true));
    for (const type of ['keydown', 'copy', 'cut', 'paste']) dialog.addEventListener(type, event => event.stopPropagation());
    dialog.addEventListener('close', () => { dialog.remove(); document.querySelector(`.score-plus[data-kind="${kind}"][data-row="${row}"][data-index="${index}"]`)?.focus(); });
    document.body.append(dialog); dialog.showModal(); dialog.querySelector(cancelMode || !valid || remaining <= 0 ? '[name="reason"]' : '[name="points"]').focus();
  }

  // Use the browser calendar, which opens on today's real device date when empty.
  app.addEventListener('click', event => {
    const field = event.target.closest('input[data-calendar-date]');
    if (field && !field.disabled) { try { field.showPicker?.(); } catch (_) {} }
  });
  app.addEventListener('keydown', event => {
    const field = event.target.closest('input[data-calendar-date]');
    if (!field) return;
    event.stopPropagation();
    if (['Tab', 'Escape'].includes(event.key)) return;
    // Preserve native calendar arrow navigation and prevent free-text date entry.
    if (/^\d$/.test(event.key) || (event.ctrlKey && event.key.toLowerCase() === 'v')) event.preventDefault();
    if (['Enter', ' '].includes(event.key)) { event.preventDefault(); try { field.showPicker?.(); } catch (_) {} }
  });
  app.addEventListener('paste', event => { if (event.target.matches('input[data-calendar-date]')) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);


  function renderBulkColumnControl(kind, label, count, locked) {
    return `<div class="bulk-column-control"><strong>${label}</strong><label class="sr-only" for="${kind}ColumnCount">Number of ${label} columns</label><input id="${kind}ColumnCount" type="number" min="1" max="50" value="1" data-column-count="${kind}" aria-label="Number of ${label} columns" ${locked ? "disabled" : ""}><button type="button" class="col-btn col-btn-wide" data-action="bulk-add-col" data-kind="${kind}" title="Add columns" ${locked ? "disabled" : ""}>Add</button><button type="button" class="col-btn col-btn-wide" data-action="bulk-remove-col" data-kind="${kind}" title="Remove last columns" ${locked ? "disabled" : ""}>Remove</button><small>${count} active</small></div>`;
  }

  function renderRecordTable(section, period, concealed = false) {
    const dateHeaders = (kind, values, labels = []) => values.map((value, index) => {
      const label = labels[index] ? `<span>${labels[index]}</span>` : "";
      const borderClass = (index === 0 && kind === "pt") ? "border-start-pt" : (index === 0 && kind === "qa") ? "border-start-qa" : "";
      return `<th scope="col" class="activity-date-cell ${borderClass}">${label}<input class="activity-date" type="date" data-calendar-date data-date="${kind}" data-index="${index}" value="${safeValue(calendarDate(value))}" aria-label="${kind.toUpperCase()} activity ${index + 1} date" ${period.locked ? "disabled" : ""}></th>`;
    }).join("");
    const hpsInputs = (kind, values) => values.map((value, index) => {
      const borderClass = (index === 0 && kind === "pt") ? "border-start-pt" : (index === 0 && kind === "qa") ? "border-start-qa" : "";
      return `<td class="${borderClass}"><input type="text" inputmode="decimal" data-hps="${kind}" data-index="${index}" value="${safeValue(value)}" aria-label="${kind.toUpperCase()} ${index + 1} highest possible score" ${hpsInputState(value)} ${period.locked ? "disabled" : ""}></td>`;
    }).join("");
    const { numbering } = computeLearnerNumbering(period.roster);

    const wwLen = period.wwDates.length;
    const ptLen = period.ptDates.length;
    const qaLen = period.qaDates.length;
    const examOptions = window.CSTRGrading.componentOptions(section,period,"qa");
    const qaLabels = period.qaHps.map((_,index) => {
      if (section.weights[2] === 0) return "No exam component";
      const group = examOptions.groups.find(group=>group.id===examOptions.roles[index]);
      return group ? `${group.id.toUpperCase()} (group ${Math.round(group.share*100)}%)` : "Choose exam group";
    });

    const sectionLocked = sectionHasLockedPeriod(section);
    const rows = period.roster.map((learner, rowIndex) => renderLearnerRow(learner, rowIndex, period, section, numbering[rowIndex], period.locked)).join("");

    return `<div class="table-wrap" role="region" aria-label="Scrollable grade sheet" tabindex="${concealed ? "-1" : "0"}" ${concealed ? "hidden" : ""}><table class="record-table compact-record"><caption class="sr-only">Scores, highest possible scores, and calculated grades for ${escapeHtml(section.subject)}. Attendance codes and editing guidance are in Grade sheet help.</caption><thead>
      <tr class="component-row">
        <th class="number-cell" scope="col" rowspan="3">#</th>
        <th class="name-cell" scope="col" rowspan="3">Learner name</th>
        <th class="component-header component-ww" scope="colgroup" colspan="${wwLen + 3}">
          <span class="component-title">Written Works</span> <small class="component-weight">(${section.weights[0]}%)</small>
          <button type="button" class="col-btn" data-action="add-col" data-kind="ww" title="Add Written Work column" aria-label="Add Written Work column" ${period.locked ? "disabled" : ""}>+</button>
          <button type="button" class="col-btn" data-action="remove-col" data-kind="ww" title="Remove Written Work column" aria-label="Remove Written Work column" ${period.locked ? "disabled" : ""}>-</button>
        </th>
        <th class="component-header component-pt border-start-pt" scope="colgroup" colspan="${ptLen + 3}">
          <span class="component-title">Performance Tasks</span> <small class="component-weight">(${section.weights[1]}%)</small>
          <button type="button" class="col-btn" data-action="add-col" data-kind="pt" title="Add Performance Task column" aria-label="Add Performance Task column" ${period.locked ? "disabled" : ""}>+</button>
          <button type="button" class="col-btn" data-action="remove-col" data-kind="pt" title="Remove Performance Task column" aria-label="Remove Performance Task column" ${period.locked ? "disabled" : ""}>-</button>
        </th>
        <th class="component-header component-qa border-start-qa" scope="colgroup" colspan="${qaLen + 3}">
          <span class="component-title">${state.calendarMode === "trimester" ? "Term Assessment" : "Quarterly Assessment"}</span> <small class="component-weight">(${section.weights[2]}%)</small>
          <button type="button" class="col-btn" data-action="add-col" data-kind="qa" title="Add assessment column" aria-label="Add assessment column" ${period.locked ? "disabled" : ""}>+</button>
          <button type="button" class="col-btn" data-action="remove-col" data-kind="qa" title="Remove assessment column" aria-label="Remove assessment column" ${period.locked ? "disabled" : ""}>-</button>
        </th>
        <th class="initial-header" scope="col" rowspan="3">Initial<br>Grade</th>
        ${`<th class="transmuted-header" scope="col" rowspan="3">${usesTransmutation(section) ? "Transmuted" : "Reported"}<br>Grade</th>`}
        <th class="descriptor-header" scope="col" rowspan="3">Qualitative<br>Descriptor</th>
      </tr>
      <tr class="activity-row">
        ${dateHeaders("ww", period.wwDates)}<th class="component-summary component-ww" scope="col">Total WW</th><th class="component-summary component-ww" scope="col">PS</th><th class="component-summary component-ww" scope="col">WS<br>(${section.weights[0]}%)</th>
        ${dateHeaders("pt", period.ptDates)}<th class="component-summary component-pt" scope="col">Total PT</th><th class="component-summary component-pt" scope="col">PS</th><th class="component-summary component-pt" scope="col">WS<br>(${section.weights[1]}%)</th>
        ${dateHeaders("qa", period.qaDates, qaLabels)}<th class="component-summary component-qa" scope="col">Total QA</th><th class="component-summary component-qa" scope="col">PS</th><th class="component-summary component-qa" scope="col">WS<br>(${section.weights[2]}%)</th>
      </tr>
      <tr class="hps-row">
        <th colspan="${wwLen}" scope="row">Highest Possible Scores (HPS)</th><th class="component-summary component-ww">Raw / HPS</th><th class="component-summary component-ww">Percent</th><th class="component-summary component-ww">Weighted</th>
        <th colspan="${ptLen}" scope="row" class="border-start-pt">Highest Possible Scores (HPS)</th><th class="component-summary component-pt">Raw / HPS</th><th class="component-summary component-pt">Percent</th><th class="component-summary component-pt">Weighted</th>
        <th colspan="${qaLen}" scope="row" class="border-start-qa">Highest Possible Scores (HPS)</th><th class="component-summary component-qa">Raw / HPS</th><th class="component-summary component-qa">Percent</th><th class="component-summary component-qa">Weighted</th>
      </tr>
      <tr class="hps-input-row">
        <th class="number-cell" aria-hidden="true"></th><th class="name-cell" scope="row">Enter HPS</th>
        ${hpsInputs("ww", period.wwHps)}<td colspan="3">&nbsp;</td>
        ${hpsInputs("pt", period.ptHps)}<td colspan="3">&nbsp;</td>
        ${hpsInputs("qa", period.qaHps)}<td colspan="3">&nbsp;</td><td colspan="3">&nbsp;</td>
      </tr>
      </thead><tbody>${rows}</tbody></table></div>`;
  }

  function renderActivityRole(section, period, kind, index, compact = false) {
    const options = window.CSTRGrading.componentOptions(section, period, kind);
    if (section.weights[["ww","pt","qa"].indexOf(kind)] === 0) return compact ? "" : "<small>Not counted in the grade</small>";
    if (!options.groups) return "";
    const current = options.roles[index];
    return `<label><span${compact ? ' class="sr-only"' : ''}>Assessment group</span><select data-activity-kind="${kind}" data-activity-index="${index}" data-activity-field="role" aria-label="${kind.toUpperCase()} ${index+1} assessment group" ${period.locked ? "disabled" : ""}><option value="">Choose group</option>${options.groups.map(group=>`<option value="${group.id}" ${current===group.id?"selected":""}>${escapeHtml(group.id.toUpperCase())} (${Math.round(group.share*100)}%)</option>`).join("")}</select></label>`;
  }

  function renderActivityRegister(section, period) {
    let registerRow=0;
    const rows = ['ww', 'pt', 'qa'].flatMap(kind => period[`${kind}Hps`].map((hps, index) => {
      const info = period.activityMeta[kind][index];
      const number = `${kind.toUpperCase()} ${index + 1}`;
      const disabled = period.locked ? "disabled" : "";
      const row=registerRow++,cell=col=>`role="gridcell" data-register-cell data-register-row="${row}" data-register-col="${col}" tabindex="-1"`;
      return `<tr><th scope="row" class="register-score-column"><div class="register-score-slot"><button type="button" class="register-select-heading" data-register-select-row="${row}" aria-label="Select ${number} activity row" aria-pressed="false">${number}</button>${bulkPointsButton(kind, index, period.locked)}</div>${renderActivityRole(section, period, kind, index, true)}</th>
        <td ${cell(0)}><textarea class="activity-register-input" rows="1" data-activity-kind="${kind}" data-activity-index="${index}" data-activity-field="title" placeholder="Activity title" aria-label="${number} title" ${disabled}>${safeValue(info.title)}</textarea></td>
        <td ${cell(1)}><textarea class="activity-register-input" rows="1" data-activity-kind="${kind}" data-activity-index="${index}" data-activity-field="topic" placeholder="Topic" aria-label="${number} topic" ${disabled}>${safeValue(info.topic)}</textarea></td>
        <td ${cell(2)}>${period[`${kind}Dates`][index] && !calendarDate(period[`${kind}Dates`][index]) ? `<small class="legacy-date">${safeValue(period[`${kind}Dates`][index])}</small>` : ""}<input type="date" data-calendar-date data-date="${kind}" data-index="${index}" value="${safeValue(calendarDate(period[`${kind}Dates`][index]))}" aria-label="${number} date" ${disabled}></td>
        <td ${cell(3)}><input type="text" inputmode="decimal" data-hps="${kind}" data-index="${index}" value="${safeValue(hps)}" aria-label="${number} highest possible score" ${hpsInputState(hps)} ${disabled}></td></tr>`;
    })).join("");
    const headings=['Activity title','Topic','Date','HPS'].map((label,col)=>`<th scope="col"><button type="button" class="register-select-heading" data-register-column="${col}" aria-label="Select ${label} column" aria-pressed="false">${label}</button></th>`).join('');
    return `<section class="activity-register" aria-labelledby="activityRegisterTitle"><div class="activity-register-heading"><h3 id="activityRegisterTitle">${state.calendarMode === "trimester" ? "Term" : "Quarter"} activity register</h3></div><div class="register-clipboard-tools" role="group" aria-label="Activity register clipboard"><button type="button" data-register-command="copy">Copy</button><button type="button" data-register-command="paste" ${period.locked?'disabled':''}>Paste</button><button type="button" data-register-command="clear" ${period.locked?'disabled':''}>Clear cells</button><button type="button" data-register-extend aria-pressed="false">Select range</button><span data-register-selection role="status" aria-live="polite">Select cells, rows or columns</span></div><p class="register-clipboard-help" id="registerClipboardHelp">Drag cells or Shift+click. Click row or column headings to select them. On touch, use Select range then tap the last cell. Ctrl/Command+C copies; Ctrl/Command+V pastes. Dates: YYYY-MM-DD or MM/DD/YYYY.</p><div class="activity-register-scroll"><table role="grid" aria-label="Activity register" aria-multiselectable="true" aria-readonly="${period.locked}" aria-describedby="registerClipboardHelp"><caption class="sr-only">Activity title, topic, date, and HPS for ${escapeHtml(section.subject)} ${escapeHtml(period.name)}</caption><thead><tr><th scope="col" class="register-score-column"><button type="button" class="register-select-heading" data-register-select-all aria-label="Select all activity register cells">Score column</button></th>${headings}</tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }

  function renderLearnerRow(learner, rowIndex, period, section, numDisplay, periodLocked) {
    const cat = getRowCategory(learner);
    const catClass = cat ? `row-category row-category-${cat}` : "";
    const cellsDisabled = cat || period.locked;
    const learnerLabel = escapeHtml(String(learner.name || "").trim() || `Learner ${rowIndex + 1}`);

    const scoreInputs = (kind, values, hpsValues) => values.map((value, index) => {
      const tdBorderClass = (index === 0 && kind === "pt") ? "border-start-pt" : (index === 0 && kind === "qa") ? "border-start-qa" : "";
      const codeValue = typeof value === "string" ? value.trim().toUpperCase() : "";
      const invalidMessage = cat ? "" : scoreIssueMessage(value, hpsValues[index]);
      const invalidScore = Boolean(invalidMessage);
      const inputClasses = [invalidScore ? "invalid" : "", isAttendanceCode(value) ? "code-cell" : "", codeValue === "M" ? "code-cell-missing" : ""].filter(Boolean).join(" ");
      const kindLabel = kind === "ww" ? "Written Work" : kind === "pt" ? "Performance Task" : "Assessment";
      return `<td class="${tdBorderClass}"><div class="score-entry"><input class="${inputClasses}" type="text" inputmode="text" autocomplete="off" data-score="${kind}" data-row="${rowIndex}" data-index="${index}" value="${safeValue(cat ? "" : value)}" ${cellsDisabled ? 'disabled tabindex="-1"' : ''} title="${invalidMessage || "Enter a numeric score, or A (Absent, scored 0/HPS), E (Excused, excluded), L (Late, excluded), M (Missing, no excuse, scored 0/HPS)"}" aria-invalid="${invalidScore}" aria-label="${learnerLabel}, ${kindLabel} ${index + 1}${invalidMessage ? `, ${invalidMessage}` : ""}" data-mark="${safeValue(codeValue)}">${cat ? "" : scoreAdjustmentControl(learner, kind, rowIndex, index, period.locked)}</div></td>`;
    }).join("");
    const result = learnerResult(cat ? {
      ww: learner.ww.map(() => ""),
      pt: learner.pt.map(() => ""),
      qa: learner.qa.map(() => "")
    } : learner, period, section);
    const deleteRowBtn = cat ? "" : `<button type="button" class="row-delete-btn" data-action="delete-roster-row" data-row="${rowIndex}" title="${periodLocked ? "Unlock this grading period to delete rows" : "Remove this learner row from this grading period only"}" aria-label="Delete learner ${rowIndex + 1} row" ${periodLocked ? "disabled" : ""}>${icon("trash")}</button>`;
    return `<tr class="${catClass}" data-learner-row="${rowIndex}"><th class="number-cell" scope="row">${numDisplay !== undefined ? numDisplay : ""}</th><td class="name-cell"><div class="name-cell-inner"><textarea class="text-input" rows="1" data-name-row="${rowIndex}" title="${learnerLabel}" aria-label="${learnerLabel} name" ${period.locked ? "disabled" : ""}>${safeValue(learner.name)}</textarea>${deleteRowBtn}</div></td>${scoreInputs("ww", learner.ww, period.wwHps)}${summaryCells(result, "ww")}${scoreInputs("pt", learner.pt, period.ptHps)}${summaryCells(result, "pt")}${scoreInputs("qa", learner.qa, period.qaHps)}${summaryCells(result, "qa")}<td class="summary-cell initial-cell summary-initial">${format(result.initial.rounded, 3)}</td><td class="summary-cell transmuted-cell summary-transmuted">${format(result.initial.transmuted, 0)}</td><td class="summary-cell descriptor-cell summary-descriptor">${renderSheetGradeStatus(learner, result)}</td></tr>`;
  }

  function learnerResult(learner, period, section) {
    const result = window.CSTRGrading.calculateLearner(learner, period, section);
    if (!String(learner.name || "").trim() || getRowCategory(learner)) {
      result.initial = { precise: null, rounded: null, transmuted: null, descriptor: "—" };
    }
    return result;
  }

  function formatScore(value) {
    if (!Number.isFinite(value)) return "—";
    return Number.isInteger(value) ? String(value) : value.toFixed(2);
  }

  function scoreTotal(component) {
    return component.used ? `${formatScore(component.rawTotal)} / ${formatScore(component.hpsTotal)}` : "—";
  }

  function summaryCells(result, kind) {
    const component = result[kind];
    return `<td class="summary-cell component-total summary-${kind}-total">${scoreTotal(component)}</td><td class="summary-cell summary-${kind}-ps">${format(component.percentage, 3)}</td><td class="summary-cell summary-${kind}-ws">${format(component.weighted, 3)}</td>`;
  }

  function nextPeriodName(section, count) {
    if (state.calendarMode === "trimester") return trimesterTermNames(section)[count] || `Term ${count + 1}`;
    const jhs = ["1st Grading", "2nd Grading", "3rd Grading", "4th Grading"];
    const shs = ["1st Quarter, 1st Semester", "2nd Quarter, 1st Semester", "1st Quarter, 2nd Semester", "2nd Quarter, 2nd Semester"];
    const choices = section.group === "JHS" ? jhs : shs;
    return choices[count] || `Additional Grading Period ${count + 1}`;
  }

  function addPeriod() {
    const section = currentSection();
    const periods = activeSections()[section.id].periods;
    if (state.calendarMode === "trimester" && periods.length >= trimesterTermNames(section).length) return;
    const period = initialPeriod(section, state.calendarMode);
    if (state.calendarMode === "trimester") {
      const usedTerms = new Set(periods.map((entry, index) => entry.term || index + 1));
      const term = trimesterTermNames(section).findIndex((_, index) => !usedTerms.has(index + 1)) + 1;
      period.term = term;
      period.name = nextPeriodName(section, term - 1);
      periods.push(period);
      periods.sort((left, right) => left.term - right.term);
      activePeriodIndex = periods.indexOf(period);
      markStateDirty();
      render();
      return;
    }
    const ordinal = Math.max(...periods.map((p, i) => section.group === "SHS"
      ? ((p.semester || Math.floor(i / 2) + 1) - 1) * 2 + (p.quarter || i % 2 + 1)
      : (p.quarter || i + 1)));
    period.name = nextPeriodName(section, ordinal);
    period.quarter = section.group === "SHS" ? ordinal % 2 + 1 : ordinal + 1;
    period.semester = section.group === "SHS" ? Math.floor(ordinal / 2) + 1 : 0;
    periods.push(period);
    activePeriodIndex = periods.length - 1;
    markStateDirty();
    render();
  }

  // Locking a quarter protects it from accidental edits or typos once its
  // grades are finalized: every input in that period (names, dates, HPS,
  // scores, columns) becomes read-only and it can't be deleted, until it's
  // unlocked again.
  function toggleLockPeriod() {
    const period = currentPeriod();
    if (!period) return;
    if (!period.locked) {
      const issues = getPeriodInputIntegrity(period);
      const setupIssue = window.CSTRGrading.gradingIssue(currentSection());
      if (setupIssue || hasPeriodInputIssues(issues)) {
        const message = setupIssue || `Correct ${periodInputIssueMessage(issues)} before locking this grading period.`;
        setStatus(message, "error");
        showSaveToast(message, "error");
        return;
      }
    }
    period.locked = !period.locked;
    markStateDirty();
    render();
    setStatus(period.locked
      ? `Locked "${period.name}". It's now protected from edits and deletion until you unlock it.`
      : `Unlocked "${period.name}". It can be edited again.`);
  }

  // Opens a type-to-confirm modal instead of deleting right away — a
  // one-tap confirm was too easy to hit by accident given how much data
  // (every learner name/score under this quarter) a delete wipes out.
  function requestDeletePeriod() {
    const period = currentPeriod();
    if (!period) return;
    if (period.locked) {
      setStatus("This grading period is locked — unlock it first before deleting.", "error");
      return;
    }
    const periods = activeSections()[currentSection().id].periods;
    if (periods.length <= 1) {
      setStatus("Keep at least one grading period.", "error");
      return;
    }
    document.querySelector(".modal-backdrop")?.remove();
    const modal = document.createElement("div");
    modal.className = "modal-backdrop";
    modal.innerHTML = `<section class="modal delete-confirmation" role="dialog" aria-modal="true" aria-labelledby="deletePeriodTitle">
      <div class="section-heading"><div><p class="eyebrow">Grading period</p><h2 id="deletePeriodTitle">Delete this quarter?</h2></div>${button(icon("close"), "close-modal", "icon-button", 'aria-label="Close"')}</div>
      <p>This permanently removes <strong>${escapeHtml(period.name)}</strong>, including every learner name and score entered under it. A session checkpoint is kept; download a backup first for durable recovery.</p>
      <label class="delete-confirmation-label">Type <strong>DELETE</strong> to confirm
        <input id="deletePeriodConfirmation" autocomplete="off" spellcheck="false" aria-label="Type DELETE to confirm quarter deletion">
      </label>
      <div class="stack-actions delete-confirmation-actions">${button("Cancel", "close-modal", "button button-secondary")} ${button("Delete Quarter", "confirm-delete-period", "button button-danger")}</div>
    </section>`;
    document.body.append(modal);
    modal.querySelector("#deletePeriodConfirmation")?.focus();
  }

  function deletePeriod() {
    const section = currentSection();
    const periods = activeSections()[section.id].periods;
    const period = currentPeriod();
    if (!period) return;
    if (period.locked) {
      setStatus("This grading period is locked — unlock it first before deleting.", "error");
      return;
    }
    if (periods.length <= 1) {
      setStatus("Keep at least one grading period.", "error");
      return;
    }
    const confirmation = document.querySelector("#deletePeriodConfirmation")?.value.trim().toUpperCase();
    if (confirmation !== "DELETE") {
      showSaveToast("Type DELETE to confirm this deletion.", "error");
      return;
    }

    const deletedName = period.name;
    periods.splice(activePeriodIndex, 1);
    activePeriodIndex = Math.max(0, Math.min(activePeriodIndex, periods.length - 1));
    document.querySelector(".modal-backdrop")?.remove();
    markStateDirty();
    render();
    setStatus(`Deleted grading period "${deletedName}".`);
    showSaveToast("Grading period deleted. Autosave is queued.", "info");
  }

  // Adds more empty name slots to the CURRENT grading period only. Every period
  // keeps its own roster, so a learner who joins or leaves partway through the
  // year never changes the lists of the other periods. New rows use this
  // period's own WW/PT/QA column counts, so the same scoring math (HPS,
  // weights, percentages) applies to them exactly like every other row.
  function addRosterSlots(amount) {
    if (!Number.isInteger(amount) || amount <= 0) return;
    const section = currentSection();
    const period = currentPeriod();
    if (!period) return;
    if (period.locked) {
      setStatus("This grading period is locked. Unlock it to add learner rows.", "error");
      return;
    }
    const wwLen = period.wwDates.length;
    const ptLen = period.ptDates.length;
    const qaLen = period.qaDates.length;
    for (let i = 0; i < amount; i += 1) {
      period.roster.push({ name: "", ww: Array(wwLen).fill(""), pt: Array(ptLen).fill(""), qa: Array(qaLen).fill("") });
    }
    // rosterSize is only the starting row count for brand-new periods; keep it at
    // the largest roster so a period added later has room for the whole class.
    section.rosterSize = Math.max(section.rosterSize || 0, period.roster.length);
    markStateDirty();
    render();
    setStatus(`Added ${amount} more name slot${amount === 1 ? "" : "s"} to ${period.name}. Other grading periods are unchanged.`);
  }

  // Removes one name slot from the CURRENT grading period only (e.g. a learner
  // who stopped attending in the 2nd grading is removed from the 2nd grading
  // list while her 1st grading row and grades stay untouched). Asks for
  // confirmation when the row holds a name or scores.
  function deleteRosterRow(rowIndex) {
    const period = currentPeriod();
    if (!period || !period.roster.length) return;
    if (rowIndex < 0 || rowIndex >= period.roster.length) return;
    if (period.roster.length <= 1) {
      setStatus("Keep at least one name slot in the roster.", "error");
      return;
    }
    if (period.locked) {
      setStatus("This grading period is locked. Unlock it to delete learner rows.", "error");
      return;
    }

    const learner = period.roster[rowIndex];
    if (getRowCategory(learner)) { setStatus("Category headings cannot be deleted.", "error"); return; }
    const learnerName = (learner.name || "").trim();
    const rowHasData = learnerName || [...learner.ww, ...learner.pt, ...learner.qa].some((value) => String(value).trim() !== "");
    if (rowHasData) {
      const confirmMsg = learnerName
        ? `Remove "${learnerName}" from ${period.name}? Only this grading period is affected — the same learner in your other grading periods stays as it is. A session checkpoint is kept; download a backup first for durable recovery.`
        : `This row has scores entered in ${period.name}. Remove it from this grading period only? A session checkpoint is kept; download a backup first for durable recovery.`;
      if (!confirm(confirmMsg)) return;
    }

    period.roster.splice(rowIndex, 1);
    markStateDirty();
    render();
    setStatus(`Removed 1 name slot from ${period.name}. Other grading periods are unchanged.`);
  }

  function changeColumnCount(kind, amount) {
    if (!["ww", "pt", "qa"].includes(kind) || !Number.isInteger(amount) || amount === 0) return;
    const period = currentPeriod();
    if (period.locked) {
      setStatus("This grading period is locked — unlock it first to change columns.", "error");
      return;
    }
    const dates = period[`${kind}Dates`];
    const hps = period[`${kind}Hps`];
    if (amount > 0) {
      for (let index = 0; index < amount; index += 1) {
        dates.push("");
        hps.push("");
        period.activityMeta[kind].push({ title: "", competency: "", topic: "", role: window.CSTRGrading.defaultRole(kind, dates.length - 1, currentSection().gradingCategory || currentSection().subject) });
        period.roster.forEach((learner) => learner[kind].push(""));
      }
      markStateDirty();
      render();
      setStatus(`Added ${amount} ${kind.toUpperCase()} column${amount === 1 ? "" : "s"}.`);
      return;
    }

    const removable = Math.min(Math.abs(amount), Math.max(0, dates.length - 1));
    if (!removable) {
      setStatus(`Keep at least one ${kind.toUpperCase()} column.`, "error");
      return;
    }
    dates.splice(-removable, removable);
    hps.splice(-removable, removable);
    period.activityMeta[kind].splice(-removable, removable);
    period.roster.forEach((learner) => {
      learner[kind].splice(-removable, removable);
      if (learner.scoreAdjustments?.[kind]) Object.keys(learner.scoreAdjustments[kind]).forEach(key => { if (Number(key) >= dates.length) delete learner.scoreAdjustments[kind][key]; });
      if (learner.hpsOriginals?.[kind]) Object.keys(learner.hpsOriginals[kind]).forEach(key => {
        if (Number(key) >= dates.length) delete learner.hpsOriginals[kind][key];
      });
    });
    markStateDirty();
    render();
    setStatus(`Removed the last ${removable} ${kind.toUpperCase()} column${removable === 1 ? "" : "s"}.`);
  }

  function excelColumn(index) {
    let value = index + 1;
    let label = "";
    while (value > 0) {
      const remainder = (value - 1) % 26;
      label = String.fromCharCode(65 + remainder) + label;
      value = Math.floor((value - 1) / 26);
    }
    return label;
  }

  function excelValue(value) {
    if (value === "" || value === null || value === undefined) return "";
    if (isAttendanceCode(value)) return String(value).trim().toUpperCase();
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : String(value);
  }

  function completedExportPlan() {
    return activeRegistry().filter(section => !section.archived).map(section => {
      const periods = activeSections()[section.id]?.periods || [];
      const slots = periods.map((period,index) => reportSlot(section,period,index));
      const accepted = [], skipped = [];
      periods.forEach((period,index) => {
        const slot = slots[index], identity = state.calendarMode==='trimester' ? period.term : period.quarter;
        const max = state.calendarMode==='trimester' ? 3 : section.group==='SHS' ? 2 : 4;
        let reason = '';
        if (!Number.isInteger(slot) || slot<0 || slot>=(state.calendarMode==='trimester'?3:4) ||
            identity!=null && (!Number.isInteger(identity)||identity<1||identity>max) ||
            state.calendarMode!=='trimester'&&section.group==='SHS'&&period.semester!=null&&![1,2].includes(period.semester) ||
            slots.filter(other => other===slot).length!==1) reason='Review period identity';
        const learners=(period.roster||[]).filter(learner=>String(learner.name||'').trim()&&!getRowCategory(learner));
        if (!reason && !learners.length) reason='No named learners';
        if (!reason) {
          try {
            window.CSTRSchoolExcel.validate({section,period});
            const issues=getPeriodInputIntegrity(period);
            const unfinishedActivity = ['ww','pt','qa'].some((kind,component) => section.weights[component] > 0 &&
              period[kind+'Hps'].some((hps,i) => {
                const meta=period.activityMeta?.[kind]?.[i]||{};
                const described=[period[kind+'Dates'][i],meta.title,meta.topic,meta.competency].some(value=>String(value??'').trim());
                return described && !(window.CSTRGrading.numberOrNull(hps)>0);
              }));
            if (hasPeriodInputIssues(issues)||issues.pending||issues.unconfigured||unfinishedActivity ||
                !learners.every(learner=>isLearnerAssessmentComplete(learner,period,section))) reason='Incomplete or invalid entries';
          } catch(error) { reason=error.message; }
        }
        if (reason) skipped.push({name:period.name,reason});
        else accepted.push({period,index,slot});
      });
      accepted.sort((a,b)=>a.slot-b.slot);
      return {section,accepted,skipped};
    });
  }

  function exportSignatorySettings(section) {
    const saved=state.exportSignatories||{}, settings={...(state.bulkExportSettings||{}),...(!section?saved.latest||{}:{})};
    if(section)for(const key of ['checkerName','checkerTitle','reviewerName','reviewerTitle'])delete settings[key];
    // Reuse existing class settings too, including records saved before this update.
    const peers=activeRegistry().filter(item=>item.id!==section?.id);
    for(const peer of peers) {
      const previous=peer.excelSettings||{};
      for(const key of ['principalName','principalTitle']) if(previous[key])settings[key]=previous[key];
      if(peer.subject===section?.subject)for(const key of ['checkerName','checkerTitle'])if(previous[key])settings[key]=previous[key];
      if(peer.group===section?.group)for(const key of ['reviewerName','reviewerTitle'])if(previous[key])settings[key]=previous[key];
    }
    Object.assign(settings,section?.excelSettings||{},saved.principal||{},saved.checkers?.[section?.subject]||{},saved.reviewers?.[section?.group]||{});
    return settings;
  }

  function rememberExportSignatories(metadata, section) {
    const saved=state.exportSignatories||={};
    saved.latest={...saved.latest,...Object.fromEntries(Object.entries(metadata).filter(([key,value])=>/^(checker|reviewer|principal)(Name|Title)$/.test(key)&&value))};
    const pick=prefix=>Object.fromEntries(['Name','Title'].map(suffix=>[prefix+suffix,metadata[prefix+suffix]]).filter(([,v])=>v!==undefined));
    if(metadata.principalName)saved.principal=pick('principal');
    if(section&&metadata.checkerName){saved.checkers||={};saved.checkers[section.subject]=pick('checker');}
    if(section&&metadata.reviewerName){saved.reviewers||={};saved.reviewers[section.group]=pick('reviewer');}
    if(metadata.teacherTitle)state.teacher.title=metadata.teacherTitle;
    markStateDirty();
  }

  function renderConsolidatedPrintModal() {
    document.querySelector('.modal-backdrop')?.remove();
    const modal = document.createElement('div');
    modal.className = 'modal-backdrop';
    modal.innerHTML = `<section class="modal" role="dialog" aria-modal="true" aria-labelledby="consolidatedPrintTitle">
      <div class="section-heading"><h2 id="consolidatedPrintTitle">Print consolidated ratings</h2>
        ${button(icon('close'), 'close-modal', 'icon-button', 'aria-label="Close"')}
      </div>
      <p>Download the registrar’s full workbook from Google Sheets as Microsoft Excel (.xlsx), then choose it below. The site prepares a copy on your device and keeps the linked subject sheets and formulas.</p>
      <form>
        <label for="consolidatedWorkbook">Registrar’s Excel workbook</label>
        <input id="consolidatedWorkbook" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required>
        <p>In Excel, open the Consolidated Ratings tab and print the active sheet on 8.5 × 13 in (Folio) portrait paper.</p>
        <p role="status" aria-live="polite"></p>
        <div class="stack-actions"><button type="submit" class="button button-primary">Download print-ready Excel</button></div>
      </form>
    </section>`;
    document.body.append(modal);
    const form = modal.querySelector('form');
    const input = form.querySelector('input');
    const submit = form.querySelector('[type="submit"]');
    const message = form.querySelector('[role="status"]');
    input.focus();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const file = input.files?.[0];
      if (!file || input.disabled) return;
      if (!/\.xlsx$/i.test(file.name)) {
        message.textContent = 'Choose an Excel (.xlsx) workbook.';
        return;
      }
      submit.disabled = input.disabled = true;
      message.textContent = 'Preparing your Excel workbook…';
      try {
        await window.CSTRAssets.ensure('zip');
        const blob = await window.CSTRConsolidatedPrint.build(await file.arrayBuffer());
        if (!modal.isConnected) return;
        await window.CSTRFiles.deliver(blob, file.name.replace(/\.xlsx$/i, '') + ' - print-ready.xlsx');
        message.textContent = 'Excel copy prepared. Open the Consolidated Ratings tab to print.';
      } catch (error) {
        message.textContent = error?.message || 'The workbook could not be prepared.';
      } finally {
        submit.disabled = input.disabled = false;
      }
    });
  }

  function renderBulkExportModal() {
    commitHpsField(document.activeElement);commitActiveFieldEdit();
    document.querySelector('.modal-backdrop')?.remove();
    const plan=completedExportPlan(),modal=document.createElement('div');modal.className='modal-backdrop';
    const settings=exportSignatorySettings();
    const names=[['teacher','Record owner / subject teacher',state.teacher.name||currentUserName()],['checker','Subject area coordinator',settings.checkerName||''],['reviewer','JHS / SHS coordinator',settings.reviewerName||''],['principal','School principal',settings.principalName||'']];
    modal.innerHTML=`<section class="modal bulk-export-modal" role="dialog" aria-modal="true" aria-labelledby="bulkExportTitle"><div class="section-heading"><h2 id="bulkExportTitle">Bulk download completed records</h2>${button(icon('close'),'close-modal','icon-button','aria-label="Close"')}</div><p>Only completed quarters in the current workspace are included. Unfinished quarters and their scores are omitted. Records are checked again when you download.</p><div class="settings-grid"><label>Download<select id="bulkExportKind"><option value="both">E-Gradesheets and E-Class Records</option><option value="gradesheet">E-Gradesheets only</option><option value="classrecord">E-Class Records only</option></select></label><label>E-Gradesheet format<select id="bulkExportFormat"><option value="pdf">PDF</option><option value="word">Word (.docx)</option><option value="both">PDF and Word</option></select></label><label>School year<input data-bulk-meta="schoolYear" value="${safeValue(settings.schoolYear||currentSchoolYear())}"></label>${names.map(([key,label,name])=>`<label>${label}<span class="export-name-inputs">${exportTitleSelect(`data-bulk-meta="${key}Title"`,key==='teacher'?state.teacher.title:settings[key+'Title'],name)}<input data-bulk-meta="${key}Name" aria-label="${label} name" value="${safeValue(name)}"></span></label>`).join('')}</div><p>E-Class Records use Excel with the school's formulas. E-Gradesheets use the official Word / PDF form. Select classes to include:</p><div class="bulk-export-classes">${plan.map(({section,accepted,skipped})=>`<div class="bulk-export-class"><label><input type="checkbox" data-bulk-section="${safeValue(section.id)}" ${accepted.length?'checked':'disabled'}> ${escapeHtml([section.level,section.section,section.subject].filter(Boolean).join(' · '))}</label><p>${accepted.length?`Include: ${accepted.map(entry=>escapeHtml(entry.period.name)).join(', ')}`:'No completed quarters to export.'}</p>${skipped.length?`<details><summary>${skipped.length} excluded quarter${skipped.length===1?'':'s'}</summary><ul>${skipped.map(item=>`<li>${escapeHtml(item.name)}: ${escapeHtml(item.reason)}</li>`).join('')}</ul></details>`:''}</div>`).join('')||'<p>No active classes in this workspace.</p>'}</div><p id="bulkExportMessage" role="status" aria-live="polite"></p><div class="stack-actions"><button type="button" class="button button-primary" data-action="download-bulk-export" ${plan.some(item=>item.accepted.length)?'':'disabled'}>Download ZIP</button></div></section>`;
    document.body.append(modal);
    const kind=modal.querySelector('#bulkExportKind'),format=modal.querySelector('#bulkExportFormat');
    kind.addEventListener('change',()=>{format.disabled=kind.value==='classrecord';});
  }

  function completedGradesheetPayload(entry, metadata, semester) {
    const payload=officialExportPayload({section:entry.section,periods:entry.accepted.map(item=>item.period),metadata,semester});
    if(payload.inputErrors.length||payload.slotErrors.length)throw new Error(payload.inputErrors.concat(payload.slotErrors).join(' '));
    const firstSlot=payload.semester===2?2:0;
    const selected=entry.accepted.map(item=>item.slot-firstSlot);
    return {...payload,students:payload.students.map(student=>{
      const periods=Array.from({length:payload.periodCount},(_,slot)=>selected.includes(slot)&&Number.isFinite(student.periods[slot]?.periodical)?student.periods[slot]:{periodical:60});
      return {...student,periods,finalGrade:Math.round(periods.reduce((sum,period)=>sum+period.periodical,0)/payload.periodCount)};
    }),
      periodNumbers:Array.from({length:payload.periodCount},(_,slot)=>firstSlot+slot+1),includeFinal:true,minimumRows:0,provisional:false};
  }

  function completedGradesheetPayloads(entry, metadata) {
    if(state.calendarMode!=='trimester' && entry.section.group==='SHS') {
      return [1,2].filter(semester=>entry.accepted.some(item=>Math.floor(item.slot/2)+1===semester))
        .map(semester=>completedGradesheetPayload({...entry,accepted:entry.accepted.filter(item=>Math.floor(item.slot/2)+1===semester)},metadata,semester));
    }
    return [completedGradesheetPayload(entry,metadata)];
  }

  async function exportBulkRecords(trigger) {
    const message=document.querySelector('#bulkExportMessage');
    const selected=new Set([...document.querySelectorAll('[data-bulk-section]:checked')].map(input=>input.dataset.bulkSection));
    const kind=document.querySelector('#bulkExportKind').value,format=document.querySelector('#bulkExportFormat').value;
    const metadata=Object.fromEntries([...document.querySelectorAll('[data-bulk-meta]')].map(input=>[input.dataset.bulkMeta,input.value.trim()]));
    const fail=text=>{throw new Error(text);};
    let archive;
    try {
      trigger.disabled=true;trigger.setAttribute('aria-busy','true');
      if(!/^\d{4}-\d{4}$/.test(metadata.schoolYear)||Number(metadata.schoolYear.slice(5))!==Number(metadata.schoolYear.slice(0,4))+1)fail('Enter a consecutive school year.');
      if(!metadata.teacherName)fail('Enter the record owner / subject teacher name.');
      if(kind!=='classrecord'&&!metadata.principalName)fail('Enter the school principal name for the E-Gradesheets.');
      const plan=completedExportPlan().filter(item=>selected.has(item.section.id)&&item.accepted.length);
      if(!plan.length)fail('No selected class has a correctly completed quarter.');
      // Freeze the validated source before asynchronous generation. A later edit
      // cannot introduce unfinished data into an archive already being prepared.
      const snapshot=cloneState(plan),calendarMode=state.calendarMode;
      const gradesheets=kind==='classrecord'?[]:snapshot.map(entry=>completedGradesheetPayloads(entry,metadata));
      await window.CSTRAssets.ensure('excel');
      if(kind!=='classrecord'){
        if(format!=='word')await window.CSTRAssets.ensure('pdf');
        if(format!=='pdf')await window.CSTRAssets.ensure('word');
      }
      archive=new window.JSZip();let files=0;
      const safe=value=>String(value||'Class').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/gi,'-').replace(/^-|-$/g,'').slice(0,100)||'Class';
      for(let index=0;index<snapshot.length;index++){
        const entry=snapshot[index],folder=archive.folder(`${index+1}-${safe([entry.section.level,entry.section.section,entry.section.subject].join('-'))}`);
        message.textContent=`Preparing class ${index+1} of ${snapshot.length}…`;
        if(kind!=='gradesheet')for(const accepted of entry.accepted){
          const result=await window.CSTRSchoolExcel.build({section:entry.section,period:accepted.period,metadata,calendarMode});
          folder.file(`E-Class-Record-${safe(accepted.period.name)}-${accepted.slot+1}.xlsx`,result.bytes);files++;
        }
        if(kind!=='classrecord')for(const payload of gradesheets[index]){
          const slots=payload.semester?`Semester-${payload.semester}`:entry.accepted.map(item=>`Q${item.slot+1}`).join('-');
          if(format!=='word'){const result=await window.CSTROfficialGradesheet.createPdf(payload);folder.file(`E-Gradesheet-${slots}.pdf`,result.bytes);files++;}
          if(format!=='pdf'){const result=await window.CSTROfficialGradesheet.createWord(payload);folder.file(`E-Gradesheet-${slots}.docx`,await result.blob.arrayBuffer());files++;}
        }
      }
      const bytes=await archive.generateAsync({type:'uint8array',compression:'DEFLATE'});
      const blob=new Blob([bytes],{type:'application/zip'});
      await window.CSTROfficialGradesheet.downloadBlob(blob,`Completed-Class-Records-${metadata.schoolYear}.zip`);
      state.teacher.title=metadata.teacherTitle;
      state.bulkExportSettings={...metadata};
      snapshot.forEach(entry=>rememberExportSignatories(metadata,entry.section));
      message.textContent=`Prepared ${files} file${files===1?'':'s'} from completed quarters in ${snapshot.length} class${snapshot.length===1?'':'es'}. ZIP sent to your save / download destination.`;
      showSaveToast('Completed records ZIP prepared.');
    }catch(error){if(message)message.textContent=error.message;showSaveToast(`Bulk export failed: ${error.message}`,'error');}
    finally{trigger.disabled=false;trigger.removeAttribute('aria-busy');}
  }

  function exportTitleSelect(attributes, selected, name) {
    const value = window.CSTRExportNames.title(selected, name);
    return `<select ${attributes} aria-label="Title">${['Mr.','Ms.'].map(t => `<option value="${t}" ${t===value?'selected':''}>${t}</option>`).join('')}</select>`;
  }

  function ownerExportName() {
    return window.CSTRExportNames.format(state.teacher.name || currentUserName(), state.teacher.title);
  }

  function renderExcelExportModal() {
    const section = currentSection();
    if (!section) return;
    document.querySelector(".modal-backdrop")?.remove();
    const settings = exportSignatorySettings(section);
    const modal = document.createElement("div"); modal.className = "modal-backdrop";
    const fields = [
      ["schoolYear", "School year", settings.schoolYear || currentSchoolYear()],
      ["teacherName", "Subject teacher", settings.teacherName || state.teacher.name || currentUserName() || ""],
      ["checkerName", "Subject area coordinator", settings.checkerName || ""],
      ["reviewerName", section.group === "SHS" ? "SHS coordinator" : "JHS coordinator", settings.reviewerName || ""],
      ["principalName", "Principal", settings.principalName || ""]
    ];
    modal.innerHTML = `<section class="modal" role="dialog" aria-modal="true" aria-labelledby="excelExportTitle"><div class="section-heading"><h2 id="excelExportTitle">Export school Excel record</h2>${button(icon("close"), "close-modal", "icon-button", 'aria-label="Close"')}</div><p>${escapeHtml(section.subject)} · ${escapeHtml(currentPeriod().name)} · WW ${section.weights[0]}% / PT ${section.weights[1]}% / EX ${section.weights[2]}%</p><p>Scores and HPS remain editable. Excel recalculates the grades using the selected subject’s required weights. Unentered marks count as zero against configured HPS; A/M count as zero; E/L exclude that activity for that learner. A completely unused column has no HPS and does not count.</p><div class="settings-grid">${fields.map(([key,label,value])=>`<label>${label}${key==='schoolYear'?'':'<span class="export-name-inputs">'}${key==='schoolYear'?'':exportTitleSelect(`data-excel-meta="${key.replace('Name','Title')}"`,settings[key.replace('Name','Title')] || (key==='teacherName'?state.teacher.title:undefined),value)}<input data-excel-meta="${key}" aria-label="${label} name" value="${safeValue(value)}">${key==='schoolYear'?'':'</span>'}</label>`).join("")}</div><p>Print layout uses 8.5 × 13 in (Folio), landscape, with equal narrow margins. The existing header, class record, and signatories fill page 1; the activities and topics summary fits page 2. Its font size and spacing adapt to the saved content to keep the summary on one page. Class record text scales automatically for the learner count. Leave unavailable signatories blank.</p><p id="excelExportMessage" role="status"></p><div class="stack-actions"><button type="button" class="button button-primary" data-action="download-school-excel">Save Excel (.xlsx)</button></div></section>`;
    document.body.appendChild(modal);
  }

  async function exportCurrentSheet() {
    const message = document.querySelector("#excelExportMessage");
    const button = document.querySelector('[data-action="download-school-excel"]');
    try {
      if (button) button.disabled = true;
      commitHpsField(document.activeElement);
      commitActiveFieldEdit();
      const metadata = Object.fromEntries([...document.querySelectorAll('[data-excel-meta]')].map(input => [input.dataset.excelMeta, input.value.trim()]));
      if (!/^\d{4}-\d{4}$/.test(metadata.schoolYear) || Number(metadata.schoolYear.slice(5)) !== Number(metadata.schoolYear.slice(0,4))+1) throw new Error("Enter a consecutive school year, for example 2026-2027.");
      const section = currentSection();
      const payload = cloneState({ section, period: currentPeriod(), metadata, calendarMode: state.calendarMode });
      await window.CSTRAssets.ensure("excel");
      await window.CSTRSchoolExcel.download(payload);
      if (activeRegistry().includes(section)) { section.excelSettings = metadata; rememberExportSignatories(metadata,section); }
      message?.closest(".modal-backdrop")?.remove();
      setStatus("School Excel record created with live formulas, a fitted Folio class-record page, and the original activity register on page 2.");
    } catch (error) {
      if (message) message.textContent = error.message;
      setStatus(`Excel export failed: ${error.message}`, "error");
    } finally { if (button) button.disabled = false; }
  }

  function currentSchoolYear() {
    const now = new Date();
    const calendarYear = now.getFullYear();
    const startYear = now.getMonth() >= 5 ? calendarYear : calendarYear - 1;
    return `${startYear}-${startYear + 1}`;
  }

  function officialSyncSources() {
    if (!isDataLoaded || isStale || !isSignedIn()) throw new Error('Wait for cloud records to load and resolve any save conflict before filling official gradesheets.');
    if (isSaving || pendingAutoSaveChanges > 0 || stateRevision > lastSavedRevision) throw new Error('Save the latest class record changes before creating a fresh gradesheet preview.');
    if (state.calendarMode === 'trimester') throw new Error('The official gradesheets inspected use quarters. Switch to the Quarterly / Semestral workspace to transfer.');
    const sources = [];
    for (const section of activeRegistry().filter(section => !section.archived)) {
      const groups = new Map();
      const sectionPeriods = activeSections()[section.id]?.periods || [];
      const headingStrand = learner => {
        if (!getRowCategory(learner)) return null;
        const label = String(learner.name || '').normalize('NFKC');
        if (/\bSTEM\b/i.test(label)) return 'STEM';
        if (/\bABM\b|\bB\s*&\s*E\b|business.*entrep/i.test(label)) return 'ABM';
        return null;
      };
      const sectionStrands = new Set(sectionPeriods.flatMap(period=>period.roster.map(headingStrand)).filter(Boolean));
      const splitByStrand = sectionStrands.size > 1;
      for (const period of sectionPeriods) {
        if (!recordCompletion(period).complete) continue;
        const issues = getPeriodInputIntegrity(period);
        if (hasPeriodInputIssues(issues)) throw new Error(`${section.subject} · ${period.name}: ${periodInputIssueMessage(issues)}.`);
        const semester = section.group === 'SHS' ? period.semester : null;
        const cohorts = new Map();
        let strand = null;
        for (const learner of period.roster) {
          const category = getRowCategory(learner);
          if (category) {
            const heading = headingStrand(learner);
            if (heading) strand = heading;
            else if (category === 'section') strand = null;
            continue;
          }
          if (!learner.name?.trim()) continue;
          if (splitByStrand && !strand) throw new Error(`${section.subject} · ${period.name}: ${learner.name} needs a STEM-AMH or B&E / ABM heading before transfer.`);
          const cohort = splitByStrand ? strand : null;
          if (!cohorts.has(cohort)) cohorts.set(cohort, []);
          cohorts.get(cohort).push(learner);
        }
        for (const [partition, roster] of cohorts) {
          const key = `${semester || 'year'}|${partition || 'class'}`;
          if (!groups.has(key)) groups.set(key, {semester,partition,periods:[]});
          groups.get(key).periods.push({ ...period, complete:true, roster });
        }
      }
      for (const {semester,partition,periods} of groups.values()) {
        const classPeriodId = `${state.calendarMode}|${section.id}|${semester || 'year'}`;
        sources.push({id:classPeriodId+(partition?`|${partition}`:''),classPeriodId,partition,
          section, semester, calendarMode:state.calendarMode, schoolYear:currentSchoolYear(), cloudRevision, periods});
      }
    }
    return JSON.parse(JSON.stringify(sources));
  }

  async function openOfficialSync() {
    if (window.CSTRMobile?.native || !window.CSTROfficialSync) return;
    const owner = currentUserKey();
    try {
      commitActiveFieldEdit();
      commitPendingBulkFill();
      const started = Date.now();
      if (isSaving) showSaveToast('Waiting for the current cloud save before preparing official gradesheets.');
      while (isSaving && Date.now() - started < 30000 && currentUserKey() === owner) await new Promise(resolve => setTimeout(resolve, 100));
      if (currentUserKey() !== owner || !isSignedIn()) return;
      if (pendingAutoSaveChanges > 0 || stateRevision > lastSavedRevision) {
        if (!await saveToFirebase()) throw new Error('The cloud save did not finish. Resolve the save issue before filling official gradesheets.');
      }
      await window.CSTROfficialSync.open({getSources:officialSyncSources, getClasses:()=>activeRegistry().map(({id,subject,section,level,archived})=>({id,subject,section,level,archived})), selectedClassId:currentView === 'record' ? activeSectionId : null});
    }
    catch (error) { showSaveToast(error.message, 'error'); }
  }

  function renderOfficialExportModal() {
    const section = currentSection();
    const periodCount = state.calendarMode === "trimester" ? 3 : 4;
    if (!section) {
      setStatus("Open a class grade sheet before exporting the official e-gradesheet.", "error");
      return;
    }
    if (!window.CSTROfficialGradesheet) {
      setStatus("The official e-gradesheet exporter did not load. Refresh the page and try again.", "error");
      return;
    }
    document.querySelector(".modal-backdrop")?.remove();
    const settings = exportSignatorySettings(section);
    const modal = document.createElement("div");
    modal.className = "modal-backdrop official-export-backdrop";
    modal.innerHTML = `<section class="modal official-export-modal" role="dialog" aria-modal="true" aria-labelledby="officialExportTitle">
      <div class="section-heading">
        <div><p class="eyebrow">Official school format</p><h2 id="officialExportTitle">Export to Official E-Gradesheet</h2></div>
        ${button(icon("close"), "close-modal", "icon-button", 'aria-label="Close"')}
      </div>
      <p class="official-export-intro">CST-R Form 1 · <strong>${escapeHtml(section.subject)}</strong>${section.section ? ` for <strong>${escapeHtml(section.section)}</strong>` : ""} · ${periodCount === 4 ? section.group === "SHS" ? "Quarterly / Semestral" : "Four quarters" : "Three terms"}</p>
      <div class="settings-grid official-export-grid">
        <label>School year
          <input id="officialSchoolYear" value="${safeValue(currentSchoolYear())}" inputmode="numeric" placeholder="2026-2027" aria-describedby="officialExportAccuracy">
        </label>
        <label>School principal
          <span class="export-name-inputs">${exportTitleSelect('id="officialPrincipalTitle"', settings.principalTitle, settings.principalName)}
          <input id="officialPrincipalName" value="${safeValue(settings.principalName || "")}" placeholder="Principal's full name and credentials" aria-describedby="officialExportAccuracy" aria-label="School principal name"></span>
        </label>
        <label>Subject teacher
          <span class="export-name-inputs">${exportTitleSelect('id="officialTeacherTitle"', state.teacher.title, state.teacher.name)}
          <input id="officialTeacherName" value="${safeValue(state.teacher.name || currentUserName() || "")}" placeholder="Teacher's full name" aria-describedby="officialExportAccuracy" aria-label="Subject teacher name"></span>
        </label>
        ${section.group === "SHS" && periodCount === 4 ? `<label>Reporting range
          <select id="officialSemester"><option value="1" ${currentPeriod()?.semester!==2?'selected':''}>Semester 1 - Q1/Q2</option><option value="2" ${currentPeriod()?.semester===2?'selected':''}>Semester 2 - Q3/Q4</option></select>
        </label>` : ""}
      </div>
      <p id="officialExportAccuracy" class="official-export-accuracy">Unfinished components stay blank with a quarter grade of 60. F averages the two quarters in the selected SHS semester, or all four JHS quarters.</p>
      <p id="officialExportMessage" class="official-export-message" role="status" aria-live="polite"></p>
      <div class="official-export-format-note"><strong>Output:</strong> Word / PDF · 8.5 × 13 in (Folio) portrait · CST-R Form 1.</div>
      <div class="stack-actions official-export-actions">
        <button type="button" class="button button-secondary" data-action="export-official-word"><span data-action-emphasis>Save Word</span> <span data-action-secondary>(.docx)</span></button>
        <button type="button" class="button button-primary" data-action="export-official-pdf"><span data-action-emphasis>Save PDF</span> <span data-action-secondary>(.pdf)</span></button>
      </div>
    </section>`;
    document.body.append(modal);
    const refreshReadiness = () => {
      const readiness = officialExportReadiness(officialExportPayload());
      setOfficialExportMessage(readiness.message, readiness.type);
    };
    modal.querySelector("#officialSemester")?.addEventListener("change", refreshReadiness);
    refreshReadiness();
    modal.querySelector("#officialSchoolYear")?.focus();
  }

  function officialExportPayload(options = {}) {
    const section = options.section || currentSection();
    const annualCount = state.calendarMode === "trimester" ? 3 : 4;
    const semesterChoice = options.semester ?? (options.periods ? 1 : document.querySelector("#officialSemester")?.value || currentPeriod()?.semester || 1);
    const semester = annualCount === 4 && section.group === "SHS" && [1, 2].includes(Number(semesterChoice)) ? Number(semesterChoice) : null;
    const periodCount = semester ? 2 : annualCount;
    const firstSlot = semester === 2 ? 2 : 0;
    const periods = options.periods || (activeSections()[section.id] && activeSections()[section.id].periods) || [];

    const slotPeriods = Array(periodCount).fill(null);
    const slotErrors = [];
    const inputErrors = [];
    const setupIssue = window.CSTRGrading.gradingIssue(section);
    if (setupIssue) inputErrors.push(setupIssue);
    periods.forEach((period, index) => {
      const annualSlot = reportSlot(section, period, index);
      const identity = state.calendarMode === "trimester" ? period.term : period.quarter;
      const maxIdentity = state.calendarMode === "trimester" ? 3 : section.group === "SHS" ? 2 : 4;
      if ((identity != null && (!Number.isInteger(identity) || identity < 1 || identity > maxIdentity)) ||
          (state.calendarMode !== "trimester" && section.group === "SHS" && period.semester != null &&
           (!Number.isInteger(period.semester) || period.semester < 1 || period.semester > 2))) {
        slotErrors.push(`Invalid period identity for ${period.name || "unnamed period"}.`);
        return;
      }
      if (annualSlot >= annualCount) {
        slotErrors.push(`Review the period identity for ${period.name || "unnamed period"}.`);
        return;
      }
      const slot = annualSlot - firstSlot;
      if (slot < 0 || slot >= periodCount) return;
      if (slotPeriods[slot]) {
        slotErrors.push(`Review the period identity for ${period.name || "unnamed period"}.`);
      } else slotPeriods[slot] = period;
      const issues = getPeriodInputIntegrity(period, undefined, section);
      if (hasPeriodInputIssues(issues)) inputErrors.push(`${period.name}: ${periodInputIssueMessage(issues)}.`);
    });

    // Each grading period has its own roster, so learners are matched by name,
    // not by row number. Someone who left after the 1st grading (or joined in
    // the 3rd) appears once, with blank grades for the periods they weren't in.
    // Repeated identical names inside one period stay separate learners.
    const listed = slotPeriods.map((period) => {
      const seen = new Map();
      const entries = [];
      (period?.roster || []).forEach((learner) => {
        const name = String((learner && learner.name) || "").trim();
        if (!name || getRowCategory(learner)) return;
        const base = normalizedName(name);
        const occurrence = seen.get(base) || 0;
        seen.set(base, occurrence + 1);
        entries.push({ key: `${base}#${occurrence}`, name, learner });
      });
      return entries;
    });
    const namePeriods = new Map(), repeatedNames = new Set();
    for (const entries of listed) {
      const names = new Set();
      for (const { name } of entries) {
        const key = normalizedName(name);
        if (names.has(key)) repeatedNames.add(key);
        names.add(key);
      }
      for (const key of names) namePeriods.set(key, (namePeriods.get(key) || 0) + 1);
    }
    if ([...repeatedNames].some(key => namePeriods.get(key) > 1)) {
      inputErrors.push("Two learners share the same name across reporting periods. Use distinct roster names consistently before exporting a combined report.");
    }
    // Ordered union: keep each period's own order; a learner missing from the
    // earlier lists slots in right after the learner who precedes them.
    const order = [];
    listed.forEach((entries) => {
      let insertAt = 0;
      entries.forEach((entry) => {
        const found = order.findIndex((item) => item.key === entry.key);
        if (found >= 0) { insertAt = found + 1; return; }
        order.splice(insertAt, 0, { key: entry.key, name: entry.name });
        insertAt += 1;
      });
    });

    const students = order.map(({ key, name }) => {
      const gradePeriods = Array.from({ length: periodCount }, (_, periodIndex) => {
        const period = slotPeriods[periodIndex];
        const entry = period && (listed[periodIndex] || []).find((item) => item.key === key);
        if (!entry) return {};
        const result = learnerResult(entry.learner, period, section);
        return {
          complete: isLearnerAssessmentComplete(entry.learner, period, section),
          ww: result.ww.weighted,
          pt: result.pt.weighted,
          qa: result.qa.weighted,
          initial: result.initial.rounded,
          periodical: result.initial.transmuted
        };
      });
      const periodicalGrades = gradePeriods.map((entry) => entry.periodical).filter(Number.isFinite);
      return {
        name,
        periods: gradePeriods,
        finalGrade: periodicalGrades.length === periodCount && gradePeriods.every(entry => entry.complete)
          ? Math.round(periodicalGrades.reduce((sum, value) => sum + value, 0) / periodCount)
          : null
      };
    });

    return {
      schoolYear: options.metadata?.schoolYear || document.querySelector("#officialSchoolYear")?.value.trim() || "",
      principalName: window.CSTRExportNames.format(options.metadata?.principalName || document.querySelector("#officialPrincipalName")?.value, options.metadata?.principalTitle || document.querySelector("#officialPrincipalTitle")?.value),
      teacherName: window.CSTRExportNames.format(options.metadata?.teacherName || document.querySelector("#officialTeacherName")?.value, options.metadata?.teacherTitle || document.querySelector("#officialTeacherTitle")?.value || state.teacher.title),
      level: section.level,
      section: section.section,
      subject: section.subject,
      weights: section.weights,
      students,
      periodCount,
      periodNumbers: Array.from({length:periodCount},(_,slot)=>firstSlot+slot+1),
      semester,
      calendarMode: state.calendarMode,
      provisional: students.some(student => student.periods.some(period => !period.complete)),
      slotErrors,
      inputErrors,
      sourcePeriodCount: slotPeriods.filter(Boolean).length
    };
  }

  function officialExportReadiness(payload) {
    if (payload.slotErrors?.length) return { type: "error", message: payload.slotErrors.join(" ") + " Export is blocked until period identities are corrected." };
    if (payload.inputErrors?.length) return { type: "error", message: payload.inputErrors.join(" ") };
    const learnerCount = payload.students.length;
    if (!learnerCount) {
      return {
        type: "info",
        message: "No named learners are currently in this class. Export is allowed and will create a blank official form."
      };
    }
    const expectedGrades = learnerCount * payload.periodCount;
    const completedGrades = payload.students.reduce((count, student) => count + student.periods.filter((period) => period.complete && Number.isFinite(period.periodical)).length, 0);
    const finalGrades = payload.students.filter((student) => Number.isFinite(student.finalGrade)).length;
    if (completedGrades === expectedGrades && finalGrades === learnerCount) {
      return {
        type: "success",
        message: `Ready to export: all ${payload.periodCount} ${payload.periodCount === 3 ? "term" : "quarter"} grades and final grades are calculated for ${learnerCount} learner${learnerCount === 1 ? "" : "s"}.`
      };
    }
    const missingGrades = expectedGrades - completedGrades;
    return {
      type: "warning",
      message: `This class record is provisional and requires review before export. ${missingGrades} of ${expectedGrades} period assessment record${expectedGrades === 1 ? " is" : "s are"} incomplete. Exported unfinished components stay blank and their quarter grades show 60. F averages the selected semester's two quarters for SHS, or all four quarters for JHS.`
    };
  }

  function setOfficialExportMessage(message, type = "info") {
    const messageBox = document.querySelector("#officialExportMessage");
    if (!messageBox) return;
    messageBox.textContent = message;
    messageBox.className = `official-export-message ${type}`;
  }

  function officialSavePickerOptions(formatName, suggestedName) {
    const pdf = formatName === "pdf";
    return {
      suggestedName,
      types: [{
        description: pdf ? "PDF document" : "Microsoft Word document",
        accept: pdf
          ? { "application/pdf": [".pdf"] }
          : { "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"] }
      }]
    };
  }

  async function exportOfficialGradeSheet(formatName, trigger) {
    const payload = officialExportPayload();
    const readiness = officialExportReadiness(payload);
    if (readiness.type === "error") { setOfficialExportMessage(readiness.message, "error"); return; }
    if (readiness.type === "warning" && !confirm(readiness.message + "\n\nExport a provisional report for review?")) return;
    const schoolYearMatch = payload.schoolYear.match(/^(\d{4})-(\d{4})$/);
    if (!schoolYearMatch || Number(schoolYearMatch[2]) !== Number(schoolYearMatch[1]) + 1) {
      const message = "Enter the school year as YYYY-YYYY before exporting. No file was created.";
      setOfficialExportMessage(message, "error");
      showSaveToast(message, "error");
      document.querySelector("#officialSchoolYear")?.focus();
      return;
    }
    if (!payload.principalName || !payload.teacherName) {
      const message = "Enter both the principal and subject teacher names before exporting. No file was created.";
      setOfficialExportMessage(message, "error");
      showSaveToast(message, "error");
      return;
    }
    const formatLabel = formatName === "pdf" ? "PDF" : "Word";
    const extension = formatName === "pdf" ? "pdf" : "docx";
    const exporter = window.CSTROfficialGradesheet;
    const suggestedName = exporter.officialFilename(payload, extension);
    const originalLabel = trigger.textContent;
    const exportButtons = [...document.querySelectorAll('[data-action="export-official-pdf"], [data-action="export-official-word"]')];
    exportButtons.forEach((buttonElement) => { buttonElement.disabled = true; });
    let fileHandle = null;
    let writable = null;
    let writeStarted = false;
    const useSavePicker = typeof window.showSaveFilePicker === "function";
    try {
      if (useSavePicker) {
        trigger.textContent = "Choose save location...";
        setOfficialExportMessage(`Choose where to save the official ${formatLabel} file. Nothing has been saved yet.`, "working");
        fileHandle = await window.showSaveFilePicker(officialSavePickerOptions(formatName, suggestedName));
      }
      trigger.textContent = formatName === "pdf" ? "Preparing PDF..." : "Preparing Word file...";
      setOfficialExportMessage(`Preparing the official ${formatLabel} from the current class record. Please keep this page open.`, "working");
      await window.CSTRAssets.ensure(formatName === "pdf" ? "pdf" : "word");
      const artifact = formatName === "pdf"
        ? await exporter.createPdf(payload)
        : await exporter.createWord(payload);
      if (fileHandle) {
        trigger.textContent = `Saving ${formatLabel}...`;
        setOfficialExportMessage(`The ${formatLabel} is ready and is now being written to the selected location.`, "working");
        writable = await fileHandle.createWritable();
        writeStarted = true;
        await writable.write(artifact.blob);
        await writable.close();
        writable = null;
      } else {
        await exporter.downloadBlob(artifact.blob, artifact.filename);
      }
      rememberExportSignatories({principalName:document.querySelector('#officialPrincipalName')?.value.trim(),principalTitle:document.querySelector('#officialPrincipalTitle')?.value,teacherTitle:document.querySelector('#officialTeacherTitle')?.value},currentSection());
      document.querySelector(".official-export-backdrop")?.remove();
      if (fileHandle) {
        setStatus(`Official e-gradesheet ${formatLabel} saved successfully as ${fileHandle.name || artifact.filename}.`);
        showSaveToast(`Official e-gradesheet ${formatLabel} saved successfully.`);
      } else {
        const message = window.CSTRMobile?.native ? `Official e-gradesheet ${formatLabel} opened in Android’s save or share sheet. Confirm your chosen destination.` : `Official e-gradesheet ${formatLabel} was prepared and sent to the browser's Downloads. If no download appears, allow downloads for this page and try again.`;
        setStatus(message);
        showSaveToast(message, "info");
      }
    } catch (error) {
      if (writable && typeof writable.abort === "function") {
        try { await writable.abort(); } catch (_) {}
      }
      exportButtons.forEach((buttonElement) => { buttonElement.disabled = false; });
      trigger.textContent = originalLabel;
      if (error && error.name === "AbortError") {
        const message = "Export canceled. No file was saved.";
        setOfficialExportMessage(message, "info");
        showSaveToast(message, "info");
        return;
      }
      console.error("Official e-gradesheet export failed", error);
      const detail = error && error.message ? ` ${error.message}` : "";
      const message = writeStarted
        ? `The ${formatLabel} could not be saved completely.${detail} Check the selected location and try again.`
        : fileHandle
          ? `The official ${formatLabel} could not be created.${detail} Nothing was written to the selected file.`
          : `The official ${formatLabel} could not be created.${detail} No file was saved.`;
      setOfficialExportMessage(message, "error");
      setStatus(message, "error");
      showSaveToast(message, "error");
    }
  }

  function normalizedName(value) {
    return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
  }

  function searchNameKey(value) {
    const words = String(value || "").normalize("NFD").replace(/\p{M}/gu, "")
      .toLocaleLowerCase().replace(/[’']/g, "").match(/[\p{L}\p{N}]+/gu) || [];
    // A single letter in a full-name lookup is ordinarily an optional middle
    // initial. Keep every substantive name word exact, regardless of order.
    const substantive = words.filter(word => word.length > 1);
    return substantive.length >= 2 ? substantive.sort().join("|") : "";
  }

  function isPeriodFinalized(period, section) {
    const learners = period.roster.filter((learner) => learner.name.trim() && !getRowCategory(learner));
    return recordCompletion(period).complete;
  }

  function isLearnerAssessmentComplete(learner, period, section = currentSection()) {
    const result = window.CSTRGrading.calculateLearner(learner,period,section);
    return Number.isFinite(result.initial.precise) && ["ww","pt","qa"].every(kind => result[kind].missing === 0);
  }

  function reportLines(value, limit = 60) {
    const lines = [], context = reportMeasureContext ||= document.createElement('canvas').getContext('2d');
    // Bound both character count and actual glyph width (including wide capitals).
    context.font = 'bold 14px Arial';
    const maxWidth = limit * 7;
    for (const paragraph of String(value ?? '').split(/\r?\n/)) {
      let current = '';
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        if (current && (current.length + word.length + 1 > limit || context.measureText(current + ' ' + word).width > maxWidth)) { lines.push(current); current = ''; }
        for (const character of word) {
          if (current && (current.length >= limit || context.measureText(current + character).width > maxWidth)) { lines.push(current); current = ''; }
          current += character;
        }
        current += ' ';
      }
      lines.push(current.trimEnd());
    }
    return lines.length ? lines : ['—'];
  }
  let reportMeasureContext;

  function addedPointsText(entries) {
    // Decimal addition avoids floating point artifacts and never hides small additions.
    const values = entries.map(e => String(e.points));
    const parts = values.map(value => { const [coefficient, exponent = '0'] = value.split('e'); const [whole, fraction = ''] = coefficient.split('.'); return { digits: BigInt(whole + fraction), places: fraction.length - Number(exponent) }; });
    const places = Math.max(0, ...parts.map(p => p.places));
    const digits = String(parts.reduce((sum, p) => sum + p.digits * 10n ** BigInt(places - p.places), 0n)).padStart(places + 1, '0');
    const exact = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}`.replace(/0+$/, '').replace(/\.$/, '') : digits;
    return Number.isInteger(Number(exact)) ? exact : places <= 2 ? Number(exact).toFixed(2) : exact;
  }

  function assessmentRows(period, learner) {
    return ['ww', 'pt', 'qa'].flatMap(kind => period[kind + 'Hps'].map((hps, index) => ({ kind, index, hps: hps ?? '', score: learner[kind][index] ?? '', date: period[kind + 'Dates'][index], meta: period.activityMeta?.[kind]?.[index] || {}, ledger: learner.scoreAdjustments?.[kind]?.[index], original: learner.hpsOriginals?.[kind]?.[index] })));
  }
  function reportAuditDate(value) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleDateString('en-PH', {year:'numeric', month:'short', day:'numeric'}) : '';
  }
  function ledgerNotes(row) {
    const notes = [];
    if (row.original) notes.push(`HPS revised. Original recorded score: ${row.original.score} / ${row.original.hps}.`);
    (row.ledger?.entries || []).forEach(e => notes.push(`+${addedPointsText([e])} points: ${e.reason}${e.at ? ` · ${reportAuditDate(e.at)}` : ''}`));
    if (row.ledger?.entries.length && Number(row.score) < Number(row.ledger.raw) + row.ledger.entries.reduce((n, e) => n + e.points, 0)) notes.push('Current score is capped at the revised HPS.');
    (row.ledger?.history || []).forEach(h => {
      notes.push(`Previous adjustment (no longer applied): raw ${h.raw}, resulting score ${h.applied}. ${h.reason}${h.endedAt ? ` · ${reportAuditDate(h.endedAt)}` : ''}`);
      h.entries.forEach(e => notes.push(`Previous +${addedPointsText([e])}: ${e.reason}`));
    });
    return notes;
  }
  function renderScoreLedgerHtml(period, learner) {
    return `<div class="report-ledger-scroll"><table class="report-ledger"><caption>All recorded activities · ${escapeHtml(period.name)}</caption><thead><tr><th>Activity</th><th>Date</th><th>Raw</th><th>Added</th><th>Score / HPS</th></tr></thead><tbody>${assessmentRows(period, learner).map(row => `<tr><th scope="row">${row.kind.toUpperCase()} ${row.index + 1} · ${safeValue(row.meta.title || 'Untitled activity')}${ledgerNotes(row).map(note => `<small class="adjustment-reason">${escapeHtml(note)}</small>`).join('')}</th><td data-label="Date">${safeValue(row.date || '—')}</td><td data-label="Raw" data-mark="${safeValue(row.score)}">${safeValue(row.ledger?.entries.length ? row.ledger.raw : row.score === '' ? '—' : row.score)}</td><td data-label="Added">${row.ledger?.entries.length ? `+${addedPointsText(row.ledger.entries)}*` : '—'}</td><td data-label="Score / HPS" data-mark="${safeValue(row.score)}">${safeValue(row.score === '' ? 'Not recorded' : row.score)} / ${safeValue(row.hps === '' ? '—' : row.hps)}</td></tr>`).join('')}</tbody></table></div>`;
  }

  function renderChartContent(entries, section, top = 0) {
    const categories = [{key:'ww', label:'Written Works', color:'#FFA322'}, {key:'pt', label:'Performance Tasks', color:'#BB1414'}, {key:'qa', label:state.calendarMode === 'trimester' ? 'Term Assessment' : 'Quarterly Assessment', color:'#042134'}];
    const text = (x,y,v,size=14,extra='') => `<text x="${x}" y="${y}" font-family="Arial, sans-serif" font-size="${size}" fill="#042134" ${extra}>${escapeHtml(v)}</text>`;
    const left = 90, right = 910, bottom = top + 254, plotHeight = 154;
    let content = text(44, top + 25, 'Assessment performance', 22, 'font-weight="700"') + text(44, top + 49, 'Component grade percentages use the configured weights and grading rules.', 13);
    content += categories.map((cat, i) => `<rect x="${44+i*292}" y="${top+66}" width="12" height="12" fill="${cat.color}"/>${text(62+i*292,top+77,`${cat.label} · ${section.weights[i]}% weight`,13)}`).join('');
    content += [0,25,50,75,100].map(value => {const y=bottom-value/100*plotHeight;return `<line x1="${left}" y1="${y}" x2="${right}" y2="${y}" stroke="#dce4e7"/>${text(left-12,y+5,`${value}%`,12,'text-anchor="end"')}`;}).join('');
    const group = (right-left)/Math.max(1,entries.length), bar=Math.min(62,group/4-8);
    entries.forEach(({period,result},i)=>{
      const center=left+group*(i+.5);
      categories.forEach((cat,j)=>{
        const part=result[cat.key], pct=part.percentage, x=center+(j-1)* (bar+12)-bar/2;
        const height=Number.isFinite(pct)?Math.max(0,Math.min(100,pct))/100*plotHeight:0;
        content+=`<rect x="${x}" y="${bottom-height}" width="${bar}" height="${height}" fill="${cat.color}" stroke="${cat.key === 'ww' ? '#935000' : cat.color}" stroke-width="1"/>${text(x+bar/2,bottom-height-8,Number.isFinite(pct)?`${format(pct,1)}%`:'N/A',12,'text-anchor="middle" font-weight="700"')}`;
      });
      content+=text(center,bottom+24,shortenPeriodLabel(period.name),13,'text-anchor="middle"');
    });
    return content;
  }
  function renderDetailedChart(entries, section) {
    const labels = ['Written Works', 'Performance Tasks', state.calendarMode === 'trimester' ? 'Term Assessment' : 'Quarterly Assessment'];
    const mobile = `<div class="mobile-component-chart"><h4>Assessment performance</h4><p>Component grade percentages use the configured weights and grading rules.</p>${entries.map(({period, result}) => `<section><h5>${escapeHtml(period.name)}</h5><div class="mobile-chart-scale" aria-hidden="true"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div>${['ww','pt','qa'].map((kind,i) => {
      const value = result[kind].percentage;
      return `<div class="mobile-chart-row chart-${kind}"><div><span>${labels[i]} · ${section.weights[i]}% weight</span><strong>${Number.isFinite(value) ? `${format(value,1)}%` : 'N/A'}</strong></div><div class="mobile-chart-plot"><span class="mobile-chart-grid" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>${Number.isFinite(value) ? `<span class="mobile-chart-bar" style="width:${Math.max(0,Math.min(100,value))}%" role="img" aria-label="${labels[i]}: ${format(value,1)} percent"></span>` : ''}</div><small>${scoreTotal(result[kind])} earned / included HPS</small></div>`;
    }).join('')}</section>`).join('')}</div>`;
    return `<svg class="detailed-report-chart" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 295" role="img" aria-label="Assessment performance with a 0 to 100 percent scale, period labels, component legend and exact bar values">${renderChartContent(entries, section)}</svg>${mobile}`;
  }

  function reportSlot(section, period, index) {
    const slot = state.calendarMode === 'trimester' ? (period.term || index + 1) - 1 : section.group === 'SHS' ? ((period.semester || Math.floor(index / 2) + 1) - 1) * 2 + (period.quarter || index % 2 + 1) - 1 : (period.quarter || index + 1) - 1;
    return Number.isInteger(slot) && slot >= 0 && slot < 100 ? slot : index;
  }
  function reportSlotLabel(section, slot) {
    if (state.calendarMode === 'trimester') return `Term ${slot + 1}`;
    return section.group === 'SHS' ? `Semester ${Math.floor(slot/2)+1} · Quarter ${slot%2+1}` : `Quarter ${slot + 1}`;
  }
  function searchStudent() {
    commitActiveFieldEdit();
    const input = document.querySelector('#studentSearch'), query = searchNameKey(input?.value);
    if (!query) { showSearchModal("Enter the student's complete name to check a grade."); return; }
    const matches = activeRegistry().flatMap(section => {
      const periods = activeSections()[section.id].periods;
      const entries = periods.flatMap((period, periodIndex) => period.roster.flatMap((learner, rowIndex) =>
        searchNameKey(learner.name) === query && !getRowCategory(learner)
          ? [studentReportEntry(section, period, periodIndex, learner, rowIndex)] : []));
      return entries.length ? [{ section, entries }] : [];
    });
    if (!matches.length) { showSearchModal(`No student matching '${String(input.value).trim()}' was found. Verify the complete name.`); return; }
    const blocks = matches.map(({ section, entries }, block) => {
      const count = Math.max(state.calendarMode === 'trimester' ? 3 : 4, ...entries.map(entry => reportSlot(section, entry.period, entry.periodIndex) + 1));
      const slots = Array.from({ length: count }, (_, slot) => ({
        slot, label: reportSlotLabel(section, slot),
        entries: entries.filter(entry => reportSlot(section, entry.period, entry.periodIndex) === slot)
      }));
      const first = slots.findIndex(slot => slot.entries.length);
      const tabs = slots.map(({ slot, label }) => `<button type="button" class="tab" role="tab" id="report-tab-${block}-${slot}" aria-controls="report-panel-${block}-${slot}" aria-selected="${slot === first}" tabindex="${slot === first ? 0 : -1}" data-action="report-period">${escapeHtml(label)}</button>`).join('');
      const panels = slots.map(({ slot, label, entries: chosen }) => {
        const reports = chosen.map(entry => renderLookupStudentReport(entry, chosen.length > 1)).join('');
        return `<div role="tabpanel" id="report-panel-${block}-${slot}" aria-labelledby="report-tab-${block}-${slot}" ${slot === first ? '' : 'hidden'}>${chosen.length
          ? reports : `<p class="empty-report">${escapeHtml(label)} · No matching roster row.</p>`}</div>`;
      }).join('');
      return `<section class="student-perf-block"><h3>${escapeHtml(section.subject)} · ${escapeHtml(section.section || section.level)}</h3><p>Each period shows its own matching roster rows.</p><div class="report-quarter-tabs" role="tablist" aria-label="Report periods">${tabs}</div>${panels}</section>`;
    }).join('');
    showSearchModal(blocks,true);
  }

  function selectReportPeriod(button) {
    const block=button.closest('.student-perf-block');
    block.querySelectorAll('[role="tab"]').forEach(tab=>{const active=tab===button;tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;});
    block.querySelectorAll('[role="tabpanel"]').forEach(panel=>{panel.hidden=panel.id!==button.getAttribute('aria-controls');});
    const panel=block.querySelector(`#${button.getAttribute('aria-controls')}`);
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches) panel?.animate?.([{opacity:.4,transform:'perspective(1200px) translate3d(0,6px,-8px)'},{opacity:1,transform:'none'}],{duration:220,easing:'cubic-bezier(.22,1,.36,1)'});
  }
  document.addEventListener('keydown',event=>{
    const tab=event.target.closest('[data-action="report-period"]');
    if(!tab || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    const tabs=[...tab.parentElement.querySelectorAll('[role="tab"]')],i=tabs.indexOf(tab);
    const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(i+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
    tabs[next].click();tabs[next].focus();
  });

  function reportGradeLabel(entry) {
    if (!Number.isFinite(entry.result.initial.transmuted)) return 'Grade unavailable';
    if (!entry.complete) return 'Provisional grade';
    return usesTransmutation(entry.section) ? 'Final transmuted grade' : 'Reported grade';
  }

  function renderReportResultHtml(entry) {
    return `<section class="student-result-priority"><p>${escapeHtml(entry.period.name)}</p><div><span>${reportGradeLabel(entry)}</span><strong>${format(entry.result.initial.transmuted, 0)}</strong></div><p>${renderDescriptorBadge(entry.result.initial.descriptor)} · ${entry.complete ? 'Complete requirements' : 'Provisional · incomplete requirements'}</p><small>Initial grade: ${format(entry.result.initial.rounded, 3)}</small></section>`;
  }

  function studentAnalysis(entry) {
    return window.CSTRPerformance.analyze(assessmentRows(entry.period, entry.learner), entry.section.weights, entry.result,
      state.calendarMode === 'trimester' ? 'Term Assessment' : 'Quarterly Assessment');
  }

  function renderStudentAnalysis(analysis, entry, tommy = false) {
    const localModel = typeof window.LanguageModel?.availability === 'function' && typeof window.LanguageModel?.create === 'function';
    const owner = JSON.stringify([entry.section.id, entry.periodIndex, entry.rowIndex, entry.learner.name]);
    const label = tommy ? `Let Tommy assess ${entry.learner.name}’s performance?` : 'Draft feedback with AI';
    const editorMarkup = `<div hidden data-ai-editor><label>Review and edit this draft before sharing<textarea rows="4" data-ai-note maxlength="900"></textarea></label>
      ${tommy ? '<label><input type="checkbox" data-tommy-include> Include this reviewed feedback in the PNG</label>' : '<small>The draft is separate from the PNG export.</small>'}
    </div>`;
    const feedback = !tommy && !analysis.draft ? '' : `<div class="report-ai${tommy ? ' tommy-assessment' : ''}" data-report-owner="${escapeHtml(owner)}" data-draft="${escapeHtml(JSON.stringify(analysis.draft))}">
      <div class="report-ai-copy">
      ${localModel || tommy ? `<div class="report-ai-actions"><button type="button" class="button button-secondary${tommy ? ' tommy-trigger' : ''}" data-action="draft-student-feedback"${tommy ? ' aria-expanded="false"' : ''}>${tommy ? tommyRobot() : ''}<span class="action-label">${escapeHtml(label)}</span></button><button type="button" class="button button-secondary" data-action="cancel-student-feedback" hidden>Cancel AI draft</button></div>
        <p data-ai-status role="status">${tommy ? 'Tommy checks the recorded scores and assessment details for this grading period.' : 'Runs on this device. The first use may download the model.'}</p>
        ${tommy ? '' : editorMarkup}` : '<p>AI drafting requires a supported desktop browser. The performance analysis is available on this device.</p>'}
      </div></div>`;
    return `<section class="student-analysis" aria-label="${tommy ? "AI Tommy's performance assessment" : 'Performance analysis'}">${tommy ? feedback : ''}
      <div ${tommy ? 'data-tommy-findings hidden' : ''}><h3>${tommy ? "AI Tommy's performance assessment" : 'Performance analysis'}</h3><div class="student-analysis-grid">
      ${analysis.sections.map(({ title, lines }) => `<section><h4>${title}</h4><ul>${lines.map(line => `<li>${escapeHtml(line)}</li>`).join('')}</ul></section>`).join('')}
      </div></div>${tommy ? editorMarkup : feedback}</section>`;
  }

  let tommyVisit;
  function renderTommyWelcome(view) {
    const greetings = ['Hi, teacher! Tommy here.', 'Oh, hi! Ready when you are.', 'Beep! Good to see you, teacher.'];
    if (tommyVisit?.view !== view) {
      tommyVisit = { view, greeting: greetings[Math.floor(Math.random() * greetings.length)], atEnd: Math.random() < .5 };
    }
    const previous = app.querySelector('#tommy-welcome');
    const open = previous?.dataset.tommyView === view && previous.open;
    return `<details class="tommy-helper tommy-workspace${tommyVisit.atEnd ? ' tommy-at-end' : ''}" id="tommy-welcome" data-tommy-view="${view}"${open ? ' open' : ''}>
      <summary>${tommyRobot()}<span class="action-label">Say hi to AI Tommy</span></summary>
      <div class="tommy-helper-body"><p><strong>${tommyVisit.greeting}</strong></p>
        <p>Open a grade sheet and I’ll help spot entries to review. Find a learner to see an assessment based on their recorded scores.</p>
      </div>
    </details>`;
  }

  function tommyRobot() {
    return `<span class="tommy-avatar" aria-hidden="true"><svg viewBox="0 0 80 100" class="tommy-robot">
      <ellipse cx="40" cy="95" rx="24" ry="3" fill="#0d3751" opacity=".22"/>
      <g class="tommy-leg-left"><path d="M33 78v12" stroke="#376784" stroke-width="7"/><rect x="24" y="88" width="15" height="6" rx="3" fill="#91c1d7"/></g>
      <g class="tommy-leg-right"><path d="M47 78v12" stroke="#376784" stroke-width="7"/><rect x="42" y="88" width="15" height="6" rx="3" fill="#91c1d7"/></g>
      <path d="M22 62l-7 10" stroke="#376784" stroke-width="7" stroke-linecap="round"/><circle cx="14" cy="74" r="4" fill="#a5ccdd"/>
      <g class="tommy-wave-arm"><path d="M56 62l7 4 5-7" stroke="#376784" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" fill="none"/><circle cx="69" cy="57" r="4" fill="#a5ccdd"/></g>
      <rect x="23" y="56" width="35" height="25" rx="10" fill="#376784"/><rect x="21" y="54" width="34" height="24" rx="10" fill="#a5ccdd"/>
      <rect x="29" y="61" width="18" height="11" rx="5" fill="#102d45"/>
      <path d="M38 70c-8-4-2-8 0-4 2-4 8 0 0 4z" fill="#ffacc1"/>
      <path d="M40 17V9" stroke="#376784" stroke-width="4" stroke-linecap="round"/><circle cx="40" cy="8" r="4" fill="#46d8bd"/>
      <rect x="9" y="29" width="12" height="18" rx="6" fill="#5789a0"/><rect x="60" y="29" width="11" height="18" rx="5" fill="#376784"/>
      <rect x="17" y="18" width="49" height="40" rx="16" fill="#4d7e96"/><rect x="15" y="15" width="48" height="40" rx="16" fill="#c8e4ee"/>
      <path d="M24 24q5-6 15-6h9" stroke="#f5fdff" stroke-width="2.5" stroke-linecap="round" fill="none"/>
      <rect x="21" y="26" width="36" height="20" rx="8" fill="#102d45"/>
      <g class="tommy-eyes" fill="#65f1d3"><ellipse cx="31" cy="35" rx="3.5" ry="4.3"/><ellipse cx="47" cy="35" rx="3.5" ry="4.3"/></g>
      <g fill="#ffacc1" opacity=".84"><ellipse cx="25" cy="41" rx="2.5" ry="1.2"/><ellipse cx="53" cy="41" rx="2.5" ry="1.2"/></g>
      <path d="M35 41q4 5 8 0" stroke="#65f1d3" stroke-width="1.5" stroke-linecap="round" fill="none"/>
      <rect class="tommy-scan" x="24" y="28" width="30" height="2" rx="1" fill="#65f1d3"/>
    </svg></span>`;
  }

  const activeFeedback = new WeakMap();

  async function draftStudentFeedback(button) {
    const panel = button.closest('.report-ai');
    if (!panel || activeFeedback.has(panel)) return;
    const { draft, reportOwner } = panel.dataset;
    const findings = panel.parentElement.querySelector('[data-tommy-findings]');
    const status = panel.querySelector('[data-ai-status]');
    const editor = panel.parentElement.querySelector('[data-ai-editor]');
    if (findings) {
      if (panel.dataset.tommyReady === 'true') {
        findings.hidden = !findings.hidden;
        editor.hidden = findings.hidden || editor.dataset.tommyDraft !== 'true';
        button.setAttribute('aria-expanded', String(!findings.hidden));
        button.querySelector('.action-label').textContent = findings.hidden ? 'Show Tommy’s assessment' : 'Hide Tommy’s assessment';
        return;
      }
      findings.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      if (draft === 'null' || typeof window.LanguageModel?.availability !== 'function' || typeof window.LanguageModel?.create !== 'function') {
        status.textContent = 'Assessment ready from the recorded scores.';
        finishTommyAssessment(panel, button);
        return;
      }
    }
    const controller = new AbortController();
    activeFeedback.set(panel, controller);
    const cancel = panel.querySelector('[data-action="cancel-student-feedback"]');
    const visible = () => panel.isConnected && !panel.closest('[hidden]') &&
      panel.dataset.draft === draft && panel.dataset.reportOwner === reportOwner;
    const observer = new MutationObserver(() => { if (!visible()) controller.abort(); });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'data-draft', 'data-report-owner'] });
    const timeout = setTimeout(() => controller.abort(new DOMException('The model timed out.', 'TimeoutError')), 300000);
    button.disabled = true;
    cancel.hidden = false;
    if (findings) panel.dataset.tommyBusy = 'true';
    status.textContent = findings ? 'Tommy is reviewing the evidence and preparing feedback…' : 'Preparing the on-device model…';
    try {
      const note = await window.CSTRPerformance.draftFeedback(window.LanguageModel, JSON.parse(draft), {
        signal: controller.signal,
        onDownload: loaded => {
          if (visible() && !controller.signal.aborted) status.textContent = loaded < 1
            ? `Downloading the on-device model… ${Math.floor(loaded * 100)}%` : 'Drafting feedback…';
        }
      });
      if (!visible() || controller.signal.aborted) return;
      if (note) {
        editor.querySelector('textarea').value = note;
        editor.hidden = false;
        if (findings) editor.dataset.tommyDraft = 'true';
      }
      if (findings) finishTommyAssessment(panel, button);
      status.textContent = note ? 'Draft ready for teacher review.' : findings
        ? 'Assessment ready from the recorded scores. This device has no available AI model.'
        : 'The on-device model is unavailable here. Use the performance analysis above.';
    } catch {
      if (visible()) status.textContent = controller.signal.reason?.name === 'TimeoutError'
        ? 'The on-device model timed out. You can retry or use the analysis above.'
        : controller.signal.aborted ? 'Drafting cancelled.' : 'Could not draft feedback. You can retry or use the analysis above.';
    } finally {
      observer.disconnect();
      clearTimeout(timeout);
      activeFeedback.delete(panel);
      delete panel.dataset.tommyBusy;
      button.disabled = false;
      cancel.hidden = true;
    }
  }

  function finishTommyAssessment(panel, button) {
    panel.dataset.tommyReady = 'true';
    button.querySelector('.action-label').textContent = 'Hide Tommy’s assessment';
  }

  function renderStudentExport(entry, analysis, label, disambiguate = false) {
    const { learner, section, period, periodIndex, rowIndex } = entry;
    const name = disambiguate ? `Record ${periodIndex + 1} Row ${rowIndex + 1} · ${learner.name}` : learner.name;
    const context = { calendar: state.calendarMode, sectionId: section.id, periodIndex, rowIndex,
      learnerName: learner.name, periodName: period.name, slot: reportSlot(section, period, periodIndex), disambiguate };
    return `<button type="button" class="button button-primary" data-action="export-student-png" data-report-context="${escapeHtml(JSON.stringify(context))}" data-report-name="${escapeHtml(name)}" data-report-section="${escapeHtml(section.section || section.level)}" data-report-period="${escapeHtml(period.name)}">${icon('download')} ${escapeHtml(label)}</button><div hidden aria-hidden="true">${renderStudentReportSvg(entry, analysis, disambiguate)}</div>`;
  }

  function renderTeacherRemarks(entry) {
    const context = { calendar: state.calendarMode, sectionId: entry.section.id, periodIndex: entry.periodIndex,
      rowIndex: entry.rowIndex, learnerName: entry.learner.name, periodName: entry.period.name,
      slot: reportSlot(entry.section, entry.period, entry.periodIndex) };
    return `<label class="teacher-remarks">Teacher's feedback / remarks<textarea rows="4" data-teacher-remarks data-report-context="${escapeHtml(JSON.stringify(context))}">${escapeHtml(entry.learner.teacherRemarks || '')}</textarea><small>Included in every downloaded PNG. Each download uses your latest text. Remarks can be edited even when scores are locked.</small></label>`;
  }

  document.addEventListener('input', event => {
    if (!event.target.matches('[data-teacher-remarks]')) return;
    try {
      const { entry } = currentStudentExportEntry(event.target);
      entry.learner.teacherRemarks = event.target.value;
      markFieldEditDirty('remarks:' + event.target.dataset.reportContext);
      document.querySelectorAll('[data-teacher-remarks]').forEach(peer => {
        if (peer !== event.target && peer.dataset.reportContext === event.target.dataset.reportContext) peer.value = event.target.value;
      });
    } catch (error) { showSaveToast(error.message, 'error'); }
  });
  document.addEventListener('focusout', event => {
    if (event.target.matches('[data-teacher-remarks]')) commitActiveFieldEdit();
  });

  // Capture runs before sheet shortcuts and modal propagation guards.
  document.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || !['z','y'].includes(event.key.toLowerCase()) || event.isComposing) return;
    if (!isSignedIn() || isLoading) return;
    const target = event.target;
    // Unsubmitted dialogs and search fields retain their native text undo.
    if (target.matches('input,textarea,[contenteditable="true"]') && !target.matches('[data-score],[data-hps],[data-name-row],[data-date],[data-activity-field],[data-teacher],[data-period-name],[data-teacher-remarks]')) return;
    event.preventDefault(); event.stopImmediatePropagation();
    commitHpsField(target); commitPendingBulkFill(); commitActiveFieldEdit();
    const redo = event.shiftKey || event.key.toLowerCase() === 'y';
    const from = redo ? redoStack : undoStack, to = redo ? undoStack : redoStack;
    if (!from.length) return;
    const focusedRemarks = target.matches('[data-teacher-remarks]') ? target.dataset.reportContext : null;
    to.push(cloneState(state)); state = from.pop();
    undoBaseline = cloneState(state); undoStateReference = state;
    applyingUndo = true;
    try { markStateDirty(); } finally { applyingUndo = false; }
    fillArmed = false; clearSelection(); ensureActiveSelectionValid();
    render();
    // Lookup dialogs live outside the workspace render tree.
    document.querySelectorAll('[data-teacher-remarks]').forEach(peer => {
      try { peer.value = currentStudentExportEntry(peer).entry.learner.teacherRemarks || ''; } catch (_) {}
      if (focusedRemarks === peer.dataset.reportContext) peer.focus();
    });
    showSaveToast(redo ? 'Edit redone.' : 'Edit undone.');
  }, true);

  function currentStudentExportEntry(button) {
    const source = JSON.parse(button.dataset.reportContext);
    const section = activeRegistry().find(section => section.id === source.sectionId);
    const period = activeSections()[source.sectionId]?.periods[source.periodIndex];
    const learner = period?.roster[source.rowIndex];
    if (source.calendar !== state.calendarMode || !section || !period || !learner || getRowCategory(learner)
      || learner.name !== source.learnerName || period.name !== source.periodName
      || reportSlot(section, period, source.periodIndex) !== source.slot) {
      throw new Error('This roster or period changed. Reopen the student report before saving its image.');
    }
    return { entry: studentReportEntry(section, period, source.periodIndex, learner, source.rowIndex), disambiguate: source.disambiguate };
  }

  function renderLookupStudentReport(entry, disambiguate) {
    const analysis = studentAnalysis(entry);
    const { section, period, learner, rowIndex, periodIndex } = entry;
    return `<article class="report-readable">
      <h4>${escapeHtml(learner.name)}</h4>
      ${disambiguate ? `<p class="report-match-note" role="alert">Separate match · ${escapeHtml(period.name)} · period record ${periodIndex + 1} · roster row ${rowIndex + 1}. Verify the learner and period before sharing.</p>` : ''}
      ${renderReportResultHtml(entry)}
      ${renderStudentAnalysis(analysis, entry, true)}
      ${renderDetailedChart([entry], section)}
      ${renderScoreLedgerHtml(period, learner)}
      ${renderTeacherRemarks(entry)}
      <p class="report-footnote">A = Absent (zero), M = Missing (zero), L = Late (excluded), E = Excused (excluded). Pending entries keep grades provisional.</p>
      <div class="student-report-actions">${renderStudentExport(entry, analysis, `Save ${period.name} PNG`, disambiguate)}</div>
    </article>`;
  }

  function renderStudentReportSvg(first, analysis, disambiguate) {
    const { section, period, learner, result } = first;
    const width=960, ink='#042134', muted='#4d5960', accent='#BB1414', orange='#FFA322';
    const text=(x,y,value,size=14,color=ink,weight=400,extra='')=>{
      const columnWidth = ({573:70,655:80,748:88,848:65})[x];
      const fit = columnWidth && String(value).length * size * .65 > columnWidth ? `textLength="${columnWidth}" lengthAdjust="spacingAndGlyphs"` : '';
      return `<text x="${x}" y="${y}" fill="${color}" font-family="Arial, sans-serif" font-size="${size}" font-weight="${weight}" ${fit} ${extra}>${escapeHtml(value)}</text>`;
    };
    const term = !usesTransmutation(section);
    const nameLines=reportLines(learner.name,31), classLines=reportLines(`${section.level} · ${section.subject} · ${section.section || ''}${disambiguate ? ` · Period record ${first.periodIndex + 1} · Roster row ${first.rowIndex + 1}` : ''}`,64);
    const titleLines=reportLines(`${first.period.name} · Individual grade report`,70), titleOffset=(titleLines.length-1)*18;
    const headerHeight=Math.max(226,102+nameLines.length*35+classLines.length*20+titleOffset);
    let body=`<rect width="960" height="${headerHeight}" fill="${ink}"/><rect x="44" y="28" width="36" height="4" fill="${orange}"/>`;
    titleLines.forEach((line,i)=>body+=text(44,54+i*18,line,13,orange,700));
    nameLines.forEach((line,i)=>body+=text(44,99+titleOffset+i*35,line,30,'#fff',700));
    let metaY=112+titleOffset+nameLines.length*35;
    classLines.forEach(line=>{body+=text(44,metaY,line,14,'#e1e8ed');metaY+=20;});
    body+=text(680,58,reportGradeLabel(first),14,'#fff',600);
    body+=text(680,145,format(first.result.initial.transmuted,0),72,orange,700,'data-grade-emphasis="true"');
    reportLines(first.result.initial.descriptor,25).forEach((line,i)=>body+=text(682,179+i*18,line,14,descriptorReportColor(first.result.initial.descriptor),600));
    let y=headerHeight+28;
    body+=text(44,y,first.complete?'Complete requirements':'Provisional · incomplete requirements',13,first.complete?'#1d6242':accent,700);
    body+=text(916,y,`Generated ${new Date().toLocaleDateString('en-PH',{year:'numeric',month:'short',day:'numeric'})}`,12,muted,400,'text-anchor="end"');y+=28;
    reportLines(`Subject teacher: ${ownerExportName()}`,100).forEach(line=>{body+=text(44,y,line,13,muted);y+=24;});
    body+=text(44,y,`Initial grade: ${format(first.result.initial.rounded,3)} · ${term?'Zero-based grading':'Transmutation applied using current class settings'}`,13,muted);y+=28;
    body += text(44, y, 'Performance analysis', 22, ink, 700, 'data-analysis-heading=""');
    y += 29;
    for (const { title, lines } of analysis.sections) {
      body += text(44, y, title, 16, ink, 700);
      y += 22;
      for (const line of lines) {
        reportLines(line, 58).forEach(part => { body += text(55, y, part, 14, muted); y += 19; });
      }
      y += 10;
    }
    body += `<g data-tommy-note-y="${y}"></g><g data-after-tommy-note="">`;
    const cats=[{key:'ww',label:'Written Works',color:orange},{key:'pt',label:'Performance Tasks',color:accent},{key:'qa',label:state.calendarMode==='trimester'?'Term Assessment':'Quarterly Assessment',color:ink}];
    cats.forEach((cat,i)=>{
      const x=44+i*294,c=result[cat.key];
      body+=`<rect x="${x}" y="${y}" width="280" height="91" fill="#f2f3f4"/><rect x="${x}" y="${y}" width="280" height="4" fill="${cat.color}"/>`;
      body+=text(x+12,y+25,`${cat.label} · ${section.weights[i]}%`,13,ink,700);
      body+=text(x+12,y+51,Number.isFinite(c.percentage) ? `${format(c.percentage,2)}%` : '—',21,ink,700);
      body+=text(x+12,y+72,`${scoreTotal(c)} earned / included HPS`,12,muted);
      body+=text(x+268,y+50,`${format(c.weighted,3)} WS`,12,muted,500,'text-anchor="end"');
    });y+=113;
    body+=renderChartContent([first],section,y);y+=306;
    body+=text(44,y,'Activity record',20,ink,700);y+=36;
    body+=`<rect x="44" y="${y-18}" width="872" height="30" fill="${ink}"/>`;
    [[54,'Activity / learning context'],[437,'Date'],[573,'Raw'],[655,'Added'],[748,'Score'],[848,'HPS']].forEach(([x,v])=>body+=text(x,y+2,v,12,'#fff',700));y+=38;
    let lastKind='';
    assessmentRows(period,learner).forEach(row=>{
      if(row.kind!==lastKind){
        const cat=cats.find(c=>c.key===row.kind),tint=row.kind==='ww'?'#fff0d9':row.kind==='pt'?'#fbe8e8':'#eaf0f4';
        body+=`<rect x="44" y="${y-16}" width="872" height="27" fill="${tint}"/>`+text(54,y+2,`${cat.label} · ${section.weights[cats.indexOf(cat)]}% of initial grade`,13,ink,700);y+=34;lastKind=row.kind;
      }
      const start=y,code=String(row.score).toUpperCase(),markColor=({A:'#a64b00',L:'#806400',M:'#BB1414',E:'#175fa6'})[code]||ink;
      const titleLines=reportLines(`${row.kind.toUpperCase()} ${row.index+1} · ${row.meta.title || 'Untitled activity'}`,43);
      titleLines.forEach((line,i)=>body+=text(54,start+i*18,line,13,ink,700));
      const raw=row.ledger?.entries.length?row.ledger.raw:row.score,bonus=(row.ledger?.entries||[]).reduce((n,e)=>n+e.points,0);
      body+=text(437,start,row.date||'—',12,muted)+text(573,start,raw===''?'—':raw,13,markColor)+text(655,start,bonus?`+${addedPointsText(row.ledger.entries)}*`:'—',13,accent,600)+text(748,start,row.score===''?'—':row.score,15,markColor,700)+text(848,start,row.hps===''?'—':row.hps,13);
      y+=Math.max(24,titleLines.length*18);
      if(row.meta.competency||row.meta.topic)reportLines([row.meta.competency&&`Competency: ${row.meta.competency}`,row.meta.topic&&`Topic: ${row.meta.topic}`].filter(Boolean).join(' · '),108).forEach(line=>{body+=text(60,y,line,12,muted);y+=17;});
      ledgerNotes(row).forEach(note=>reportLines(note,104).forEach(line=>{body+=text(60,y,line,12,accent);y+=17;}));
      if(['A','M','E','L'].includes(code)){body+=text(60,y,({A:'A · Absent · counted as 0 / HPS',M:'M · Missing · counted as 0 / HPS',L:'L · Late · excluded from calculation',E:'E · Excused · excluded from calculation'})[code],12,markColor);y+=17;}
      if(row.score==='' && row.hps!==''){body+=text(60,y,'Not recorded · incomplete requirement',12,muted);y+=17;}
      y+=15;
    });y+=20;
    ['* Added points are separate from the original raw score. Cancelled additions remain in history.','A = Absent (zero); L = Late (excluded); M = Missing (zero); E = Excused (excluded).','HPS = highest possible score; WS = weighted score. Missing requirements keep a grade provisional.','CST-R · Individual grade report'].forEach(line=>{body+=text(44,y,line,12,muted);y+=21;});
    y+=24;
    body+=text(44,y,"Teacher's feedback / remarks",20,ink,700);y+=30;
    const remarks = learner.teacherRemarks || 'No remarks entered.';
    reportLines(remarks,100).forEach(line=>{body+=text(54,y,line,14,ink);y+=22;});
    y+=20;
    const height=y+24;
    return `<svg xmlns="http://www.w3.org/2000/svg" class="student-report-svg" width="960" height="${height}" viewBox="0 0 960 ${height}" role="img" aria-label="Comprehensive grade report for ${escapeHtml(learner.name)}, ${escapeHtml(period.name)}"><rect width="960" height="${height}" fill="#fff"/>${body}</g></svg>`;
  }

  function addTommyAssessmentToSvg(svg, article) {
    if (!article?.querySelector('.tommy-trigger[aria-expanded="true"], .tommy-assessment[data-tommy-ready="true"]')) return;
    const heading = svg.querySelector('[data-analysis-heading]');
    heading.textContent = "AI Tommy's performance assessment";
    const editor = article.querySelector('.student-analysis [data-ai-editor]');
    const note = editor?.querySelector('[data-tommy-include]').checked ? editor.querySelector('[data-ai-note]').value.trim() : '';
    if (!note) return;

    const group = svg.querySelector('[data-tommy-note-y]');
    const start = Number(group.dataset.tommyNoteY);
    const lines = note.split(/\r?\n/).flatMap(line => line.trim() ? reportLines(line, 58) : ['']);
    ['Tommy’s feedback', ...lines].forEach((line, index) => {
      const node = document.createElementNS(svg.namespaceURI, 'text');
      node.setAttribute('x', index ? '55' : '44');
      node.setAttribute('y', String(start + 16 + index * 19));
      node.setAttribute('font-family', 'Arial, sans-serif');
      node.setAttribute('font-size', index ? '14' : '16');
      node.setAttribute('font-weight', index ? '400' : '700');
      node.setAttribute('fill', '#042134');
      node.textContent = line;
      group.append(node);
    });
    const extra = 36 + lines.length * 19;
    svg.querySelector('[data-after-tommy-note]').setAttribute('transform', `translate(0 ${extra})`);
    const height = Number(svg.getAttribute('height')) + extra;
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', `0 0 960 ${height}`);
    svg.firstElementChild.setAttribute('height', String(height));
  }

  async function exportStudentReportPng(button) {
    if (button.disabled) return;
    commitActiveFieldEdit();
    button.disabled = true; button.setAttribute('aria-busy', 'true');
    try {
      // Lookup dialogs can stay open while the sheet receives edits or cloud updates.
      // Resolve the original row in current state instead of exporting its cached SVG.
      const { entry, disambiguate } = currentStudentExportEntry(button);
      const template = document.createElement('template');
      template.innerHTML = renderStudentReportSvg(entry, studentAnalysis(entry), disambiguate);
      const svg = template.content.querySelector('.student-report-svg');
      addTommyAssessmentToSvg(svg, button.closest('.report-readable'));
      const { learner, section, period, periodIndex, rowIndex } = entry;
      const name = disambiguate ? `Record ${periodIndex + 1} Row ${rowIndex + 1} · ${learner.name}` : learner.name;
      const clean = value => String(value || '').normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '');
      const filename = [clean(name).slice(0,40), clean(section.section || section.level).slice(0,30), clean(period.name).slice(0,40), 'grades'].filter(Boolean).join('-');
      const width = Number(svg.getAttribute('width')), height = Number(svg.getAttribute('height'));
      const pageHeight = 6000, pages = Math.ceil(height / pageHeight);
      let zip;
      if (pages > 1) { await window.CSTRAssets.ensure('images'); zip = new window.JSZip(); }
      let output;
      for (let page = 0; page < pages; page++) {
        const offset = page * pageHeight, sliceHeight = Math.min(pageHeight, height - offset);
        const clone = svg.cloneNode(true);
        clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        clone.setAttribute('height', sliceHeight); clone.setAttribute('viewBox', `0 ${offset} ${width} ${sliceHeight}`);
        const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], {type:'image/svg+xml;charset=utf-8'}));
        try {
          const image = new Image();
          await new Promise((resolve,reject) => { image.onload=resolve; image.onerror=()=>reject(new Error('Report image could not be decoded')); image.src=url; });
          const canvas = document.createElement('canvas'); canvas.width = width * 2; canvas.height = sliceHeight * 2;
          const context = canvas.getContext('2d'); if (!context) throw new Error('Canvas is unavailable');
          context.scale(2,2); context.drawImage(image,0,0);
          const png = await new Promise(resolve => canvas.toBlob(resolve,'image/png'));
          if (!png) throw new Error('PNG conversion failed');
          if (zip) zip.file(`${filename}-part-${String(page+1).padStart(2,'0')}.png`, await png.arrayBuffer());
          else output = png;
          canvas.width = canvas.height = 0;
        } finally { URL.revokeObjectURL(url); }
      }
      if (zip) output = await zip.generateAsync({type:'blob'});
      if (window.CSTRMobile?.native) { await window.CSTRFiles.deliver(output,filename+(zip?'.zip':'.png')); return; }
      const download = document.createElement('a'), outputUrl = URL.createObjectURL(output);
      download.href=outputUrl; download.download=filename+(zip?'.zip':'.png'); document.body.append(download); download.click(); download.remove();
      setTimeout(()=>URL.revokeObjectURL(outputUrl),1000);
      if (zip) showSaveToast(`Long report exported as ${pages} PNG parts in one ZIP.`);
    } catch(error) { showSaveToast(`Image export failed: ${error.message}`, 'error'); }
    finally { button.disabled=false; button.removeAttribute('aria-busy'); }
  }

  function shortenPeriodLabel(name) {
    const short = {
      "1st Grading": "Q1", "2nd Grading": "Q2", "3rd Grading": "Q3", "4th Grading": "Q4",
      "1st Quarter, 1st Semester": "Q1", "2nd Quarter, 1st Semester": "Q2",
      "1st Quarter, 2nd Semester": "Q3", "2nd Quarter, 2nd Semester": "Q4"
    };
    if (short[name]) return short[name];
    return name.length > 14 ? name.slice(0, 13) + "…" : name;
  }

  function showSearchModal(message, isHtml = false) {
    document.querySelector('.modal-backdrop:has(.search-result-modal)')?.remove();
    const modal = document.createElement("div");
    modal.className = "modal-backdrop";
    modal.innerHTML = `<section class="modal search-result-modal" role="dialog" aria-modal="true" aria-labelledby="studentSearchTitle"><div class="section-heading"><div><p class="eyebrow">Teacher-assisted grade check</p><h2 id="studentSearchTitle">Student result</h2></div>${button(icon("close"), "close-modal", "icon-button", 'aria-label="Close"')}</div><div class="student-results">${isHtml ? message : `<p class="muted">${escapeHtml(message)}</p>`}</div></section>`;
    document.body.append(modal);
  }

  // One-time welcome notice — shown the single first time ANY teacher account
  // successfully logs in on a given device. Every account has identical full
  // functionality; this is purely an informational greeting/disclaimer.
  function showWelcomeModal() {
    document.querySelector(".modal-backdrop.welcome-modal")?.remove();
    const modal = document.createElement("div");
    modal.className = "modal-backdrop welcome-modal";
    modal.innerHTML = `<section class="modal welcome-modal-card" role="dialog" aria-modal="true" aria-labelledby="welcomeModalTitle">
      <p class="eyebrow">First time on this device</p>
      <h2 id="welcomeModalTitle">Before you begin</h2>
      <p class="welcome-modal-subtitle">Your classes, assessment records, and grade reports.</p>
      <div class="stack-actions" style="justify-content:flex-end; margin-top:20px;">${button("Got it, let's start", "close-modal", "button button-primary")}</div>
    </section>`;
    document.body.append(modal);
    modal.querySelector(".welcome-modal-card")?.focus();
  }

  function renderAddClass() {
    const modal = document.createElement("div");
    modal.className = "modal-backdrop";
    modal.innerHTML = `
      <section class="modal" role="dialog" aria-modal="true">
        <div class="section-heading">
          <div><p class="eyebrow">Class Record</p><h2>Add New Class</h2></div>
          ${button(icon("close"), "close-modal", "icon-button", 'aria-label="Close"')}
        </div>
        <div class="settings-grid" style="margin-top: 15px;">
          <label>Grade Level 
            <input id="addClassLevel" placeholder="e.g. Grade 8 or Grade 11" value="${activeGroup === "SHS" ? "Grade 11" : "Grade 8"}">
          </label>
          <label>Subject / Grading Distribution
            <select id="addClassSubjectPreset">
              ${SUBJECT_PRESETS.map(p => `<option value="${p.name}" ${activeGroup === "SHS" && p.name === "SHS Core Subjects / Other Academic Electives" ? "selected" : ""}>${p.label}</option>`).join("")}
              <option value="custom">Other / Custom Subject...</option>
            </select>
          </label>
          <label id="customSubjectWrap" style="display:none;">Custom Subject Name
            <input id="addClassCustomSubject" placeholder="e.g. Robotics & Applied Technology">
          </label>
          <div id="customWeightsWrap" style="display:none;">
            <p class="custom-weights-heading">Custom Grading Distribution</p>
            <div class="custom-weights-row">
              <label>Written Work (WW) %
                <input id="addClassWW" type="number" min="0" max="100" step="any" inputmode="decimal" autocomplete="off" value="20">
              </label>
              <label>Performance Task (PT) %
                <input id="addClassPT" type="number" min="0" max="100" step="any" inputmode="decimal" autocomplete="off" value="50">
              </label>
              <label>Quarterly Assessment (QA) %
                <input id="addClassQA" type="number" min="0" max="100" step="any" inputmode="decimal" autocomplete="off" value="30">
              </label>
            </div>
            <p id="addClassWeightTotal" class="form-note"></p>
            <p class="form-note">Exam split: ST1 30% · ST2 30% · Term Exam 40%.</p>
          </div>
          <label>Subject name (optional override)<input id="addClassSubjectName" value="${safeValue("")}" placeholder="Actual subject name for the school record"></label>
          <label>Reported grade<select id="addClassGradingMode"><option value="school-transmutation" ${"school-transmutation" !== "zero-based" ? "selected" : ""}>School transmutation</option><option value="zero-based" ${"school-transmutation" === "zero-based" ? "selected" : ""}>Zero-based (school-approved class policy)</option></select></label>
          <label>Section Name
            <input id="addClassSection" placeholder="e.g. Saint Alfonso de Orozco">
          </label>
          <label>Color Code Theme
            <select id="addClassTheme">
              ${["purple","green","blue","red","charcoal","baby-blue","deep-red","yellow","orange","pink","gray","black","brown"].map(c => 
                `<option value="${c}">${c.charAt(0).toUpperCase() + c.slice(1)}</option>`
              ).join("")}
            </select>
          </label>
        </div>
        <div class="stack-actions" style="margin-top:24px;">
          <button type="button" class="button button-primary" data-action="save-new-class">Create Class</button>
        </div>
      </section>
    `;
    document.body.append(modal);

    const presetSelect = modal.querySelector("#addClassSubjectPreset");
    const customWrap = modal.querySelector("#customSubjectWrap");
    const customWeightsWrap = modal.querySelector("#customWeightsWrap");
    presetSelect.addEventListener("change", () => {
      const isCustom = presetSelect.value === "custom";
      customWrap.style.display = isCustom ? "grid" : "none";
      customWeightsWrap.style.display = isCustom ? "block" : "none";
    });
    attachCustomWeightLiveTotal(modal, ["addClassWW", "addClassPT", "addClassQA"], "addClassWeightTotal");
  }

  function renderEditSection(sectionId) {
    const section = activeRegistry().find(s => s.id === sectionId);
    if (!section) return;
    const modal = document.createElement("div");
    modal.className = "modal-backdrop";
    const isPreset = SUBJECT_PRESETS.some(p => p.name === (section.gradingCategory || section.subject));

    modal.innerHTML = `
      <section class="modal" role="dialog" aria-modal="true">
        <div class="section-heading">
          <div><p class="eyebrow">Settings</p><h2>Edit Class Section</h2></div>
          ${button(icon("close"), "close-modal", "icon-button", 'aria-label="Close"')}
        </div>
        <div class="settings-grid" style="margin-top: 15px;">
          <label>Grade Level <input id="editSectionLevel" value="${safeValue(section.level)}"></label>
          <label>Subject / Grading Distribution
            <select id="editSectionSubjectPreset">
              ${SUBJECT_PRESETS.map(p => `<option value="${p.name}" ${(section.gradingCategory || section.subject) === p.name ? "selected" : ""}>${p.label}</option>`).join("")}
              <option value="custom" ${!isPreset ? "selected" : ""}>Other / Custom Subject...</option>
            </select>
          </label>
          <label id="editCustomSubjectWrap" style="display:${isPreset ? "none" : "grid"};">Custom Subject Name
            <input id="editSectionCustomSubject" value="${isPreset ? "" : safeValue(section.subject)}">
          </label>
          <div id="editCustomWeightsWrap" style="display:${isPreset ? "none" : "block"};">
            <p class="custom-weights-heading">Custom Grading Distribution</p>
            <div class="custom-weights-row">
              <label>Written Work (WW) %
                <input id="editSectionWW" type="number" min="0" max="100" step="any" inputmode="decimal" autocomplete="off" value="${isPreset ? 20 : section.weights[0]}">
              </label>
              <label>Performance Task (PT) %
                <input id="editSectionPT" type="number" min="0" max="100" step="any" inputmode="decimal" autocomplete="off" value="${isPreset ? 50 : section.weights[1]}">
              </label>
              <label>Quarterly Assessment (QA) %
                <input id="editSectionQA" type="number" min="0" max="100" step="any" inputmode="decimal" autocomplete="off" value="${isPreset ? 30 : section.weights[2]}">
              </label>
            </div>
            <p id="editSectionWeightTotal" class="form-note"></p>
            <p class="form-note">Exam split: ST1 30% · ST2 30% · Term Exam 40%.</p>
          </div>
          <label>Subject name (optional override)<input id="editSectionSubjectName" value="${safeValue(section.subject)}" placeholder="Actual subject name for the school record"></label>
          <label>Reported grade<select id="editSectionGradingMode"><option value="school-transmutation" ${section.gradingMode !== "zero-based" ? "selected" : ""}>School transmutation</option><option value="zero-based" ${section.gradingMode === "zero-based" ? "selected" : ""}>Zero-based (school-approved class policy)</option></select></label>
          <label>Section Name <input id="editSectionSection" value="${safeValue(section.section)}" placeholder="e.g. Saint Alfonso de Orozco"></label>
          <label>Color Code Theme
            <select id="editSectionTheme">
              ${["purple","green","blue","red","charcoal","baby-blue","deep-red","yellow","orange","pink","gray","black","brown"].map(c => 
                `<option value="${c}" ${(section.accent || section.theme) === c ? "selected" : ""}>${c.charAt(0).toUpperCase() + c.slice(1)}</option>`
              ).join("")}
            </select>
          </label>
        </div>
        <div class="stack-actions" style="margin-top:24px; justify-content:space-between; align-items:center;">
          <div>
            ${section.archived 
              ? `<button type="button" class="button button-secondary" data-action="unarchive-section" data-section="${safeValue(section.id)}">${icon("archive")} Restore Class</button> <button type="button" class="button button-danger" data-action="request-delete-section" data-section="${safeValue(section.id)}">${icon("trash")} Delete Permanently</button>`
              : `<button type="button" class="button button-secondary" data-action="archive-section" data-section="${safeValue(section.id)}">${icon("archive")} Archive Class</button>`}
          </div>
          <button type="button" class="button button-primary" data-action="save-section-edit" data-section="${safeValue(section.id)}">Save Changes</button>
        </div>
      </section>
    `;
    document.body.append(modal);

    const presetSelect = modal.querySelector("#editSectionSubjectPreset");
    const customWrap = modal.querySelector("#editCustomSubjectWrap");
    const customWeightsWrap = modal.querySelector("#editCustomWeightsWrap");
    presetSelect.addEventListener("change", () => {
      const isCustom = presetSelect.value === "custom";
      customWrap.style.display = isCustom ? "grid" : "none";
      customWeightsWrap.style.display = isCustom ? "block" : "none";
    });
    attachCustomWeightLiveTotal(modal, ["editSectionWW", "editSectionPT", "editSectionQA"], "editSectionWeightTotal");
  }

  function renderDeleteSectionConfirmation(sectionId) {
    const section = activeRegistry().find((entry) => entry.id === sectionId);
    if (!section || !section.archived) return;
    document.querySelector(".modal-backdrop")?.remove();
    const className = `${section.level} — ${section.subject}${section.section ? ` — ${section.section}` : ""}`;
    const modal = document.createElement("div");
    modal.className = "modal-backdrop";
    modal.innerHTML = `<section class="modal delete-confirmation" role="dialog" aria-modal="true" aria-labelledby="deleteClassTitle">
      <div class="section-heading"><div><p class="eyebrow">Archived class</p><h2 id="deleteClassTitle">Delete permanently?</h2></div>${button(icon("close"), "close-modal", "icon-button", 'aria-label="Close"')}</div>
      <p>This permanently removes <strong>${escapeHtml(className)}</strong>, including every grading period and learner record in this class. A session checkpoint is kept; download a backup first for durable recovery.</p>
      <label class="delete-confirmation-label">Type <strong>DELETE PERMANENTLY</strong> to confirm
        <input id="deleteClassConfirmation" autocomplete="off" spellcheck="false" aria-label="Type DELETE PERMANENTLY to confirm permanent deletion">
      </label>
      <div class="stack-actions delete-confirmation-actions">${button("Cancel", "close-modal", "button button-secondary")} ${button("Delete Permanently", "confirm-delete-section", "button button-danger", `data-section="${safeValue(section.id)}"`)}</div>
    </section>`;
    document.body.append(modal);
    modal.querySelector("#deleteClassConfirmation")?.focus();
  }

  function applyCalendarMode(mode) {
    if (mode !== "legacy" && mode !== "trimester") return;
    state.calendarMode = mode;
    if (mode === "trimester") state.trimesterModeSeen = true;
    const first = activeRegistry().find((section) => !section.archived) || activeRegistry()[0];
    activeSectionId = first ? first.id : "";
    activeGroup = first ? first.group : "JHS";
    activePeriodIndex = 0;
    archiveFilter = "active";
    currentView = "chooser";
    document.querySelector(".modal-backdrop")?.remove();
    markStateDirty();
    render();
  }

  function renderTrimesterConfirmation() {
    document.querySelector(".modal-backdrop")?.remove();
    const modal = document.createElement("div");
    modal.className = "modal-backdrop";
    modal.innerHTML = `<section class="modal" role="dialog" aria-modal="true" aria-labelledby="trimesterSwitchTitle">
      <div class="section-heading"><div><p class="eyebrow">Grading system</p><h2 id="trimesterSwitchTitle">Start trimester classes?</h2></div>${button(icon("close"), "close-modal", "icon-button", 'aria-label="Close"')}</div>
      <p>This starts a new, empty three-term workspace. Each class has its own reported-grade setting.</p>
      <p>Your quarterly and semestral classes are untouched. Switch back to them anytime from the same control.</p>
      <p>Nothing is invented or converted from your existing records.</p>
      <div class="stack-actions">${button("Cancel", "close-modal", "button button-secondary")} ${button("Start empty trimester classes", "confirm-calendar-mode", "button button-primary")}</div>
    </section>`;
    document.body.append(modal);
    modal.querySelector('[data-action="confirm-calendar-mode"]')?.focus();
  }

  function permanentlyDeleteArchivedSection(sectionId) {
    const sectionIndex = activeRegistry().findIndex((entry) => entry.id === sectionId);
    const section = activeRegistry()[sectionIndex];
    const confirmation = document.querySelector("#deleteClassConfirmation")?.value.trim().toUpperCase();
    if (!section || !section.archived) {
      setStatus("Only archived classes can be deleted permanently.", "error");
      return;
    }
    if (confirmation !== "DELETE PERMANENTLY") {
      showSaveToast("Type DELETE PERMANENTLY to confirm this deletion.", "error");
      return;
    }

    const deletedName = `${section.level} ${section.subject}${section.section ? ` — ${section.section}` : ""}`;
    activeRegistry().splice(sectionIndex, 1);
    delete activeSections()[sectionId];
    const nextSection = activeRegistry().find((entry) => !entry.archived) || activeRegistry()[0];
    activeSectionId = nextSection ? nextSection.id : "";
    activeGroup = nextSection ? nextSection.group : "JHS";
    activePeriodIndex = 0;
    currentView = "chooser";
    archiveFilter = "archived";
    document.querySelector(".modal-backdrop")?.remove();
    markStateDirty();
    render();
    setStatus(`Permanently deleted archived class "${deletedName}".`);
    showSaveToast("Archived class permanently deleted. Autosave is queued.", "info");
  }

  function updateLiveSummary(rowIndex) {
    const period = currentPeriod();
    const section = currentSection();
    const learner = period.roster[rowIndex];
    const row = document.querySelector(`[data-learner-row="${rowIndex}"]`);
    if (!row) return;
    const result = learnerResult(getRowCategory(learner) ? {
      ww: learner.ww.map(() => ""),
      pt: learner.pt.map(() => ""),
      qa: learner.qa.map(() => "")
    } : learner, period, section);

    const wwTot = row.querySelector(".summary-ww-total"); if (wwTot) wwTot.textContent = scoreTotal(result.ww);
    const wwPs = row.querySelector(".summary-ww-ps"); if (wwPs) wwPs.textContent = format(result.ww.percentage, 3);
    const wwWs = row.querySelector(".summary-ww-ws"); if (wwWs) wwWs.textContent = format(result.ww.weighted, 3);

    const ptTot = row.querySelector(".summary-pt-total"); if (ptTot) ptTot.textContent = scoreTotal(result.pt);
    const ptPs = row.querySelector(".summary-pt-ps"); if (ptPs) ptPs.textContent = format(result.pt.percentage, 3);
    const ptWs = row.querySelector(".summary-pt-ws"); if (ptWs) ptWs.textContent = format(result.pt.weighted, 3);

    const qaTot = row.querySelector(".summary-qa-total"); if (qaTot) qaTot.textContent = scoreTotal(result.qa);
    const qaPs = row.querySelector(".summary-qa-ps"); if (qaPs) qaPs.textContent = format(result.qa.percentage, 3);
    const qaWs = row.querySelector(".summary-qa-ws"); if (qaWs) qaWs.textContent = format(result.qa.weighted, 3);

    const initCell = row.querySelector(".summary-initial"); if (initCell) initCell.textContent = format(result.initial.rounded, 3);
    const transCell = row.querySelector(".summary-transmuted"); if (transCell) transCell.textContent = format(result.initial.transmuted, 0);
    const descCell = row.querySelector(".summary-descriptor"); if (descCell) descCell.innerHTML = renderSheetGradeStatus(learner, result);

    ["ww", "pt", "qa"].forEach((kind) => row.querySelectorAll(`[data-score="${kind}"]`).forEach((input) => {
      const index = Number(input.dataset.index);
      const cellValue = learner[kind][index];
      const message = scoreIssueMessage(cellValue, period[kind + "Hps"][index]);
      const bad = Boolean(message);
      input.classList.toggle("invalid", bad);
      input.setAttribute("aria-invalid", String(bad));
      input.title = message || "Enter 0–HPS or A, M, E, L.";
      input.dataset.mark = String(cellValue).toUpperCase();
      const control = input.closest(".score-entry")?.querySelector(".score-adjustment");
      if (control) control.outerHTML = scoreAdjustmentControl(learner, kind, rowIndex, index, period.locked);
      input.classList.toggle("code-cell", isAttendanceCode(cellValue));
      input.classList.toggle("code-cell-missing", typeof cellValue === "string" && cellValue.trim().toUpperCase() === "M");
    }));
  }

  function updateAllSummaries() { currentPeriod().roster.forEach((_, index) => updateLiveSummary(index)); }

  function setStatus(message, type = "") {
    const status = document.querySelector("#statusMessage");
    if (status) { status.textContent = message; status.className = `save-status ${type}`; }
    const btn = document.querySelector("#saveChanges");
    if (btn) { btn.classList.toggle("saving", type === "saving"); btn.classList.toggle("error", type === "error"); }
  }

  function syncSaveControl() {
    const btn = document.querySelector("#saveChanges");
    if (!btn) return;

    if (!isSyncConfigured()) {
      btn.disabled = false;
      setStatus("Cloud save isn't ready. Changes save on this device only.");
    } else if (isLoading) {
      btn.disabled = true;
      setStatus("Connecting to live sync... Please wait.", "saving");
    } else if (!isDataLoaded) {
      btn.disabled = true;
      setStatus(lastLoadError
        ? ` DATA LOCKED — connection failed: ${lastLoadError}`
        : " DATA LOCKED: waiting for the live database to respond.", "error");
    } else if (isStale) {
      btn.disabled = false;
      setStatus(" Another device saved changes here. Open Settings to resolve before saving.", "error");
    } else {
      btn.disabled = false;
      setStatus("Ready to save. ✓ (live sync on)");
    }
  }

  async function saveToFirebase({ automatic = false } = {}) {
    if (isLoggingOut) return false;
    const focused = document.activeElement;
    if (focused?.dataset?.hps && hpsEdits.has(focused)) {
      if (automatic) { scheduleAutoSaveMaxWait(); return false; }
      commitHpsField(focused);
    }
    commitPendingBulkFill();
    if (!isSignedIn()) { setStatus("Sign in before saving.", "error"); return false; }
    if (!isSyncConfigured()) {
      if (!automatic) setStatus("Live sync isn't set up yet — see FIREBASE_SETUP.md.", "error");
      return false;
    }
    if (!isDataLoaded) {
      if (!automatic) {
        setStatus(" BLOCKED: Cannot save unsynchronized data. Waiting for live sync to connect.", "error");
        alert("SAFETY BLOCK:\n\nYou are attempting to save before this device has confirmed the current saved data.\n\nTo avoid overwriting and losing class records, saving has been blocked until live sync finishes connecting.");
      }
      return false;
    }
    if (isStale) {
      if (!automatic) {
        setStatus(" BLOCKED: another device saved newer changes here.", "error");
        alert("SAFETY BLOCK:\n\nAnother device saved changes to this same account while you had unsaved edits open here.\n\nTo avoid silently overwriting their changes, saving has been blocked. Open Settings to review and choose which version to keep.");
      }
      return false;
    }

    if (isSaving) {
      saveQueued = true;
      if (!automatic) setStatus("Save queued — finishing the current save first.", "saving");
      return false;
    }

    const savedRevision = stateRevision;
    const savedChangeCount = pendingAutoSaveChanges;
    const stateSnapshot = cloneState(state);
    const currentUser = currentUserKey();
    isSaving = true;
    updateSaveIndicators();
    setStatus(automatic ? "Autosaving..." : "Saving...", "saving");
    try {
      await window.CSTRSync.ready;
      cloudRevision = await window.CSTRSync.save(currentUser, stateSnapshot, cloudRevision);
      lastCloudSavedAt = new Date();
      lastCloudVerifiedAt = lastCloudSavedAt;
      lastSavedRevision = Math.max(lastSavedRevision, savedRevision);
      if (stateRevision === savedRevision) {
        sessionStorage.removeItem(localDraftKey());
        finalizeSavedBatch();
      } else {
        // Edits made during this network request belong to the NEXT save.
        // Never mark them clean or discard their device recovery copy.
        if (preBatchSnapshot) pushVersionSnapshot(preBatchSnapshot);
        preBatchSnapshot = stateSnapshot;
        pendingAutoSaveChanges = Math.max(1, pendingAutoSaveChanges - savedChangeCount);
        lastSavedAt = new Date();
        persistLocalDraft(); updateSaveIndicators(); scheduleAutoSaveMaxWait();
        saveQueued = true;
      }
      const newerEditsPending = pendingAutoSaveChanges > 0;
      setStatus(newerEditsPending ? "Earlier edits saved to cloud; newer edits are still pending." : automatic ? "Autosaved ✓ (live on every device)" : "Saved ✓ (live on every device)");
      showSaveToast(newerEditsPending ? "Earlier edits saved to cloud; newer edits still need saving." : automatic ? "All changes autosaved — live on every device." : "Changes saved — live on every device.");
      return true;
    } catch (error) {
      if (error.code === "sync/conflict") {
        isStale = true; pendingRemoteState = error.remoteState; pendingRemoteRevision = error.revision;
        pendingRemoteAt = error.savedAt;
      }
      setStatus(error.code === "sync/conflict" ? "Newer cloud changes detected. Open Settings to review both versions." : `Save failed: ${error.message}`, "error");
      if (automatic) showSaveToast("Autosave could not reach the live database. Your recovery copy remains on this device.", "error");
      return false;
    } finally {
      isSaving = false;
      void window.CSTRMobile?.checkpoint().catch(() => { window.CSTRRecoveryUnavailable = true; });
      updateSaveIndicators();
      refreshLogoutModal();
      if (saveQueued) {
        saveQueued = false;
        queueAutoSave();
      }
    }
  }

  // Starts (or restarts, e.g. after logging in as a different account) a
  // real-time subscription to this account's data. The first update received
  // is treated as the initial load (same job loadFromGist() used to do);
  // every update after that is a genuine live push from another device and
  // is handled by handleRemoteUpdate().
  function subscribeToSync() {
    if (unsubscribeSync) { unsubscribeSync(); unsubscribeSync = null; }
    isStale = false;
    pendingRemoteState = null;
    pendingRemoteAt = null;
    const requestId = ++loadRequestId;
    isLoading = true;
    lastLoadError = "";
    isDataLoaded = false;
    lastCloudSavedAt = null;
    lastCloudVerifiedAt = null;
    syncSaveControl();
    setStatus("Connecting to live sync...", "saving");

    if (!isSyncConfigured()) {
      // FIREBASE_SETUP.md hasn't been completed yet — fall back to exactly
      // what the app did before any sync existed: this device's own copy.
      const localDraft = restoreLocalDraft();
      if (localDraft) state = localDraft;
      isDataLoaded = true; isLoading = false; pendingAutoSaveChanges = 0;
      commitActiveFieldEdit(); establishCleanBaseline(); render(); updateSaveIndicators(); syncSaveControl();
      if (localDraft) showSaveToast("Restored the latest autosaved copy from this device.", "info");
      return;
    }

    let firstUpdateHandled = false;
    const localDraft = restoreLocalDraft(); // offline fallback only, used only if the network never answers in time

    const offlineFallbackTimer = setTimeout(() => {
      if (firstUpdateHandled || requestId !== loadRequestId) return;
      firstUpdateHandled = true;
      if (localDraft) state = localDraft;
      isDataLoaded = false; isLoading = false; pendingAutoSaveChanges = localDraft ? 1 : 0;
      commitActiveFieldEdit(); establishCleanBaseline(); updateSaveIndicators();
      lastLoadError = "Could not reach the live database (offline?). Working from this device's last saved copy.";
      setStatus(` ${lastLoadError}`, "error");
      if (localDraft) showSaveToast("Offline — restored this tab's draft. Reconnect and review the cloud version before saving.", "info");
      render();
    }, 6000);

    unsubscribeSync = window.CSTRSync.subscribe(
      currentUserKey(),
      (remoteState, meta) => {
        if (requestId !== loadRequestId) return; // a newer subscribe has since started
        clearTimeout(offlineFallbackTimer);
        if (!firstUpdateHandled) {
          firstUpdateHandled = true;
          cloudRevision = meta.revision || 0;
          if (localDraft) pushVersionSnapshot(localDraft);
      state = normalizeState(remoteState || {});
          activePeriodIndex = 0;
          isDataLoaded = true; isLoading = false; lastLoadError = "";
          lastCloudVerifiedAt = new Date();
          pendingAutoSaveChanges = 0;
          commitActiveFieldEdit();
          if (autoSaveMaxWaitTimer) { clearTimeout(autoSaveMaxWaitTimer); autoSaveMaxWaitTimer = null; }
          establishCleanBaseline();
          lastSavedAt = new Date();
          startSaveIndicatorTicker();
          try {
            render();
            setStatus(localDraft ? "Cloud loaded. A recovered draft is available in Settings > Restore a previous version." : "Live sync connected ✓");
          } catch (renderError) {
            console.error("Render after initial sync failed:", renderError);
            setStatus("Data loaded, but the screen didn't refresh. Try switching views (Home / Class Record).", "error");
          }
          return;
        }
        handleRemoteUpdate(remoteState, meta);
      },
      (error) => {
        if (requestId !== loadRequestId) return;
        clearTimeout(offlineFallbackTimer);
        if (firstUpdateHandled) return;
        firstUpdateHandled = true;
        if (localDraft) state = localDraft;
        isDataLoaded = false; isLoading = false; pendingAutoSaveChanges = localDraft ? 1 : 0;
        commitActiveFieldEdit(); establishCleanBaseline(); updateSaveIndicators();
        lastLoadError = error.message;
        setStatus(` Live sync error: ${error.message}. Working from this device's last saved copy.`, "error");
        render();
      }
    );
  }

  // Handles a push that arrives AFTER the initial load — i.e. a genuine
  // change saved from another browser/device for this same account.
  function handleRemoteUpdate(remoteState, meta) {
    isDataLoaded = true; // A real server response is required before cloud writes.
    if (meta.isOwnEcho) return; // hearing our own save reflected back — already applied locally
    lastCloudVerifiedAt = new Date();
    if (pendingAutoSaveChanges === 0 && !isSaving && !isStale) {
      // Nothing unsaved on this device — safe to take the newer copy immediately.
      cloudRevision = meta.revision || 0;
      state = normalizeState(remoteState || {});
      isDataLoaded = true;
      establishCleanBaseline();
      lastSavedAt = new Date();
      try { render(); } catch (renderError) { console.error("Render after live update failed:", renderError); }
      showSaveToast("Updated with changes saved from another device.", "info");
    } else {
      // This device has edits in progress (or is already showing a conflict) —
      // never silently overwrite either side. Stash it for Settings to resolve.
      isStale = true;
      pendingRemoteState = remoteState;
      pendingRemoteAt = meta.savedAt;
      pendingRemoteRevision = meta.revision || 0;
      setStatus(" Another device just saved changes here. Open Settings to review before your next save.", "error");
      showSaveToast("Heads up: another device saved changes while you were editing.", "error");
    }
  }

  // Settings action: keep what's on THIS screen and overwrite the other
  // device's save on the next Save Changes.
  function keepLocalOverRemote() {
    if (!confirm("Replace the reviewed cloud version with this device's entire record? Export backups of both versions first. Newer intervening saves will still be blocked.")) return;
    pushVersionSnapshot(pendingRemoteState);
    cloudRevision = pendingRemoteRevision;
    isStale = false;
    pendingRemoteState = null;
    pendingRemoteAt = null;
    document.querySelector(".modal-backdrop")?.remove();
    render();
    setStatus("Keeping this device's version. Save Changes will now overwrite the other device's copy.", "info");
  }

  // Settings action: discard this device's unsaved edits and take the other
  // device's saved version instead.
  function takeRemoteOverLocal() {
    if (!pendingRemoteState) return;
    const confirmed = confirm("Discard your unsaved edits on THIS device and load the version saved from the other device instead?\n\nA session checkpoint is kept; download a backup first for durable recovery.");
    if (!confirmed) return;
    pushVersionSnapshot(cloneState(state));
    sessionStorage.removeItem(localDraftKey());
    cloudRevision = pendingRemoteRevision;
    state = normalizeState(pendingRemoteState);
    activePeriodIndex = 0;
    isStale = false;
    pendingRemoteState = null;
    pendingRemoteAt = null;
    pendingAutoSaveChanges = 0;
    commitActiveFieldEdit();
    if (autoSaveMaxWaitTimer) { clearTimeout(autoSaveMaxWaitTimer); autoSaveMaxWaitTimer = null; }
    establishCleanBaseline();
    document.querySelector(".modal-backdrop")?.remove();
    render();
    setStatus("Loaded the other device's version ✓");
    showSaveToast("Switched to the version saved from the other device.", "info");
  }

  function renderVersionHistoryList() {
    const history = loadVersionHistory();
    if (!history.length) return `<p class="settings-note">No restore points.</p>`;
    const rows = history.slice().reverse().map((entry, reversedIndex) => {
      const index = history.length - 1 - reversedIndex; // real index into the stored array
      const when = new Date(entry.savedAt);
      const label = Number.isNaN(when.getTime()) ? entry.savedAt : when.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
      return `<li class="version-history-row"><span>${safeValue(label)}</span>${button("Restore", "restore-version", "button button-secondary", `data-version-index="${index}"`)}</li>`;
    }).join("");
    return `<ul class="version-history-list">${rows}</ul>`;
  }

  function renderAccountSection() {
    const user = window.CSTRSync.getCurrentUser ? window.CSTRSync.getCurrentUser() : null;
    const hasPassword = window.CSTRSync.hasPasswordProvider ? window.CSTRSync.hasPasswordProvider(user) : false;
    const isGoogle = Boolean(user && user.providerData && user.providerData.some((p) => p.providerId === "google.com"));
    const emailStr = safeValue(currentUserEmail() || (user && user.email) || "");
    const nameStr = safeValue(currentUserName() || (user && user.displayName) || state.teacher.name || "Teacher");
    const accountType = isGoogle ? "Google / Gmail Account" : hasPassword ? "Email & Password Account" : "Registered Account";

    return `<div class="section-heading" style="margin-top: 22px;"><div><p class="eyebrow">Account</p><h2 style="font-size: 1.1rem;">Account &amp; Password</h2></div></div>
      <div class="settings-account-card">
        <div class="settings-account-avatar">${icon("users")}</div>
        <div class="settings-account-details">
          <span class="settings-account-provider-badge ${hasPassword && !isGoogle ? 'badge-password' : ''}">${escapeHtml(accountType)}</span>
          <p class="settings-account-status">Logged in as <strong>${nameStr}</strong> using <strong>${emailStr}</strong> in ${escapeHtml(accountType)}.</p>
        </div>
      </div>
      ${hasPassword ? `
        <form id="changePasswordForm" class="legacy-login-box" style="margin-top: 10px;">
          <label class="field-label" style="text-align: left;">Current Password
            <input id="currentPassword" type="password" autocomplete="current-password">
          </label>
          <label class="field-label" style="text-align: left; margin-top: 8px;">New Password
            <input id="newPassword" type="password" autocomplete="new-password" placeholder="At least 12 characters">
          </label>
          <label class="field-label" style="text-align: left; margin-top: 8px;">Confirm New Password
            <input id="newPasswordConfirm" type="password" autocomplete="new-password">
          </label>
          <button type="submit" class="button button-primary" data-action="change-password" style="margin-top: 10px;">Change Password</button>
        </form>
      ` : `
        <p class="settings-note">Google sign-in · optional password access.</p>
        <form id="setPasswordForm" class="legacy-login-box" style="margin-top: 10px;">
          <label class="field-label" style="text-align: left;">New Password
            <input id="setPassword" type="password" autocomplete="new-password" placeholder="At least 12 characters">
          </label>
          <label class="field-label" style="text-align: left; margin-top: 8px;">Confirm Password
            <input id="setPasswordConfirm" type="password" autocomplete="new-password">
          </label>
          <button type="submit" class="button button-outline" data-action="set-password" style="margin-top: 10px;">Set Password</button>
        </form>
      `}
      <p id="passwordChangeMsg" class="login-error" role="alert" style="margin-top: 6px;"></p>`;
  }

  async function performChangePassword() {
    const currentInput = document.querySelector("#currentPassword");
    const newInput = document.querySelector("#newPassword");
    const confirmInput = document.querySelector("#newPasswordConfirm");
    const msg = document.querySelector("#passwordChangeMsg");
    const current = currentInput ? currentInput.value : "";
    const next = newInput ? newInput.value : "";
    const confirmValue = confirmInput ? confirmInput.value : "";
    if (msg) { msg.textContent = ""; msg.classList.remove("error"); msg.style.color = ""; }

    if (!current || !next) {
      if (msg) { msg.textContent = "Please fill in both password fields."; msg.classList.add("error"); }
      return;
    }
    if (next.length < 12) {
      if (msg) { msg.textContent = "New password must be at least 12 characters."; msg.classList.add("error"); }
      return;
    }
    if (next !== confirmValue) {
      if (msg) { msg.textContent = "New passwords do not match."; msg.classList.add("error"); }
      return;
    }

    try {
      await window.CSTRSync.changePassword(current, next);
      if (msg) { msg.textContent = "Password changed successfully."; msg.style.color = "#1a7f37"; }
      const form = document.querySelector("#changePasswordForm");
      if (form) form.reset();
    } catch (err) {
      console.error("Change password error:", err);
      if (msg) {
        msg.textContent = ["auth/wrong-password", "auth/invalid-credential"].includes(err.code)
          ? "Current password is incorrect."
          : friendlyAuthErrorMessage(err, "Couldn't change password");
        msg.classList.add("error");
      }
    }
  }

  async function performSetPassword() {
    const newInput = document.querySelector("#setPassword");
    const confirmInput = document.querySelector("#setPasswordConfirm");
    const msg = document.querySelector("#passwordChangeMsg");
    const next = newInput ? newInput.value : "";
    const confirmValue = confirmInput ? confirmInput.value : "";
    if (msg) { msg.textContent = ""; msg.classList.remove("error"); msg.style.color = ""; }

    if (!next || next.length < 12) {
      if (msg) { msg.textContent = "Password must be at least 12 characters."; msg.classList.add("error"); }
      return;
    }
    if (next !== confirmValue) {
      if (msg) { msg.textContent = "Passwords do not match."; msg.classList.add("error"); }
      return;
    }

    try {
      await window.CSTRSync.setInitialPassword(next);
      document.querySelector(".modal-backdrop")?.remove();
      renderSettings();
      const msg2 = document.querySelector("#passwordChangeMsg");
      if (msg2) { msg2.textContent = "Password set! You can now sign in with your email and this password, in addition to Google."; msg2.style.color = "#1a7f37"; }
    } catch (err) {
      console.error("Set password error:", err);
      if (msg) { msg.textContent = friendlyAuthErrorMessage(err, "Couldn't set password"); msg.classList.add("error"); }
    }
  }

  function renderSettings() {
    const modal = document.createElement("div");
    modal.className = "modal-backdrop";
    const syncStatusLine = !isSyncConfigured()
      ? `<p class="settings-note" style="color: var(--danger, #c0392b); border: 1px solid currentColor; border-radius: 8px; padding: 10px 12px;"> Cloud sync unavailable.</p>`
      : isStale
        ? `<p class="settings-note" style="color: var(--danger, #c0392b); border: 1px solid currentColor; border-radius: 8px; padding: 10px 12px;"> Another device saved changes here${pendingRemoteAt ? ` at ${safeValue(new Date(pendingRemoteAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }))}` : ""} while you had unsaved edits. Choose which version to keep:</p>
           <div class="stack-actions">${button("Keep the OTHER device's version", "take-remote-version", "button button-primary")} ${button("Keep THIS device's version", "keep-local-version")}</div>`
        : `<p class="settings-note"> Cloud sync connected.</p>`;
    modal.innerHTML = `<section class="modal settings-modal" role="dialog" aria-modal="true" aria-labelledby="settingsTitle"><div class="section-heading"><div><p class="eyebrow">Workspace preferences</p><h2 id="settingsTitle">Settings</h2></div>${button(icon("close"), "close-modal", "icon-button", 'aria-label="Close"')}</div>
      ${syncStatusLine}
      ${lastLoadError ? `<p class="settings-note" style="color: var(--danger, #c0392b); border: 1px solid currentColor; border-radius: 8px; padding: 10px 12px;"> ${safeValue(lastLoadError)}</p>` : ""}
      ${renderAccountSection()}
      <section class="recovery-tools"><h3>Private recovery</h3><p>Tab recovery clears on logout. Encrypted backups require their passphrase.</p><div class="stack-actions"><button type="button" class="button button-secondary" data-review-action="backup">Download encrypted backup</button><button type="button" class="button button-secondary" data-review-action="import">Restore encrypted backup</button><button type="button" class="button button-secondary" data-review-action="backup-cloud" ${!pendingRemoteState ? "disabled" : ""}>Back up conflicting cloud version</button><button type="button" class="button button-danger" data-review-action="clear">Clear local recovery</button></div><p><a href="mailto:SANCHEZRAMIL2202@GMAIL.COM">Developer support and privacy requests</a>. Do not email passwords or student records.</p></section>
      <div class="section-heading" style="margin-top: 22px;"><div><p class="eyebrow">Recovery</p><h2 style="font-size: 1.1rem;">Restore a previous version</h2></div></div>
      <p class="settings-note">Restoring replaces the current workspace and saves it when connected. Checkpoints stay in this tab until logout.</p>
      ${renderVersionHistoryList()}
      </section>`;
    document.body.append(modal);
  }

  function restoreVersion(index) {
    const history = loadVersionHistory();
    const entry = history[index];
    if (!entry || !entry.state) { setStatus("That version could not be found.", "error"); return; }
    const when = new Date(entry.savedAt);
    const label = Number.isNaN(when.getTime()) ? entry.savedAt : when.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    const confirmed = confirm(`Restore the version from ${label}?\n\nThis replaces everything currently on screen with that earlier version and saves right away.`);
    if (!confirmed) return;

    // Preserve whatever is currently on screen as its own checkpoint first,
    // in case this restore turns out to be the wrong call.
    const stateBeforeRestore = cloneState(state);

    state = normalizeState(entry.state);
    activePeriodIndex = 0;
    commitActiveFieldEdit();
    if (autoSaveMaxWaitTimer) { clearTimeout(autoSaveMaxWaitTimer); autoSaveMaxWaitTimer = null; }
    pendingAutoSaveChanges = 0;
    preBatchSnapshot = stateBeforeRestore;
    markStateDirty();
    document.querySelector(".modal-backdrop")?.remove();
    render();
    setStatus("Previous version restored ✓");
    if (isSyncConfigured() && isDataLoaded && !isStale) {
      saveToFirebase();
    } else {
      persistLocalDraft();
      showSaveToast("Previous version restored in this tab. Reconnect and resolve conflicts before cloud saving.", "info");
    }
  }

  function choosePhoto() { document.querySelector("#photoInput")?.click(); }

  function handlePhoto(file) {
    const allowedType = file && ["image/png", "image/jpeg"].includes(file.type);
    const allowedExtension = file && /\.(png|jpe?g)$/i.test(file.name);
    if (!allowedType || !allowedExtension) { showSaveToast("Only .png, .jpg, and .jpeg image files are accepted.", "error"); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const image = new Image();
      image.onload = () => {
        const scale = Math.min(1, 500 / Math.max(image.width, image.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.width * scale)); canvas.height = Math.max(1, Math.round(image.height * scale));
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        state.photo = canvas.toDataURL(file.type === "image/png" ? "image/png" : "image/jpeg", 0.88);
        markStateDirty();
        render();
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function fieldStartColumn(target, period = currentPeriod()) {
    const wwLen = period.wwDates.length;
    const ptLen = period.ptDates.length;
    if (target.dataset.nameRow !== undefined) return 0;
    if (target.dataset.score === "ww") return 1 + Number(target.dataset.index);
    if (target.dataset.score === "pt") return 1 + wwLen + Number(target.dataset.index);
    if (target.dataset.score === "qa") return 1 + wwLen + ptLen + Number(target.dataset.index);
    return null;
  }

  function getCellCoords(input) {
    const row = Number(input.dataset.nameRow !== undefined ? input.dataset.nameRow : input.dataset.row);
    const col = fieldStartColumn(input);
    return (Number.isFinite(row) && col !== null) ? { row, col } : null;
  }

  // True when `input` is the cell a multi-cell selection was dragged out
  // from (its "anchor") — the one cell where typing is still visible live
  // while the rest of the selected block waits to receive the same value
  // once the edit is committed.
  function isMultiSelectAnchor(input) {
    const bounds = getSelectionBounds();
    if (!bounds || (bounds.minRow === bounds.maxRow && bounds.minCol === bounds.maxCol)) return false;
    const coords = getCellCoords(input);
    if (!coords) return false;
    return coords.row === selectionState.startRow && coords.col === selectionState.startCol;
  }

  function getSelectionBounds() {
    if (!selectionState.active && selectionState.startRow === null) return null;
    const minRow = Math.min(selectionState.startRow, selectionState.endRow);
    const maxRow = Math.max(selectionState.startRow, selectionState.endRow);
    const minCol = Math.min(selectionState.startCol, selectionState.endCol);
    const maxCol = Math.max(selectionState.startCol, selectionState.endCol);
    return { minRow, maxRow, minCol, maxCol };
  }

  function highlightSelection() {
    const bounds = getSelectionBounds();
    document.querySelectorAll(".record-table tbody :is(input, textarea[data-name-row])").forEach((input) => {
      const coords = getCellCoords(input);
      if (!coords || !bounds) { input.classList.remove("cell-selected"); return; }
      const isSelected = coords.row >= bounds.minRow && coords.row <= bounds.maxRow &&
                         coords.col >= bounds.minCol && coords.col <= bounds.maxCol &&
                         (bounds.minRow !== bounds.maxRow || bounds.minCol !== bounds.maxCol);
      input.classList.toggle("cell-selected", isSelected);
    });
  }

  function clearSelection() {
    selectionState = { active: false, startRow: null, startCol: null, endRow: null, endCol: null };
    fillArmed = false;
    document.querySelectorAll(".cell-selected").forEach((el) => el.classList.remove("cell-selected"));
  }

  // Bulk-fill-by-typing: once a multi-cell block/row/column is selected and
  // the user types a new value into the anchor cell (the cell the drag
  // started from), committing that edit (Enter, Tab/click away, or starting
  // a new selection) copies the anchor's final value into every other cell
  // in the selected block — vertically down a column, horizontally across a
  // row, or across a rectangular block of both. Score/HPS-style cells run
  // the same sanitizeScoreValue() rule as normal typing and manual paste;
  // the name column copies the text as-is. "BOYS"/"GIRLS" divider rows are
  // always skipped so a sweeping selection can never overwrite a category
  // label or its (intentionally always-blank) score cells.
  //
  // Deliberately does NOT call render(): it patches only the affected rows'
  // existing <input> elements and recalculated summary cells directly, the
  // same lightweight approach normal single-cell typing already uses. This
  // keeps focus/scroll position on the rest of the page completely
  // undisturbed, and — critically — avoids replacing DOM nodes in the
  // middle of a click elsewhere on the page (e.g. clicking another button
  // right after typing a fill value), which could otherwise cause that
  // click to silently do nothing.
  function commitPendingBulkFill() {
    if (!fillArmed) return;
    fillArmed = false;

    const bounds = getSelectionBounds();
    const isMulti = bounds && (bounds.minRow !== bounds.maxRow || bounds.minCol !== bounds.maxCol);
    if (!isMulti) return;

    const period = currentPeriod();
    if (!period || !period.roster || period.locked) return;
    const srcRow = selectionState.startRow;
    const srcCol = selectionState.startCol;
    const wwLen = period.wwDates.length;
    const ptLen = period.ptDates.length;
    const qaLen = period.qaDates.length;
    const totalCols = 1 + wwLen + ptLen + qaLen;
    if (!Number.isFinite(srcRow) || srcCol === null || srcRow >= period.roster.length || srcCol >= totalCols) return;

    const srcLearner = period.roster[srcRow];
    let rawValue = "";
    if (srcCol === 0) rawValue = srcLearner.name || "";
    else if (srcCol <= wwLen) rawValue = srcLearner.ww[srcCol - 1] || "";
    else if (srcCol <= wwLen + ptLen) rawValue = srcLearner.pt[srcCol - 1 - wwLen] || "";
    else rawValue = srcLearner.qa[srcCol - 1 - wwLen - ptLen] || "";

    let cellsFilled = 0;
    let skippedCategoryRows = 0;
    let nameColumnTouched = false;
    const affectedRows = [];

    for (let r = bounds.minRow; r <= bounds.maxRow; r++) {
      if (r >= period.roster.length) continue;
      const learner = period.roster[r];
      if (getRowCategory(learner)) { skippedCategoryRows += 1; continue; }
      let rowChanged = false;
      for (let c = bounds.minCol; c <= bounds.maxCol; c++) {
        if (c >= totalCols) continue;
        if (c === 0) { learner.name = rawValue; nameColumnTouched = true; }
        else if (c <= wwLen) window.CSTRRecordTools.setScore(learner, "ww", c - 1, sanitizeScoreValue(rawValue));
        else if (c <= wwLen + ptLen) window.CSTRRecordTools.setScore(learner, "pt", c - 1 - wwLen, sanitizeScoreValue(rawValue));
        else window.CSTRRecordTools.setScore(learner, "qa", c - 1 - wwLen - ptLen, sanitizeScoreValue(rawValue));
        cellsFilled += 1;
        rowChanged = true;
      }
      if (rowChanged) affectedRows.push(r);
    }

    if (!cellsFilled) { clearSelection(); return; }

    // Re-sync each touched row's inputs and computed summaries straight from
    // state, exactly like a normal single-cell edit does for its own row.
    affectedRows.forEach((r) => {
      const rowEl = document.querySelector(`[data-learner-row="${r}"]`);
      if (!rowEl) return;
      const learner = period.roster[r];
      if (bounds.minCol === 0) {
        const nameInput = rowEl.querySelector("[data-name-row]");
        if (nameInput) nameInput.value = learner.name;
      }
      ["ww", "pt", "qa"].forEach((kind) => {
        rowEl.querySelectorAll(`[data-score="${kind}"]`).forEach((cellInput) => {
          const idx = Number(cellInput.dataset.index);
          cellInput.value = learner[kind][idx];
        });
      });
      updateLiveSummary(r);
    });

    if (nameColumnTouched) { updateAllNumberingAndCounts(); adjustNameColumnWidth(); }

    clearSelection();
    markStateDirty();

    const rowsCount = bounds.maxRow - bounds.minRow + 1;
    const colsCount = bounds.maxCol - bounds.minCol + 1;
    const label = rawValue === "" ? "(blank)" : rawValue;
    const note = skippedCategoryRows ? ` (${skippedCategoryRows} divider row${skippedCategoryRows === 1 ? "" : "s"} skipped)` : "";
    setStatus(`Bulk-filled "${label}" across ${rowsCount} row${rowsCount === 1 ? "" : "s"} × ${colsCount} column${colsCount === 1 ? "" : "s"}.${note}`);
  }

  app.addEventListener("mousedown", (event) => {
    // Flush any pending type-to-fill BEFORE reacting to this new mousedown —
    // whether it starts a fresh selection elsewhere or clicks a button — so
    // the previous selection's typed value is never silently dropped.
    commitPendingBulkFill();
    const input = event.target.closest(".record-table tbody :is(input, textarea[data-name-row])");
    if (!input || event.button !== 0) { if (!event.target.closest(".record-table tbody")) clearSelection(); return; }
    // A locked period's cells are all `disabled`, but this guards multi-cell
    // select/fill/paste/cut/copy too, since they all key off this selection.
    const activePeriod = currentPeriod();
    if (activePeriod && activePeriod.locked) return;
    const coords = getCellCoords(input);
    if (!coords) return;
    selectionState.active = true;
    selectionState.startRow = selectionState.endRow = coords.row;
    selectionState.startCol = selectionState.endCol = coords.col;
    highlightSelection();
  });

  app.addEventListener("mouseover", (event) => {
    if (!selectionState.active || event.buttons !== 1) return;
    const input = event.target.closest(".record-table tbody :is(input, textarea[data-name-row])");
    if (!input) return;
    const coords = getCellCoords(input);
    if (!coords) return;
    selectionState.endRow = coords.row;
    selectionState.endCol = coords.col;
    highlightSelection();
  });

  document.addEventListener("mouseup", () => { if (selectionState.active) selectionState.active = false; });

  document.addEventListener("keydown", (event) => {
    const bounds = getSelectionBounds();
    const hasMultiSelection = bounds && (bounds.minRow !== bounds.maxRow || bounds.minCol !== bounds.maxCol);
    if (!hasMultiSelection) return;

    if (event.key === "Escape") {
      document.querySelectorAll(".subject-picker[open],.sheet-help[open],.column-options[open],.period-settings[open],.roster-options[open]").forEach(node => node.removeAttribute("open")); clearSelection(); return; }

    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      fillArmed = false; // the block is being wiped, so any not-yet-committed typed fill is moot
      const period = currentPeriod();
      if (period.locked) { clearSelection(); return; }
      const wwLen = period.wwDates.length;
      const ptLen = period.ptDates.length;
      const qaLen = period.qaDates.length;
      const totalCols = 1 + wwLen + ptLen + qaLen;

      for (let r = bounds.minRow; r <= bounds.maxRow; r++) {
        const l = period.roster[r];
        if (getRowCategory(l)) continue;
        for (let c = bounds.minCol; c <= bounds.maxCol; c++) {
          if (c >= totalCols) continue;
          if (c === 0) l.name = "";
          else if (c <= wwLen) window.CSTRRecordTools.setScore(l, "ww", c - 1, "");
          else if (c <= wwLen + ptLen) window.CSTRRecordTools.setScore(l, "pt", c - 1 - wwLen, "");
          else window.CSTRRecordTools.setScore(l, "qa", c - 1 - wwLen - ptLen, "");
        }
      }
      markStateDirty();
      render();
      setStatus(`Cleared selected block.`);
      return;
    }
  });

  document.addEventListener("copy", (event) => {
    const bounds = getSelectionBounds();
    if (!bounds || (bounds.minRow === bounds.maxRow && bounds.minCol === bounds.maxCol && document.activeElement.tagName === "INPUT")) return;
    const period = currentPeriod();
    const lines = [];
    const wwLen = period.wwDates.length;
    const ptLen = period.ptDates.length;
    const qaLen = period.qaDates.length;
    const totalCols = 1 + wwLen + ptLen + qaLen;

    for (let r = bounds.minRow; r <= bounds.maxRow; r++) {
      const rowVals = [];
      const l = period.roster[r];
      for (let c = bounds.minCol; c <= bounds.maxCol; c++) {
        if (c >= totalCols) continue;
        if (c === 0) rowVals.push(l.name || "");
        else if (c <= wwLen) rowVals.push(l.ww[c - 1] || "");
        else if (c <= wwLen + ptLen) rowVals.push(l.pt[c - 1 - wwLen] || "");
        else rowVals.push(l.qa[c - 1 - wwLen - ptLen] || "");
      }
      lines.push(rowVals.join("\t"));
    }
    event.clipboardData.setData("text/plain", lines.join("\n"));
    event.preventDefault();
    setStatus(`Copied ${bounds.maxRow - bounds.minRow + 1} rows × ${bounds.maxCol - bounds.minCol + 1} columns to clipboard.`);
  });

  document.addEventListener("cut", (event) => {
    const bounds = getSelectionBounds();
    if (!bounds || (bounds.minRow === bounds.maxRow && bounds.minCol === bounds.maxCol && document.activeElement.tagName === "INPUT")) return;
    fillArmed = false; // the block is being cut out, so any not-yet-committed typed fill is moot
    const period = currentPeriod();
    const lines = [];
    const wwLen = period.wwDates.length;
    const ptLen = period.ptDates.length;
    const qaLen = period.qaDates.length;
    const totalCols = 1 + wwLen + ptLen + qaLen;

    for (let r = bounds.minRow; r <= bounds.maxRow; r++) {
      const rowVals = [];
      const l = period.roster[r];
      if (getRowCategory(l)) { lines.push([l.name || ""].join("\t")); continue; }
      for (let c = bounds.minCol; c <= bounds.maxCol; c++) {
        if (c >= totalCols) continue;
        if (c === 0) { rowVals.push(l.name || ""); l.name = ""; }
        else if (c <= wwLen) { rowVals.push(l.ww[c - 1] || ""); window.CSTRRecordTools.setScore(l, "ww", c - 1, ""); }
        else if (c <= wwLen + ptLen) { rowVals.push(l.pt[c - 1 - wwLen] || ""); window.CSTRRecordTools.setScore(l, "pt", c - 1 - wwLen, ""); }
        else { rowVals.push(l.qa[c - 1 - wwLen - ptLen] || ""); window.CSTRRecordTools.setScore(l, "qa", c - 1 - wwLen - ptLen, ""); }
      }
      lines.push(rowVals.join("\t"));
    }
    event.clipboardData.setData("text/plain", lines.join("\n"));
    event.preventDefault();
    markStateDirty();
    render();
    setStatus(`Cut ${bounds.maxRow - bounds.minRow + 1} rows × ${bounds.maxCol - bounds.minCol + 1} columns.`);
  });

  function summarizeUnsavedChanges() {
    if (pendingAutoSaveChanges === 0) return [];
    const before = preBatchSnapshot || createInitialState();
    const changes = [];
    const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
    if (changed(before.teacher, state.teacher)) {
      const fields = { name: "name", age: "age", specialization: "specialization", level: "school level", bio: "bio" };
      changes.push(`Teacher profile: ${Object.keys(fields).filter(key => changed(before.teacher?.[key], state.teacher?.[key])).map(key => fields[key]).join(", ")}`);
    }
    if (before.photo !== state.photo) changes.push("Teacher photo");
    if (before.calendarMode !== state.calendarMode) changes.push("Selected grading workspace");
    [["Quarterly / Semestral", "registry", "sections"], ["Trimester", "registryTri", "sectionsTri"]].forEach(([mode, registryKey, sectionsKey]) => {
      const oldRegistry = before[registryKey] || [];
      const newRegistry = state[registryKey] || [];
      const oldClasses = new Map(oldRegistry.map(item => [item.id, item]));
      const newClasses = new Map(newRegistry.map(item => [item.id, item]));
      new Set([...oldClasses.keys(), ...newClasses.keys()]).forEach(id => {
        const oldClass = oldClasses.get(id), newClass = newClasses.get(id);
        const label = newClass || oldClass;
        const className = `${label.subject || "Class"}${label.section ? ` · ${label.section}` : ""} (${mode})`;
        if (!oldClass || !newClass) { changes.push(`${!oldClass ? "Added" : "Removed"} class: ${className}`); return; }
        if (changed(oldClass, newClass)) {
          const fields = ["level", "subject", "gradingCategory", "gradingMode", "section", "weights", "theme", "archived"].filter(key => changed(oldClass[key], newClass[key]));
          changes.push(`Class ${fields.join(", ") || "settings"}: ${className}`);
        }
        const oldPeriods = before[sectionsKey]?.[id]?.periods || [];
        const newPeriods = state[sectionsKey]?.[id]?.periods || [];
        if (oldPeriods.length !== newPeriods.length) changes.push(`Grading periods: ${className}`);
        for (let index = 0; index < Math.min(oldPeriods.length, newPeriods.length); index += 1) {
          const oldPeriod = oldPeriods[index], newPeriod = newPeriods[index];
          const periodLabel = `${className} · ${newPeriod.name || `period ${index + 1}`}`;
          if (oldPeriod.name !== newPeriod.name || oldPeriod.locked !== newPeriod.locked) changes.push(`Period settings: ${periodLabel}`);
          const kinds = ["ww", "pt", "qa"];
          const changedColumns = kinds.filter(kind => oldPeriod[`${kind}Dates`].length !== newPeriod[`${kind}Dates`].length);
          if (changedColumns.length) changes.push(`Score columns (${changedColumns.map(kind => kind.toUpperCase()).join(", ")}): ${periodLabel}`);
          const activityChanges = [];
          kinds.forEach(kind => {
            const oldDates = oldPeriod[`${kind}Dates`], newDates = newPeriod[`${kind}Dates`];
            const oldHps = oldPeriod[`${kind}Hps`], newHps = newPeriod[`${kind}Hps`];
            const oldMeta = oldPeriod.activityMeta?.[kind] || [], newMeta = newPeriod.activityMeta?.[kind] || [];
            for (let slot = 0; slot < Math.max(oldDates.length, newDates.length); slot += 1) {
              const prefix = `${kind.toUpperCase()} ${slot + 1}`;
              if (String(oldDates[slot] ?? "") !== String(newDates[slot] ?? "")) activityChanges.push(`${prefix} date`);
              if (String(oldHps[slot] ?? "") !== String(newHps[slot] ?? "")) activityChanges.push(`${prefix} HPS`);
              ["title", "competency", "topic"].forEach(field => { if (String(oldMeta[slot]?.[field] ?? "") !== String(newMeta[slot]?.[field] ?? "")) activityChanges.push(`${prefix} ${field}`); });
            }
          });
          if (activityChanges.length) changes.push(`Activities: ${activityChanges.slice(0, 3).join(", ")}${activityChanges.length > 3 ? ` +${activityChanges.length - 3} more` : ""} · ${periodLabel}`);
          if (changed(oldPeriod.roster.map(item => item.name), newPeriod.roster.map(item => item.name))) changes.push(`Learner names or rows: ${periodLabel}`);
          let scoreCount = 0;
          const scoreLearners = new Set();
          for (let row = 0; row < Math.max(oldPeriod.roster.length, newPeriod.roster.length); row += 1) {
            kinds.forEach(kind => {
              const oldScores = oldPeriod.roster[row]?.[kind] || [], newScores = newPeriod.roster[row]?.[kind] || [];
              for (let slot = 0; slot < Math.max(oldScores.length, newScores.length); slot += 1) {
                if (String(oldScores[slot] ?? "") !== String(newScores[slot] ?? "")) {
                  scoreCount += 1;
                  scoreLearners.add(newPeriod.roster[row]?.name || oldPeriod.roster[row]?.name || `row ${row + 1}`);
                }
              }
            });
          }
          if (scoreCount) changes.push(`${scoreCount} score entr${scoreCount === 1 ? "y" : "ies"}: ${periodLabel}${scoreLearners.size === 1 ? ` · ${[...scoreLearners][0]}` : ""}`);
        }
      });
    });
    return changes.length ? changes : ["Other class record changes"];
  }

  function logoutDialogContent() {
    const dirty = pendingAutoSaveChanges > 0;
    const cloudReady = isSyncConfigured() && isDataLoaded && !isStale;
    const unverifiedLocalCopy = !cloudReady && Boolean(restoreLocalDraft());
    const summary = dirty ? summarizeUnsavedChanges() : unverifiedLocalCopy ? ["Local recovery copy may contain changes that are not in cloud"] : [];
    const current = !dirty && cloudReady && !isSaving;
    const status = isSaving ? "A cloud save is in progress. Wait for its result before logging out."
      : isStale ? "Another device changed the cloud record. Review the conflict in Settings before deciding."
      : !isSyncConfigured() ? "Cloud save is unavailable. This browser may hold a recovery copy."
      : !isDataLoaded ? "The cloud copy is unverified on this device. A local recovery copy may exist."
      : dirty ? `${pendingAutoSaveChanges} change${pendingAutoSaveChanges === 1 ? " is" : "s are"} not saved to cloud.`
      : lastCloudSavedAt ? `All changes saved to cloud at ${lastCloudSavedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`
      : `This record was loaded and verified from cloud${lastCloudVerifiedAt ? ` at ${lastCloudVerifiedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}. No edits are pending.`;
    return `<div class="section-heading"><div><p class="eyebrow">Before you leave</p><h2 id="logoutTitle">Log out of your class record?</h2></div>${button(icon("close"), "close-modal", "icon-button", 'aria-label="Close"')}</div>
      <p class="logout-status ${current ? "is-current" : "is-pending"}" role="status">${escapeHtml(status)}</p>
      ${summary.length ? `<div class="logout-changes"><strong>${dirty ? "Changes since the last save" : "Local copy to check"}</strong><ul>${summary.slice(0, 6).map(item => `<li>${escapeHtml(item)}</li>`).join("")}${summary.length > 6 ? `<li>And ${summary.length - 6} more changed areas</li>` : ""}</ul></div>` : ""}
      ${!current ? '<p class="logout-recovery">Logging out clears local recovery for this account. Unsaved changes will be lost unless you first download an encrypted backup.</p>' : ""}
      <div class="logout-actions"><button type="button" class="button button-secondary" data-review-action="backup">Download encrypted backup</button>${current ? button("Cloud copy current — log out", "confirm-logout", "button button-primary") : cloudReady && dirty && !isSaving ? button("Save to cloud, then log out", "save-then-logout", "button button-primary") : ""}
        ${button("Double-check changes · cancel", "close-modal", "button button-secondary")}</div>
      ${!current && !isSaving ? `<div class="logout-destructive">${button("Discard unsaved changes and log out", "logout-without-save", "button button-danger")}</div>` : ""}`;
  }

  function showLogoutModal() {
    commitHpsField(document.activeElement);
    commitPendingBulkFill();
    document.querySelector("#logoutModal")?.remove();
    const modal = document.createElement("div");
    modal.id = "logoutModal";
    modal.className = "modal-backdrop";
    modal.innerHTML = `<section class="modal logout-modal" role="dialog" aria-modal="true" aria-labelledby="logoutTitle">${logoutDialogContent()}</section>`;
    document.body.append(modal);
    modal.querySelector("[data-action='close-modal']")?.focus();
  }

  function refreshLogoutModal() {
    const dialog = document.querySelector("#logoutModal .logout-modal");
    if (dialog) dialog.innerHTML = logoutDialogContent();
  }

  async function performLogout() {
    if (isLoggingOut || isSaving) return;
    isLoggingOut = true;
    mobileEntryKind='ww'; mobileEntryIndex=0; mobileFilter='';
    const recoveryKeys = [localDraftKey(), versionHistoryKey()];
    try {
      window.CSTROfficialSync?.reset();
      if (window.CSTRSync?.signOut) await window.CSTRSync.signOut();
    } catch (error) {
      isLoggingOut = false;
      showSaveToast(`Could not log out: ${error.message}`, "error");
      return;
    }
    if (unsubscribeSync) { unsubscribeSync(); unsubscribeSync = null; }
    ++loadRequestId;
    if (autoSaveTimer) { clearTimeout(autoSaveTimer); autoSaveTimer = null; }
    if (autoSaveMaxWaitTimer) { clearTimeout(autoSaveMaxWaitTimer); autoSaveMaxWaitTimer = null; }
    commitActiveFieldEdit();
    isStale = false; pendingRemoteState = null; pendingRemoteAt = null; isDataLoaded = false; isLoading = false;
    lastCloudSavedAt = null; lastCloudVerifiedAt = null; lastSavedAt = null;
    pendingAutoSaveChanges = 0; stateRevision = 0; lastSavedRevision = 0; preBatchSnapshot = null;
    state = createInitialState();
    ["cstr-class-record-login", "cstr-class-record-user", "cstr-class-record-email", "cstr-class-record-name"].forEach(key => sessionStorage.removeItem(key));
    recoveryKeys.forEach(key => { sessionStorage.removeItem(key); localStorage.removeItem(key); });
    try { await window.CSTRMobile?.clearRecovery(); }
    catch (_) { alert("Signed out, but encrypted device recovery could not be cleared. Close the app and contact support before sharing this device."); }
    isLoggingOut = false;
    document.querySelector("#logoutModal")?.remove();
    currentView = "home";
    render();
  }

  // Form submit listeners (Enter key on any of these forms). Attached to
  // `document`, not `app`, because Settings is a modal appended directly to
  // document.body — outside #app — so its forms wouldn't bubble to an
  // app-scoped listener.
  document.addEventListener("submit", (event) => {
    if(event.target.matches('[data-mobile-search]')) {
      event.preventDefault(); const query=document.querySelector('#mobileStudentSearch').value.trim();
      event.target.closest('.modal-backdrop').remove();
      const input=document.querySelector('#studentSearch');if(input)input.value=query;
      searchStudent(); return;
    }
    const id = event.target && event.target.id;
    if (id === "signinForm") { event.preventDefault(); performEmailSignIn(); }
    if (id === "changePasswordForm") { event.preventDefault(); performChangePassword(); }
    if (id === "setPasswordForm") { event.preventDefault(); performSetPassword(); }
  });

  document.addEventListener("click", (event) => {
    const target = event.target.closest("[data-action]");
    if (!target) return;
    const action = target.dataset.action;
    if (target.disabled) return;
    if (['go-home','go-records','select-section'].includes(action)) requestAnimationFrame(()=>window.scrollTo({top:0,left:0,behavior:'instant'}));
    if(action==='select-section'&&target.dataset.section!==activeSectionId)mobileFilter='';
    if (action === 'open-web-workspace') { void window.CSTRMobile?.openWebsite(); return; }
    if (action === 'mobile-find' || action === 'mobile-more') { openMobileMore(action === 'mobile-find'); return; }
    if (action === 'mobile-previous' || action === 'mobile-next') {
      commitActiveFieldEdit(); mobileEntryIndex += action === 'mobile-next' ? 1 : -1; render();
      document.querySelector('[data-mobile-activity]')?.focus(); return;
    }
    if (target.closest('.mobile-menu') && !['close-modal'].includes(action)) target.closest('.modal-backdrop').remove();
    if (action === "add-score-points") { openScoreAdjustment(target); return; }
    if (action === "add-bulk-points") { openBulkPoints(target); return; }
    if (action === "cancel-score-points") { openScoreAdjustment(target, true); return; }
    if (action === "report-period") { selectReportPeriod(target); return; }
    if (action === "toggle-sidebar" || action === "expand-search") {
      setSidebarCollapsed(action === "expand-search" ? false : !sidebarCollapsed, true);
      try { localStorage.setItem("cstr-sidebar-collapsed", String(sidebarCollapsed)); } catch (_) {}
      if (action === "expand-search") document.querySelector("#studentSearch")?.focus();
      sizeSheetWorkspace();
      return;
    }
    if (action === "choose-sheet-subject") {
      const section = currentSection();
      if (sectionHasLockedPeriod(section)) { showSaveToast("Unlock all periods before changing grading weights.", "error"); return; }
      const value = target.dataset.subject;
      if (value === "custom") { renderEditSection(section.id); return; }
      const preset = SUBJECT_PRESETS.find(p => p.name === value);
      if (!preset) return;
      const issue = window.CSTRGrading.gradingIssue({ ...section, gradingCategory: preset.name, weights: preset.weights });
      if (issue) { showSaveToast(issue, "error"); return; }
      section.subject = preset.name;
      section.weights = [...preset.weights];
      section.gradingCategory = preset.name;
      document.querySelector(".subject-picker")?.removeAttribute("open");
      markStateDirty(); render();
      setStatus("Subject and grading weights updated.");
      return;
    }

    if (action === "google-login") {
      if (!signInInProgress) showTeacherAccess({ allowGoogle: true, opener: target });
      return;
    }
    // Note: email-signin, change-password, and
    // set-password are NOT handled here even though their buttons carry
    // data-action — they're type="submit" buttons inside <form> elements,
    // so a click already triggers the form's native submit event. Handling
    // them here too would fire each action twice per click (once from this
    // click listener, once from the submit listener below). The submit
    // listener alone already covers both mouse clicks and Enter-key submits.
    if (action === "forgot-password") {
      event.preventDefault();
      performForgotPassword();
    }
    if (action === "show-signin") {
      event.preventDefault();
      showSignInPanel();
    }
    if (action === "request-teacher-access") {
      event.preventDefault();
      showTeacherAccess({ opener: target });
    }
    if (action === "show-legacy-claim") {
      event.preventDefault();
      showLegacyClaimPanel();
    }
    if (action === "complete-new-teacher") {
      const user = window.CSTRSync.getCurrentUser();
      if (user) {
        completeNewTeacherSignup(user);
      } else {
        const err = document.querySelector("#onboardError");
        if (err) { err.textContent = "Your sign-in session expired. Please close this dialog and sign in with Google again."; err.classList.add("error"); }
      }
    }
    if (action === "complete-link-legacy") {
      const user = window.CSTRSync.getCurrentUser();
      if (user) {
        completeOnboardLegacyLink(user);
      } else {
        const err = document.querySelector("#onboardError");
        if (err) { err.textContent = "Your sign-in session expired. Please close this dialog and sign in with Google again."; err.classList.add("error"); }
      }
    }
    if (action === "onboard-cancel") {
      event.preventDefault();
      const onboarding = document.querySelector(".modal-backdrop.onboarding-modal");
      if (window.CSTRSync && window.CSTRSync.signOut) {
        window.CSTRSync.signOut().then(() => onboarding?.remove()).catch(error => showSaveToast(`Could not sign out: ${error.message}`, "error"));
      } else onboarding?.remove();
    }

    if (action === "add-col") {
      changeColumnCount(target.dataset.kind, 1);
    }
    if (action === "remove-col") {
      changeColumnCount(target.dataset.kind, -1);
    }
    if (action === "bulk-add-col" || action === "bulk-remove-col") {
      const kind = target.dataset.kind;
      const countInput = document.querySelector(`[data-column-count="${kind}"]`);
      const count = Math.min(50, Math.max(1, Number.parseInt(countInput && countInput.value, 10) || 1));
      changeColumnCount(kind, action === "bulk-add-col" ? count : -count);
    }
    if (action === "add-roster-slots") {
      const countInput = document.querySelector('[data-column-count="roster"]');
      const count = Math.min(100, Math.max(1, Number.parseInt(countInput && countInput.value, 10) || 10));
      addRosterSlots(count);
    }
    if (action === "delete-roster-row") {
      deleteRosterRow(Number(target.dataset.row));
    }
    if (action === "toggle-lock-period") {
      toggleLockPeriod();
    }
    if (action === "delete-period") {
      requestDeletePeriod();
    }
    if (action === "confirm-delete-period") {
      deletePeriod();
    }

    if (action === "open-bulk-export") { renderBulkExportModal(); return; }
    if (action === "open-consolidated-print") { renderConsolidatedPrintModal(); return; }
    if (action === "download-bulk-export") { void exportBulkRecords(target); return; }
    if (action === "export-excel") renderExcelExportModal();
    if (action === "export-official") { renderOfficialExportModal(); return; }
    if (action === "fill-official-sheets") { openOfficialSync(); return; }
    if (action === "export-official-pdf") { exportOfficialGradeSheet("pdf", target); return; }
    if (action === "export-official-word") { exportOfficialGradeSheet("word", target); return; }

    if (action === "set-archive-filter") {
      archiveFilter = target.dataset.filter;
      render();
    }

    if (action === "archive-section") {
      const secId = target.dataset.section;
      const section = activeRegistry().find(s => s.id === secId);
      if (section) {
        section.archived = true;
        document.querySelector(".modal-backdrop")?.remove();
        markStateDirty();
        render();
        setStatus(`Class "${section.subject}" moved to archive storage.`);
      }
    }

    if (action === "unarchive-section") {
      const secId = target.dataset.section;
      const section = activeRegistry().find(s => s.id === secId);
      if (section) {
        section.archived = false;
        document.querySelector(".modal-backdrop")?.remove();
        markStateDirty();
        render();
        setStatus(`Class "${section.subject}" restored to active records.`);
      }
    }

    if (action === "request-delete-section") {
      renderDeleteSectionConfirmation(target.dataset.section);
    }

    if (action === "confirm-delete-section") {
      permanentlyDeleteArchivedSection(target.dataset.section);
    }

    if (action === "download-school-excel") void exportCurrentSheet();
    if (action === "open-add-class") renderAddClass();
    if (action === "save-new-class") {
      const level = document.querySelector("#addClassLevel").value.trim() || "Grade 8";
      const presetSelect = document.querySelector("#addClassSubjectPreset");
      const isCustomSubject = presetSelect ? presetSelect.value === "custom" : false;
      let subject = presetSelect ? presetSelect.value : "Science";
      if (subject === "custom") {
        const customInput = document.querySelector("#addClassCustomSubject");
        subject = (customInput && customInput.value.trim()) || "General Subject";
      }
      const sectionName = document.querySelector("#addClassSection").value.trim();
      const theme = document.querySelector("#addClassTheme").value;

      let weights;
      if (isCustomSubject) {
        weights = readCustomWeightInputs(document, ["addClassWW", "addClassPT", "addClassQA"]);
        if (!weights) {
          showSaveToast("Custom grading weights must be zero or greater and add up to exactly 100% (WW + PT + QA).", "error");
          return;
        }
      } else {
        weights = matchSubjectWeights(subject);
      }
      const isSHS = /\b(?:11|12)\b/.test(level);
      const group = isSHS ? "SHS" : "JHS";

      const newId = "class-" + Date.now();
      const subjectTitle = document.querySelector("#addClassSubjectName").value.trim() || subject;
      const gradingMode = document.querySelector("#addClassGradingMode").value;
      const newClass = { id: newId, group, level, subject: subjectTitle, gradingCategory: isCustomSubject ? "custom" : subject, gradingMode, section: sectionName, weights, theme, accent: theme, rosterSize: 50, archived: false };
      const issue = window.CSTRGrading.gradingIssue(newClass);
      if (issue) { showSaveToast(issue, "error"); return; }

      activeRegistry().push(newClass);
      activeSections()[newId] = { periods: [initialPeriod(newClass, state.calendarMode)] };
      activeGroup = group;
      activeSectionId = newId;
      archiveFilter = "active";
      markStateDirty();
      render();
      setStatus(`New class "${subject}" created with ${weights.join("/")}% weights distribution.`);
      document.querySelector(".modal-backdrop")?.remove();
    }

    if (action === "open-edit-section") renderEditSection(target.dataset.section);
    if (action === "close-modal") document.querySelector(".modal-backdrop")?.remove();
    if (action === "save-section-edit") {
      const section = activeRegistry().find(s => s.id === target.dataset.section);
      if (section) {
        if (sectionHasLockedPeriod(section)) { setStatus("Unlock all periods before changing class grading settings.", "error"); return; }
        const level = document.querySelector("#editSectionLevel").value.trim();
        const presetSelect = document.querySelector("#editSectionSubjectPreset");
        const isCustomSubject = presetSelect ? presetSelect.value === "custom" : false;
        let subject = presetSelect ? presetSelect.value : section.subject;
        if (subject === "custom") {
          const customInput = document.querySelector("#editSectionCustomSubject");
          subject = (customInput && customInput.value.trim()) || section.subject;
        }
        const weights = isCustomSubject ? readCustomWeightInputs(document, ["editSectionWW", "editSectionPT", "editSectionQA"]) : matchSubjectWeights(subject);
        const group = /\b(?:11|12)\b/.test(level) ? "SHS" : "JHS";
        const gradingCategory = isCustomSubject ? "custom" : subject;
        const issue = window.CSTRGrading.gradingIssue({ level, group, gradingCategory, weights });
        if (issue) { showSaveToast(issue, "error"); return; }
        const theme = document.querySelector("#editSectionTheme").value;
        Object.assign(section, {
          level, group, weights, gradingCategory, theme, accent: theme,
          subject: document.querySelector("#editSectionSubjectName").value.trim() || subject,
          gradingMode: document.querySelector("#editSectionGradingMode").value,
          section: document.querySelector("#editSectionSection").value.trim()
        });

        markStateDirty();
        render();
        setStatus(`Section "${section.subject}" updated. Grading weights: ${section.weights.join("/")}%.`);
      }
      document.querySelector(".modal-backdrop")?.remove();
    }

    if (action === "logout") showLogoutModal();
    if (action === "confirm-logout") {
      if (pendingAutoSaveChanges || isSaving || !isDataLoaded || isStale || !isSyncConfigured()) { refreshLogoutModal(); return; }
      performLogout();
    }
    if (action === "logout-without-save") performLogout();
    if (action === "save-then-logout") {
      const logoutModal = document.querySelector("#logoutModal");
      target.disabled = true;
      target.textContent = "Saving to cloud…";
      saveToFirebase().then(saved => {
        if (document.querySelector("#logoutModal") !== logoutModal) return;
        if (saved && pendingAutoSaveChanges === 0 && !isSaving && !isStale) performLogout();
        else refreshLogoutModal();
      });
    }
    if (action === "go-home") { currentView = "home"; render(); }
    if (action === "go-records") { currentView = "chooser"; render(); }
    if (action === "select-calendar-mode") {
      const mode = target.dataset.mode;
      if (mode === state.calendarMode || (mode !== "legacy" && mode !== "trimester")) return;
      if (mode === "trimester" && !state.trimesterModeSeen && !state.registryTri.length) renderTrimesterConfirmation();
      else applyCalendarMode(mode);
      return;
    }
    if (action === "confirm-calendar-mode") { applyCalendarMode("trimester"); return; }
    if (action === "select-group") { 
      activeGroup = target.dataset.group; 
      const firstInGroup = activeRegistry().find((section) => section.group === activeGroup && !section.archived) || activeRegistry().find((section) => section.group === activeGroup) || activeRegistry()[0];
      activeSectionId = firstInGroup ? firstInGroup.id : ""; 
      activePeriodIndex = 0; 
      currentView = "chooser"; 
      render(); 
    }
    if (action === "select-section") { activeSectionId = target.dataset.section; activeGroup = currentSection().group; activePeriodIndex = 0; currentView = "record"; render(); }
    if (action === "select-period") selectRecordPeriod(Number(target.dataset.period));
    if (action === "select-entry-view") selectEntryView(target.dataset.view, true);
    if (action === "add-period") addPeriod();
    if (action === "save-changes") saveToFirebase();
    if (action === "open-settings") renderSettings();
    if (action === "take-remote-version") takeRemoteOverLocal();
    if (action === "keep-local-version") keepLocalOverRemote();
    if (action === "restore-version") restoreVersion(Number(target.dataset.versionIndex));
    if (action === "choose-photo") choosePhoto();
    if (action === "search-student") searchStudent();
    if (action === "draft-student-feedback") void draftStudentFeedback(target);
    if (action === 'tommy-find-field') {
      selectEntryView('sheet');
      const field = app.querySelector(`.record-table ${target.dataset.field}`);
      field?.scrollIntoView({ block: 'center', inline: 'nearest' });
      field?.focus({ preventScroll: true });
    }
    if (action === "cancel-student-feedback") activeFeedback.get(target.closest(".report-ai"))?.abort();
    if (action === "export-student-png") exportStudentReportPng(target);
  });

  // Keydown shortcuts
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      const openPanels = document.querySelectorAll(".subject-picker[open],.sheet-help[open],.column-options[open],.period-settings[open],.roster-options[open]");
      openPanels.forEach(panel => { if (panel.contains(document.activeElement)) panel.querySelector("summary")?.focus({ preventScroll: true }); panel.removeAttribute("open"); });
      const registrationModal = document.querySelector(".regcode-modal-backdrop");
      const standardModal = document.querySelector(".modal-backdrop");
      if (registrationModal || standardModal) {
        event.preventDefault();
        (registrationModal || standardModal).remove();
        return;
      }
    }
    if (event.key === "Enter") {
      if (event.target && event.target.id === "studentSearch") {
        event.preventDefault();
        searchStudent();
        return;
      }
      // Note: login-screen fields no longer need special-casing here — they're
      // all inside real <form> elements now, so Enter already triggers the
      // native submit event, which the document "submit" listener handles.

      // Pressing Enter right after typing into a multi-cell selection's
      // anchor cell commits the bulk fill immediately, without needing to
      // click away or Tab out first.
      if (!event.isComposing && fillArmed && event.target && isMultiSelectAnchor(event.target)) {
        event.preventDefault();
        commitPendingBulkFill();
      }
      if (!event.isComposing && event.target.matches?.('.record-table textarea[data-name-row]')) event.preventDefault();
    }
  });

  // Identifies which logical cell/field a text input belongs to, so repeated
  // keystrokes (typing, backspacing, clearing) on the SAME cell are grouped
  // into one logical change instead of one per keystroke.
  function getFieldKeyForInput(input) {
    if (input.dataset.nameRow !== undefined) return `name:${activeSectionId}:${activePeriodIndex}:${input.dataset.nameRow}`;
    if (input.dataset.teacher !== undefined) return `teacher:${input.dataset.teacher}`;
    if (input.dataset.periodName !== undefined) return `periodName:${activeSectionId}:${activePeriodIndex}`;
    if (input.dataset.date) return `date:${activeSectionId}:${activePeriodIndex}:${input.dataset.date}:${input.dataset.index}`;
    if (input.dataset.activityField) return `activity:${activeSectionId}:${activePeriodIndex}:${input.dataset.activityKind}:${input.dataset.activityIndex}:${input.dataset.activityField}`;
    if (input.dataset.score) return `score:${activeSectionId}:${activePeriodIndex}:${input.dataset.score}:${input.dataset.row}:${input.dataset.index}`;
    if (input.dataset.hps) return `hps:${activeSectionId}:${activePeriodIndex}:${input.dataset.hps}:${input.dataset.index}`;
    return null;
  }

  function sizeSheetWorkspace() {
    const wrap = document.querySelector(".table-wrap");
    if (!wrap || wrap.hidden) return;
    // Desktop uses a viewport-height flex workspace; DOM edits cannot collapse it.
    if (window.innerWidth >= 1000) wrap.style.removeProperty("height");
    else wrap.style.height = Math.max(340, window.innerHeight - (wrap.getBoundingClientRect().top + window.scrollY) - 18) + "px";
  }
  // Enter narrow layouts with navigation retracted, keeping the sheet visible.
  matchMedia("(max-width: 760px)").addEventListener("change", event => {
    if (!event.matches || sidebarCollapsed) return;
    setSidebarCollapsed(true);
    sizeSheetWorkspace();
  });
  window.addEventListener("resize", sizeSheetWorkspace, { passive: true });
  window.addEventListener("resize", fitSectionName, { passive: true });
  function commitHpsField(input) {
    if (!input?.dataset?.hps || !hpsEdits.has(input)) return;
    const previous = hpsEdits.get(input);
    hpsEdits.delete(input);
    const period = currentPeriod();
    if (!period || period.locked) return;
    if(String(previous??'')===String(input.value))return;
    const result = adjustRecordHps(period, input.dataset.hps, Number(input.dataset.index), previous, input.value);
    document.querySelectorAll(`input[data-score="${input.dataset.hps}"][data-index="${input.dataset.index}"]`).forEach(cell => {
      cell.value = period.roster[Number(cell.dataset.row)][input.dataset.hps][Number(input.dataset.index)];
    });
    updateAllSummaries();
    refreshEditableStudentReport();
    markFieldEditDirty(getFieldKeyForInput(input));
    if (result.capped || result.restored) showSaveToast(`${result.capped} score(s) capped; ${result.restored} restored. Original scores retained unless explicitly edited.`, "info");
  }
  app.addEventListener("focusin", event => {
    const input = event.target;
    if (input.dataset?.hps) hpsEdits.set(input, currentPeriod()[input.dataset.hps + "Hps"][Number(input.dataset.index)]);
  });
  app.addEventListener("change", event => commitHpsField(event.target));
  app.addEventListener("change", event => {
    if (event.target.matches('[data-entry-view]')) {
      selectEntryView(event.target.value);
    }
    if (event.target.matches('[data-entry-row]')) {
      activeOneLearnerRowIndex = Number(event.target.value);
      render();
    }
    if(event.target.matches('[data-mobile-kind]')) { mobileEntryKind=event.target.value;mobileEntryIndex=0;render(); }
    if(event.target.matches('[data-mobile-activity]')) { mobileEntryIndex=Number(event.target.value);render(); }
    if(event.target.matches('[data-mobile-period]')) selectRecordPeriod(Number(event.target.value));
    if (event.target.matches('.editable-student-report [data-name-row]')) render();
  });
  document.addEventListener("click", event => {
    document.querySelectorAll(".subject-picker[open],.sheet-help[open],.column-options[open],.period-settings[open],.roster-options[open]").forEach(node => {
      if (!node.contains(event.target)) node.removeAttribute("open");
    });
  });

  // Real-time input handling
  app.addEventListener("input", (event) => {
    const input = event.target;
    if(input.matches('[data-mobile-filter]')) { mobileFilter=input.value;refreshMobileEntry();return; }
    let stateChanged = false;
    if ((input.dataset.score || input.dataset.date || input.dataset.hps || input.dataset.activityField || input.dataset.nameRow !== undefined) && currentPeriod()?.locked) return;
    if (input.dataset.nameRow !== undefined) { 
      const rowIndex = Number(input.dataset.nameRow);
      const learner = currentPeriod().roster[rowIndex];
      learner.name = input.value;
      stateChanged = true;
      const cat = getRowCategory(learner);
      if (cat) {
        // A heading edit must not erase previously entered score arrays or history.
        render();
      } else {
        const rowEl = document.querySelector(`[data-learner-row="${rowIndex}"]`);
        if (rowEl && rowEl.classList.contains("row-category")) {
          render();
        } else {
          updateLiveSummary(rowIndex);
          updateAllNumberingAndCounts();
        }
      }
      adjustNameColumnWidth();
    }
    if (input.dataset.teacher !== undefined) { state.teacher[input.dataset.teacher] = input.value; stateChanged = true; }
    if (input.dataset.periodName !== undefined) { currentPeriod().name = input.value; stateChanged = true; }
    if (input.dataset.date) {
      if (input.value && !calendarDate(input.value)) return;
      currentPeriod()[`${input.dataset.date}Dates`][Number(input.dataset.index)] = input.value;
      document.querySelectorAll(`[data-date="${input.dataset.date}"][data-index="${input.dataset.index}"]`).forEach(peer => { if (peer !== input) peer.value = input.value; peer.closest("td,label,th")?.querySelector(".legacy-date")?.remove(); });
      stateChanged = true;
    }
    if (input.dataset.activityField) {
      currentPeriod().activityMeta[input.dataset.activityKind][Number(input.dataset.activityIndex)][input.dataset.activityField] = input.value;
      document.querySelectorAll(`textarea[data-activity-kind="${input.dataset.activityKind}"][data-activity-index="${input.dataset.activityIndex}"][data-activity-field="${input.dataset.activityField}"]`).forEach(peer => {
        if (peer !== input) peer.value = input.value;
        sizeActivityTextarea(peer);
      });
      if (input.dataset.activityField === "role") { const position = rememberTableScroll(); render(); restoreTableScroll(position); }
      stateChanged = true;
    }
    if (input.dataset.score) {
      const kind = input.dataset.score; const row = Number(input.dataset.row); const index = Number(input.dataset.index);
      const sanitized = sanitizeScoreValue(input.value);
      if (sanitized !== input.value) input.value = sanitized;
      window.CSTRRecordTools.setScore(currentPeriod().roster[row], kind, index, sanitized); updateLiveSummary(row);
      if (input.closest('.editable-student-report')) {
        const hps = currentPeriod()[kind + 'Hps'][index];
        const bad = Boolean(scoreIssue(sanitized, hps));
        input.classList.toggle('invalid', bad);
        input.setAttribute('aria-invalid', String(bad));
      }
      stateChanged = true;
    }
    if (input.dataset.hps) {
      if (!hpsEdits.has(input)) hpsEdits.set(input, currentPeriod()[input.dataset.hps + "Hps"][Number(input.dataset.index)]);
      currentPeriod()[input.dataset.hps + "Hps"][Number(input.dataset.index)] = input.value;
      const invalid = invalidMaximum(input.value);
      document.querySelectorAll(`[data-hps="${input.dataset.hps}"][data-index="${input.dataset.index}"]`).forEach(peer => {
        if (peer !== input) peer.value = input.value;
        peer.classList.toggle("invalid", invalid);
        peer.setAttribute("aria-invalid", String(invalid));
      });
      updateAllSummaries(); stateChanged = true;
    }
    if (stateChanged) {
      if (sheetEntryView === 'one' && currentView === 'record') refreshEditableStudentReport();
      refreshMobileEntry(input.dataset.score ? Number(input.dataset.row) : undefined);
      const fieldKey = getFieldKeyForInput(input);
      if (fieldKey) markFieldEditDirty(fieldKey); else markStateDirty();
      // A real edit landed on the cell a multi-cell selection was dragged
      // from — arm the bulk fill so the rest of the selected row/column/
      // block picks up this same value once the edit is committed.
      if (isMultiSelectAnchor(input)) fillArmed = true;
    }
  });

  // Leaving a field (click elsewhere, Tab, etc.) closes its logical-edit
  // grouping right away, instead of waiting for the idle timeout, and — if
  // a multi-cell selection is waiting on a typed fill value — commits that
  // bulk fill now.
  app.addEventListener("focusout", (event) => {
    commitHpsField(event.target);
    commitActiveFieldEdit();
    commitPendingBulkFill();
  });

  // Change events (such as interactive subject switcher in class sheet)
  app.addEventListener("change", (event) => {
    if (event.target.id === "photoInput") handlePhoto(event.target.files[0]);
    if (event.target.dataset.teacher !== undefined) { state.teacher[event.target.dataset.teacher] = event.target.value; markStateDirty(); }

    if (event.target.dataset.action === "change-sheet-subject") {
      const section = currentSection();
      const val = event.target.value;
      if (val === "custom") {
        renderEditSection(section.id);
        return;
      }
      section.subject = val;
      section.weights = matchSubjectWeights(val);
      section.gradingCategory = val;
      markStateDirty();
      render();
      setStatus(`Class subject changed to ${val}. Weights updated to ${section.weights.join("/")}%.`);
    }
  });

  function applyBulkPaste(startRow, startCol, text) {
    const section = currentSection();
    const period = currentPeriod();
    if (period && period.locked) { setStatus("This grading period is locked and can't be edited.", "error"); return; }
    if (!Number.isFinite(startRow) || startCol === null) return;

    const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    if (!lines.length) return;

    let rowsFilled = 0;
    let truncated = false;

    const wwLen = period.wwDates.length;
    const ptLen = period.ptDates.length;
    const qaLen = period.qaDates.length;
    const totalCols = 1 + wwLen + ptLen + qaLen;

    lines.forEach((line, lineOffset) => {
      const rowIndex = startRow + lineOffset;
      if (rowIndex >= period.roster.length) { truncated = true; return; }
      const learner = period.roster[rowIndex];
      if (getRowCategory(learner)) return;
      const cells = line.split("\t");
      cells.forEach((cellValue, cellOffset) => {
        const column = startCol + cellOffset;
        if (column >= totalCols) { truncated = true; return; }
        const value = cellValue.trim();
        if (column === 0) { learner.name = value; return; }
        if (column <= wwLen) { window.CSTRRecordTools.setScore(learner, "ww", column - 1, sanitizeScoreValue(value)); return; }
        if (column <= wwLen + ptLen) { window.CSTRRecordTools.setScore(learner, "pt", column - 1 - wwLen, sanitizeScoreValue(value)); return; }
        window.CSTRRecordTools.setScore(learner, "qa", column - 1 - wwLen - ptLen, sanitizeScoreValue(value));
      });
      rowsFilled += 1;
    });

    clearSelection();
    markStateDirty();
    render();
    const overflowNote = truncated ? " Some pasted data went past the roster size or the last QA column and was left out." : "";
    setStatus(`Bulk paste filled ${rowsFilled} row${rowsFilled === 1 ? "" : "s"}.${overflowNote}`);
  }

  app.addEventListener("paste", (event) => {
    const target = event.target;
    const isPasteable = target && target.dataset && (target.dataset.nameRow !== undefined || target.dataset.score !== undefined);
    if (!isPasteable && !selectionState.active) return;
    const text = (event.clipboardData || window.clipboardData).getData("text");
    if (!text || !/[\t\n\r]/.test(text)) return;
    event.preventDefault();

    const bounds = getSelectionBounds();
    if (bounds) {
      applyBulkPaste(bounds.minRow, bounds.minCol, text);
    } else {
      const coords = getCellCoords(target);
      if (coords) applyBulkPaste(coords.row, coords.col, text);
    }
  });

  function startSaveIndicatorTicker() {
    if (saveIndicatorTicker) return;
    // Refreshes the relative "X minutes ago" wording even when nothing new is edited.
    saveIndicatorTicker = setInterval(updateSaveIndicators, 30 * 1000);
  }

  function initApp() {
    sessionStorage.removeItem("cstr-class-record-login");
    render();
    if (window.CSTRSync && window.CSTRSync.onAuthStateChanged) {
      window.CSTRSync.onAuthStateChanged(async (firebaseUser) => {
        if (firebaseUser) {
          if (signInInProgress) return;
          try {
            const approved = await window.CSTRRegistration.isApproved(firebaseUser);
            if (window.CSTRSync.getCurrentUser()?.uid !== firebaseUser.uid) return;
            if (!approved) {
              await window.CSTRSync.signOut();
              showTeacherAccess({ opener: document.querySelector('[data-action="request-teacher-access"]') });
              return;
            }
            const profile = await window.CSTRSync.getUserProfile(firebaseUser.uid);
            if (window.CSTRSync.getCurrentUser()?.uid !== firebaseUser.uid) return;
            if (profile && profile.dataKey) {
              sessionStorage.setItem("cstr-class-record-login", "true");
              sessionStorage.setItem("cstr-class-record-user", profile.dataKey);
              sessionStorage.setItem("cstr-class-record-email", firebaseUser.email || "");
              sessionStorage.setItem("cstr-class-record-name", profile.name || firebaseUser.displayName || "");
              // Only start the sync if it's not already in progress.
              // performGoogleLogin() may have already called subscribeToSync() a moment ago,
              // so we guard here to avoid kicking off a second redundant subscription.
              if (!isDataLoaded && !isLoading) {
                render();
                subscribeToSync();
              }
            } else if (sessionStorage.getItem("cstr-class-record-login") !== "true") {
              showOnboardingModal(firebaseUser);
            }
          } catch (err) {
            console.error("Auth state restore error:", err);
          }
        } else {
          document.querySelector(".onboarding-modal")?.remove();
          if (unsubscribeSync) { unsubscribeSync(); unsubscribeSync = null; }
          ++loadRequestId; isDataLoaded = false; isLoading = false;
          if (autoSaveTimer) { clearTimeout(autoSaveTimer); autoSaveTimer = null; }
          if (autoSaveMaxWaitTimer) { clearTimeout(autoSaveMaxWaitTimer); autoSaveMaxWaitTimer = null; }
          state = createInitialState(); pendingAutoSaveChanges = 0;
          if (sessionStorage.getItem("cstr-class-record-login") === "true") {
            sessionStorage.removeItem("cstr-class-record-login");
            sessionStorage.removeItem("cstr-class-record-user");
            sessionStorage.removeItem("cstr-class-record-email");
            sessionStorage.removeItem("cstr-class-record-name");
            render();
          }
        }
      });
    } else if (sessionStorage.getItem("cstr-class-record-login") === "true") {
      subscribeToSync();
      startSaveIndicatorTicker();
    }
  }


  document.addEventListener("click", async event => {
    const action = event.target.closest("[data-review-action]")?.dataset.reviewAction;
    if (!action) return;
    try {
      if (action === "backup" || action === "backup-cloud") {
        await CSTRBackup.download(action === "backup-cloud" ? pendingRemoteState : cloneState(state));
      } else if (action === "import") {
        if (!isDataLoaded || isStale || isSaving) throw new Error("Connect and resolve pending saves or conflicts before importing.");
        const imported = await CSTRBackup.importFile();
        if (!imported || !confirm("Replace this workspace with the selected backup? Its grades and learners will replace the current record and autosave. Download a backup of the current workspace first.")) return;
        pushVersionSnapshot(cloneState(state)); state = normalizeState(imported); markStateDirty(); render();
      } else if (action === "clear" && confirm("Clear recovery drafts and checkpoints for this account on this browser? Cloud records and downloaded backups remain available.")) {
        for (const key of [localDraftKey(), versionHistoryKey()]) { sessionStorage.removeItem(key); localStorage.removeItem(key); }
        await window.CSTRMobile?.checkpoint();
        document.querySelector(".settings-modal")?.parentElement.remove(); renderSettings();
      }
    } catch (error) { alert(error.message); }
  });

  let mobileScoreTarget=null,mobileFocusTimer=null;
  function placeMobileScore(){
    if(!mobileScoreTarget?.isConnected||document.activeElement!==mobileScoreTarget||innerWidth>1000)return;
    const score=mobileScoreTarget.getBoundingClientRect(),header=document.querySelector('.app-header')?.getBoundingClientRect();
    const tools=document.querySelector('.phone-code-tools')?.getBoundingClientRect();
    const top=Math.max(0,header?.bottom||0)+12,bottom=Math.min(window.visualViewport?.height||innerHeight,tools?.top||innerHeight)-12;
    if(bottom-top>=score.height)window.scrollBy({top:score.top-(top+bottom-score.height)/2,behavior:'instant'});
    else mobileScoreTarget.scrollIntoView({block:'center',behavior:'instant'});
  }
  app.addEventListener('focusin',event=>{if(event.target.matches('.phone-entry [data-score]')){mobileScoreTarget=event.target;document.querySelector('.phone-code-tools')?.classList.add('is-active');clearTimeout(mobileFocusTimer);mobileFocusTimer=setTimeout(()=>requestAnimationFrame(placeMobileScore),150);}});
  window.visualViewport?.addEventListener('resize',()=>requestAnimationFrame(placeMobileScore));
  document.addEventListener('focusin',event=>{if(!event.target.closest('.phone-code-tools')&&!event.target.matches('.phone-entry [data-score]'))document.querySelector('.phone-code-tools')?.classList.remove('is-active');});
  document.addEventListener('pointerdown',event=>{if(event.target.closest('[data-mobile-code]'))event.preventDefault();});
  document.addEventListener('click',event=>{
    const code=event.target.closest('[data-mobile-code]');
    if(!code)return;
    if(!mobileScoreTarget?.isConnected || mobileScoreTarget.disabled){showSaveToast('Select a learner’s score first.','info');return;}
    mobileScoreTarget.value=code.dataset.mobileCode; mobileScoreTarget.dispatchEvent(new Event('input',{bubbles:true})); mobileScoreTarget.focus();
  });
  app.addEventListener('keydown',event=>{
    if(event.key!=='Enter'||!event.target.matches('.phone-entry [data-score]'))return;
    event.preventDefault();const inputs=[...app.querySelectorAll('.phone-score-row:not([hidden]) [data-score]:not([disabled])')];
    const next=inputs[inputs.indexOf(event.target)+1];if(next){next.focus();next.select();}
    else document.querySelector('#saveChanges')?.focus();
  });
  window.addEventListener('cstr-back',async()=>{
    const nativeDialog=document.querySelector('dialog[open]');if(nativeDialog){nativeDialog.close();return;}
    const modal=[...document.querySelectorAll('.modal-backdrop')].at(-1);if(modal){modal.querySelector('[data-action="close-modal"],[data-action="cancel-logout"],[data-action="onboard-cancel"]')?.click();return;}
    const open=app.querySelector('details[open]');if(open){open.open=false;return;}
    if(currentView==='record'){currentView='chooser';render();return;}
    if(currentView==='chooser'){currentView='home';render();return;}
    if(confirm(pendingAutoSaveChanges?'Leave the app with unsaved changes? An encrypted device recovery copy will be kept. Save to cloud first if possible.':'Leave the app?')) {
      if(pendingAutoSaveChanges)persistLocalDraft(); await window.CSTRMobile?.checkpoint();window.CSTRMobile?.minimize?.();
    }
  });
  window.addEventListener('cstr-background',()=>{
    if(!isSignedIn())return;
    document.activeElement?.blur();if(pendingAutoSaveChanges)persistLocalDraft();void window.CSTRMobile?.checkpoint();
    if(pendingAutoSaveChanges && isDataLoaded && !isStale)void saveToFirebase({automatic:true});
  });
  window.addEventListener('cstr-resume',()=>{if(isSignedIn()&&window.CSTRRecoveryUnavailable)showSaveToast('Encrypted recovery is unavailable on this device. Save to cloud before leaving the app.','error');});
  window.addEventListener('cstr-before-update',event=>{
    if(pendingAutoSaveChanges || isSaving){event.preventDefault();showSaveToast('Save your changes or create an encrypted backup before updating.','info');}
  });
  if(window.CSTRMobile?.ready)window.CSTRMobile.ready.then(initApp);
  else {
  initApp();
  }
})();
