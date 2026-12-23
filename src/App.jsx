import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import dataset from "./data/learningDataset.json";

const STORAGE_KEY = "pyde_prep_progress_v1";
const THEME_KEY = "pyde_prep_theme_v1";
const SYNC_KEY = "cs_pop_quiz_sync_v1";

const DEFAULT_PROGRESS = {
  // questionId -> { attempts, correct, lastWrong, totalTimeMs }
  questions: {},
  // topicName -> boolean
  reviewedConcepts: {},
  // questionId -> boolean
  flagged: {},
  // [{ id, date, title, correct, total, pct, durationSec }]
  sessions: [],
};

function loadProgress() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PROGRESS;
    return { ...DEFAULT_PROGRESS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_PROGRESS;
  }
}

const DEFAULT_SYNC_URL = "https://script.google.com/macros/s/AKfycbwCpTq03xVPT6GQZkGmCwe_wV-i8FmPXsSeIEVIy4qnqSBesiIuTztO-unu_nf6f5ObUg/exec";

async function hashPassword(userId, password) {
  const normalized = `${userId.trim().toLowerCase()}:${password}`;
  const bytes = new TextEncoder().encode(normalized);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function loadSyncConfig() {
  const defaults = { url: DEFAULT_SYNC_URL, passHash: "", userId: "", lastSyncedAt: null };
  try {
    const raw = localStorage.getItem(SYNC_KEY);
    return raw ? { ...defaults, ...JSON.parse(raw) } : defaults;
  } catch {
    return defaults;
  }
}

function shuffle(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function getMasteryStatus(attempts, correct, hasRecentMistake) {
  if (attempts === 0) {
    return { label: "Not started", color: "var(--text-soft)", bg: "var(--surface-subtle)" };
  }
  const acc = (correct / attempts) * 100;
  if (acc >= 90 && attempts >= 10 && !hasRecentMistake) {
    return { label: "Strong", color: "var(--ok)", bg: "var(--ok-bg)" };
  }
  if (acc >= 85 && attempts >= 5) {
    return { label: "Familiar", color: "var(--ok)", bg: "var(--ok-bg)" };
  }
  if (acc >= 70 && attempts >= 5) {
    return { label: "Practicing", color: "var(--accent-text)", bg: "var(--accent-soft)" };
  }
  return { label: "Learning", color: "var(--warn)", bg: "var(--warn-bg)" };
}

export default function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem(THEME_KEY) || "light");
  const [tab, setTab] = useState("learn"); // "learn" | "quiz"
  const [progress, setProgress] = useState(loadProgress);

  // Sync state
  const [syncConfig, setSyncConfig] = useState(loadSyncConfig);
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [draftUrl, setDraftUrl] = useState(syncConfig.url);
  const [draftPassword, setDraftPassword] = useState("");
  const [draftUserId, setDraftUserId] = useState(syncConfig.userId || "");
  const [syncStatus, setSyncStatus] = useState("idle"); // "idle" | "syncing" | "ok" | "error"
  const [syncMessage, setSyncMessage] = useState("");
  const hasPulledOnMount = useRef(false);

  // Learn state
  const [levelFilter, setLevelFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [expandedSection, setExpandedSection] = useState(dataset.sections[0]?.id || null);
  const [activeConcept, setActiveConcept] = useState(null);

  // Quiz state
  const [quizSession, setQuizSession] = useState(null); // { title, questions, idx, selectedId, results: [], startTime, qStartTime, recorded }
  const [difficultyFilter, setDifficultyFilter] = useState("ALL");

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
  }, [progress]);

  useEffect(() => {
    localStorage.setItem(SYNC_KEY, JSON.stringify(syncConfig));
  }, [syncConfig]);

  const pushToSheet = useCallback(async (nextProgress, sessionEntry = null, cfg = syncConfig) => {
    if (!cfg.url || !cfg.userId || !cfg.passHash) return;
    setSyncStatus("syncing");
    setSyncMessage("");
    try {
      const res = await fetch(cfg.url, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "push",
          userId: cfg.userId,
          passHash: cfg.passHash,
          progress: nextProgress,
          session: sessionEntry,
        }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Sync failed");
      const nowIso = new Date().toISOString();
      setSyncConfig((prev) => ({ ...prev, lastSyncedAt: nowIso }));
      setSyncStatus("ok");
      setSyncMessage("Saved to Google Sheet");
    } catch (err) {
      setSyncStatus("error");
      setSyncMessage(err.message || "Could not reach Google Sheet");
    }
  }, [syncConfig]);

  const pullFromSheet = useCallback(async (cfg = syncConfig) => {
    if (!cfg.url || !cfg.userId || !cfg.passHash) return;
    setSyncStatus("syncing");
    setSyncMessage("");
    try {
      const res = await fetch(cfg.url, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "pull",
          userId: cfg.userId,
          passHash: cfg.passHash,
        }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Failed to load from sheet");
      if (data.progress) {
        setProgress({ ...DEFAULT_PROGRESS, ...data.progress });
      } else if (data.isNew) {
        await pushToSheet(progress, null, cfg);
        setSyncMessage("New profile created & synced");
        return;
      }
      const nowIso = new Date().toISOString();
      setSyncConfig((prev) => ({ ...prev, lastSyncedAt: nowIso }));
      setSyncStatus("ok");
      setSyncMessage(data.progress ? "Synced with your account" : "Connected");
    } catch (err) {
      setSyncStatus("error");
      setSyncMessage(err.message || "Could not reach Google Sheet");
    }
  }, [syncConfig, progress, pushToSheet]);

  useEffect(() => {
    if (!hasPulledOnMount.current && syncConfig.url && syncConfig.userId && syncConfig.passHash) {
      hasPulledOnMount.current = true;
      pullFromSheet(syncConfig);
    }
  }, [syncConfig, pullFromSheet]);

  const conceptsByTopic = useMemo(() => {
    const map = {};
    for (const c of dataset.concepts) {
      map[c.topic] = c;
    }
    return map;
  }, []);

  const questionsBySection = useMemo(() => {
    const map = {};
    for (const q of dataset.question_bank) {
      if (!map[q.section_id]) map[q.section_id] = [];
      map[q.section_id].push(q);
    }
    return map;
  }, []);

  const overallStats = useMemo(() => {
    let attempts = 0;
    let correct = 0;
    let incorrectCount = 0;
    for (const q of dataset.question_bank) {
      const stat = progress.questions[q.id];
      if (stat) {
        attempts += stat.attempts;
        correct += stat.correct;
        if (stat.lastWrong) incorrectCount += 1;
      }
    }
    const flaggedCount = Object.values(progress.flagged).filter(Boolean).length;
    const reviewedCount = Object.values(progress.reviewedConcepts).filter(Boolean).length;
    const acc = attempts > 0 ? Math.round((correct / attempts) * 100) : 0;
    return { attempts, correct, acc, incorrectCount, flaggedCount, reviewedCount };
  }, [progress]);

  const startQuiz = (questions, title) => {
    if (!questions.length) return;
    const now = Date.now();
    setTab("quiz");
    setQuizSession({
      title,
      questions: shuffle(questions),
      idx: 0,
      selectedId: null,
      results: [],
      startTime: now,
      qStartTime: now,
    });
  };

  const handleSelectOption = (optionId) => {
    if (!quizSession || quizSession.selectedId !== null) return;
    const currentQ = quizSession.questions[quizSession.idx];
    const isCorrect = currentQ.correct_option_ids.includes(optionId);
    const elapsed = Date.now() - quizSession.qStartTime;

    setProgress((prev) => {
      const existing = prev.questions[currentQ.id] || {
        attempts: 0,
        correct: 0,
        lastWrong: false,
        totalTimeMs: 0,
      };
      return {
        ...prev,
        questions: {
          ...prev.questions,
          [currentQ.id]: {
            attempts: existing.attempts + 1,
            correct: existing.correct + (isCorrect ? 1 : 0),
            lastWrong: !isCorrect,
            totalTimeMs: existing.totalTimeMs + elapsed,
          },
        },
      };
    });

    setQuizSession((prev) => ({
      ...prev,
      selectedId: optionId,
      results: [...prev.results, { question: currentQ, selectedId: optionId, isCorrect, elapsed }],
    }));
  };

  const handleNextQuestion = () => {
    if (!quizSession) return;
    const nextIdx = quizSession.idx + 1;
    const isFinished = nextIdx >= quizSession.questions.length;

    if (isFinished) {
      const total = quizSession.results.length;
      const correctCount = quizSession.results.filter((r) => r.isCorrect).length;
      const pct = total > 0 ? Math.round((correctCount / total) * 100) : 0;
      const durationSec = Math.max(1, Math.round((Date.now() - quizSession.startTime) / 1000));
      const sessionEntry = {
        id: `${Date.now()}`,
        date: new Date().toISOString(),
        title: quizSession.title,
        correct: correctCount,
        total,
        pct,
        durationSec,
      };

      setProgress((prev) => {
        const nextProgress = {
          ...prev,
          sessions: [sessionEntry, ...(prev.sessions || [])].slice(0, 50),
        };
        if (syncConfig.url && syncConfig.userId && syncConfig.passHash) {
          pushToSheet(nextProgress, sessionEntry);
        }
        return nextProgress;
      });
    }

    setQuizSession((prev) => ({
      ...prev,
      idx: nextIdx,
      selectedId: null,
      qStartTime: Date.now(),
    }));
  };

  const toggleFlag = (questionId) => {
    setProgress((prev) => ({
      ...prev,
      flagged: {
        ...prev.flagged,
        [questionId]: !prev.flagged[questionId],
      },
    }));
  };

  const toggleReviewed = (topic) => {
    setProgress((prev) => ({
      ...prev,
      reviewedConcepts: {
        ...prev.reviewedConcepts,
        [topic]: !prev.reviewedConcepts[topic],
      },
    }));
  };

  const resetProgress = () => {
    setProgress(DEFAULT_PROGRESS);
    if (syncConfig.url && syncConfig.userId && syncConfig.passHash) {
      pushToSheet(DEFAULT_PROGRESS);
    }
  };

  const handleSaveSync = async () => {
    const cleanUser = draftUserId.trim();
    if (!cleanUser) {
      setSyncStatus("error");
      setSyncMessage("Enter a username");
      return;
    }
    const nextHash = draftPassword
      ? await hashPassword(cleanUser, draftPassword)
      : cleanUser === syncConfig.userId
        ? syncConfig.passHash
        : "";
    if (!nextHash) {
      setSyncStatus("error");
      setSyncMessage("Enter a password");
      return;
    }
    const nextCfg = {
      ...syncConfig,
      url: draftUrl.trim() || DEFAULT_SYNC_URL,
      passHash: nextHash,
      userId: cleanUser,
    };
    setSyncConfig(nextCfg);
    setDraftPassword("");
    await pullFromSheet(nextCfg);
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(progress, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `cs-pop-quiz-progress-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const merged = { ...DEFAULT_PROGRESS, ...parsed };
        setProgress(merged);
        setSyncStatus("ok");
        setSyncMessage("Imported progress file");
      } catch {
        setSyncStatus("error");
        setSyncMessage("Invalid JSON file");
      }
    };
    reader.readAsText(file);
  };

  const filteredSections = useMemo(() => {
    const query = search.trim().toLowerCase();
    return dataset.sections
      .filter((s) => levelFilter === "ALL" || s.level === levelFilter)
      .map((s) => {
        const concepts = dataset.concepts.filter((c) => {
          if (c.section_id !== s.id) return false;
          if (!query) return true;
          return (
            c.topic.toLowerCase().includes(query) ||
            c.theory.toLowerCase().includes(query) ||
            c.key_points.some((k) => k.toLowerCase().includes(query))
          );
        });
        return { ...s, concepts };
      })
      .filter((s) => !query || s.concepts.length > 0);
  }, [levelFilter, search]);

  const getSectionStats = (sectionId) => {
    const qs = questionsBySection[sectionId] || [];
    let attempts = 0;
    let correct = 0;
    let hasRecentMistake = false;
    for (const q of qs) {
      const st = progress.questions[q.id];
      if (st) {
        attempts += st.attempts;
        correct += st.correct;
        if (st.lastWrong) hasRecentMistake = true;
      }
    }
    return {
      totalQuestions: qs.length,
      attempts,
      correct,
      acc: attempts > 0 ? Math.round((correct / attempts) * 100) : null,
      mastery: getMasteryStatus(attempts, correct, hasRecentMistake),
    };
  };

  const renderQuizView = () => {
    if (!quizSession) {
      const filteredPool = dataset.question_bank.filter(
        (q) => difficultyFilter === "ALL" || q.difficulty === difficultyFilter
      );
      const incorrectPool = dataset.question_bank.filter((q) => progress.questions[q.id]?.lastWrong);
      const flaggedPool = dataset.question_bank.filter((q) => progress.flagged[q.id]);

      return (
        <div>
          <div className="card" style={{ padding: 20, marginBottom: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
              <div>
                <h2 style={{ margin: "0 0 4px", fontSize: 19 }}>Practice Quiz</h2>
                <p style={{ margin: 0, fontSize: 14, color: "var(--text-muted)" }}>
                  One question at a time, shuffled. Explanations appear after each answer.
                </p>
              </div>
              <div className="pill-row">
                {["ALL", "easy", "medium", "hard"].map((d) => (
                  <button
                    key={d}
                    onClick={() => setDifficultyFilter(d)}
                    className={`pill ${difficultyFilter === d ? "active" : ""}`}
                    style={{ textTransform: "capitalize" }}
                  >
                    {d === "ALL" ? "All levels" : d}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              <button
                className="btn-primary"
                onClick={() =>
                  startQuiz(
                    shuffle(filteredPool).slice(0, dataset.learning_plan.suggested_quiz_size),
                    `Quick ${dataset.learning_plan.suggested_quiz_size}`
                  )
                }
              >
                Quick {dataset.learning_plan.suggested_quiz_size} Mix
              </button>
              <button
                className="btn-secondary"
                onClick={() => startQuiz(filteredPool, `Full Set (${filteredPool.length})`)}
              >
                All Filtered ({filteredPool.length})
              </button>
              <button
                className="btn-secondary"
                disabled={incorrectPool.length === 0}
                onClick={() => startQuiz(incorrectPool, "Review Mistakes")}
              >
                Mistakes ({incorrectPool.length})
              </button>
              <button
                className="btn-secondary"
                disabled={flaggedPool.length === 0}
                onClick={() => startQuiz(flaggedPool, "Flagged Questions")}
              >
                Flagged ({flaggedPool.length})
              </button>
            </div>
          </div>

          <h3 style={{ fontSize: 14, fontWeight: 600, color: "var(--text-muted)", margin: "20px 0 10px" }}>
            Quiz by Section
          </h3>
          {dataset.sections.map((s) => {
            const qs = (questionsBySection[s.id] || []).filter(
              (q) => difficultyFilter === "ALL" || q.difficulty === difficultyFilter
            );
            const st = getSectionStats(s.id);
            return (
              <div key={s.id} className="card" style={{ padding: "14px 18px", marginBottom: 10, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 2 }}>
                    <span className="level-badge">{s.level}</span>
                    <span style={{ fontWeight: 600, fontSize: 15 }}>{s.name}</span>
                  </div>
                  <div style={{ fontSize: 13, color: "var(--text-soft)" }}>
                    {qs.length} questions {st.acc !== null ? `· ${st.acc}% accuracy` : ""}
                  </div>
                </div>
                <button
                  className="btn-secondary"
                  style={{ minHeight: 38, padding: "0 14px", fontSize: 13 }}
                  disabled={qs.length === 0}
                  onClick={() => startQuiz(qs, s.name)}
                >
                  Start
                </button>
              </div>
            );
          })}
        </div>
      );
    }

    // Quiz Completed Screen
    if (quizSession.idx >= quizSession.questions.length) {
      const total = quizSession.results.length;
      const correctCount = quizSession.results.filter((r) => r.isCorrect).length;
      const pct = total > 0 ? Math.round((correctCount / total) * 100) : 0;
      const totalSec = Math.max(1, Math.round((Date.now() - quizSession.startTime) / 1000));
      const wrongQs = quizSession.results.filter((r) => !r.isCorrect).map((r) => r.question);

      return (
        <div className="card" style={{ padding: 24 }}>
          <div style={{ textAlign: "center", paddingBottom: 20, borderBottom: "1px solid var(--border)" }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-soft)", marginBottom: 6 }}>
              {quizSession.title}
            </div>
            <div style={{ fontSize: 40, fontWeight: 700, color: pct >= 70 ? "var(--ok)" : "var(--warn)", lineHeight: 1.1 }}>
              {pct}%
            </div>
            <div style={{ fontSize: 15, color: "var(--text-muted)", marginTop: 6 }}>
              {correctCount} of {total} correct · {totalSec}s
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, justifyContent: "center", marginTop: 20 }}>
            {wrongQs.length > 0 && (
              <button
                className="btn-primary"
                onClick={() => startQuiz(wrongQs, `Retry Mistakes (${wrongQs.length})`)}
              >
                Retry {wrongQs.length} Missed
              </button>
            )}
            <button
              className="btn-secondary"
              onClick={() => startQuiz(quizSession.questions, quizSession.title)}
            >
              Retry All
            </button>
            <button className="btn-secondary" onClick={() => setQuizSession(null)}>
              All Quizzes
            </button>
          </div>
        </div>
      );
    }

    // Active Question
    const q = quizSession.questions[quizSession.idx];
    const hasSubmitted = quizSession.selectedId !== null;
    const isFlagged = !!progress.flagged[q.id];
    const pctDone = ((quizSession.idx + (hasSubmitted ? 1 : 0)) / quizSession.questions.length) * 100;
    const relatedConcept = conceptsByTopic[q.topic];

    return (
      <div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10, gap: 8 }}>
          <button
            className="btn-secondary"
            style={{ minHeight: 34, padding: "0 12px", fontSize: 13 }}
            onClick={() => setQuizSession(null)}
          >
            ← Exit
          </button>
          <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-muted)" }}>
            {quizSession.idx + 1} / {quizSession.questions.length}
          </div>
          <button
            className="btn-secondary"
            style={{
              minHeight: 34,
              padding: "0 12px",
              fontSize: 13,
              borderColor: isFlagged ? "var(--warn)" : "var(--border)",
              color: isFlagged ? "var(--warn)" : "var(--text-muted)",
            }}
            onClick={() => toggleFlag(q.id)}
          >
            {isFlagged ? "★ Flagged" : "☆ Flag"}
          </button>
        </div>

        <div className="progress-track" style={{ marginBottom: 16 }}>
          <div className="progress-fill" style={{ width: `${pctDone}%` }} />
        </div>

        <div className="card" style={{ padding: 20 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
            <span className="level-badge">{q.topic}</span>
            <span className="level-badge" style={{ textTransform: "capitalize" }}>{q.difficulty}</span>
          </div>

          <h2 style={{ fontSize: 18, fontWeight: 600, lineHeight: 1.5, margin: "0 0 18px", whiteSpace: "pre-wrap" }}>
            {q.prompt}
          </h2>

          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {q.options.map((opt) => {
              const isSelected = quizSession.selectedId === opt.id;
              const isCorrectOpt = q.correct_option_ids.includes(opt.id);

              let borderColor = "var(--border)";
              let bg = "var(--surface)";
              let keyBg = "transparent";
              let keyColor = "var(--text-muted)";

              if (hasSubmitted) {
                if (isCorrectOpt) {
                  borderColor = "var(--ok)";
                  bg = "var(--ok-bg)";
                  keyBg = "var(--ok)";
                  keyColor = "#ffffff";
                } else if (isSelected) {
                  borderColor = "var(--err)";
                  bg = "var(--err-bg)";
                  keyBg = "var(--err)";
                  keyColor = "#ffffff";
                }
              }

              return (
                <button
                  key={opt.id}
                  disabled={hasSubmitted}
                  onClick={() => handleSelectOption(opt.id)}
                  className="option-btn"
                  style={{ borderColor, background: bg }}
                >
                  <span className="option-key" style={{ background: keyBg, color: keyColor, borderColor }}>
                    {opt.id}
                  </span>
                  <span>{opt.text}</span>
                </button>
              );
            })}
          </div>

          {hasSubmitted && (
            <div style={{ marginTop: 18, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: quizSession.results[quizSession.results.length - 1]?.isCorrect ? "var(--ok)" : "var(--err)", marginBottom: 4 }}>
                {quizSession.results[quizSession.results.length - 1]?.isCorrect ? "Correct" : `Incorrect — Answer: ${q.correct_option_ids.join(", ")}`}
              </div>
              <p style={{ margin: "0 0 14px", fontSize: 14, color: "var(--text-muted)" }}>
                {q.explanation}
              </p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 10, justifyContent: "space-between", alignItems: "center" }}>
                {relatedConcept ? (
                  <button
                    className="btn-secondary"
                    style={{ minHeight: 38, padding: "0 12px", fontSize: 13 }}
                    onClick={() => {
                      setActiveConcept(relatedConcept);
                      setTab("learn");
                    }}
                  >
                    Read Concept
                  </button>
                ) : (
                  <span />
                )}
                <button className="btn-primary" onClick={handleNextQuestion}>
                  {quizSession.idx === quizSession.questions.length - 1 ? "See Results" : "Next Question →"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderLearnView = () => {
    if (activeConcept) {
      const topicQuestions = dataset.question_bank.filter((q) => q.topic === activeConcept.topic);
      const isReviewed = !!progress.reviewedConcepts[activeConcept.topic];
      const section = dataset.sections.find((s) => s.id === activeConcept.section_id);

      return (
        <div>
          <button
            className="btn-secondary"
            style={{ minHeight: 36, padding: "0 12px", fontSize: 13, marginBottom: 14 }}
            onClick={() => setActiveConcept(null)}
          >
            ← Back to Syllabus
          </button>

          <div className="card" style={{ padding: 22 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
              <span className="level-badge">{activeConcept.level}</span>
              {section && <span style={{ fontSize: 13, color: "var(--text-soft)" }}>{section.name}</span>}
            </div>

            <h1 style={{ fontSize: 22, margin: "0 0 16px", lineHeight: 1.3 }}>{activeConcept.topic}</h1>

            <section style={{ marginBottom: 18 }}>
              <h3 style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--text-soft)", margin: "0 0 6px" }}>
                Concept Summary
              </h3>
              <p style={{ margin: 0, fontSize: 16 }}>{activeConcept.theory}</p>
            </section>

            <section style={{ marginBottom: 18 }}>
              <h3 style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--text-soft)", margin: "0 0 6px" }}>
                Key Points
              </h3>
              <ul style={{ margin: 0, paddingLeft: 20 }}>
                {activeConcept.key_points.map((pt, i) => (
                  <li key={i} style={{ marginBottom: 4 }}>{pt}</li>
                ))}
              </ul>
            </section>

            <section style={{ padding: 14, borderRadius: 10, background: "var(--warn-bg)", marginBottom: 20 }}>
              <h3 style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--warn)", margin: "0 0 4px" }}>
                Common Pitfalls
              </h3>
              <ul style={{ margin: 0, paddingLeft: 20, fontSize: 14 }}>
                {activeConcept.common_pitfalls.map((pit, i) => (
                  <li key={i}>{pit}</li>
                ))}
              </ul>
            </section>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              {topicQuestions.length > 0 && (
                <button
                  className="btn-primary"
                  onClick={() => startQuiz(topicQuestions, activeConcept.topic)}
                >
                  Quiz this topic ({topicQuestions.length})
                </button>
              )}
              <button
                className="btn-secondary"
                onClick={() => toggleReviewed(activeConcept.topic)}
              >
                {isReviewed ? "✓ Reviewed" : "Mark as Reviewed"}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div>
        <input
          type="search"
          className="search-input"
          placeholder="Search topics, concepts, or keywords..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <div className="controls-row">
          <div className="pill-row">
            {["ALL", "L1", "R1", "L2", "L3"].map((lvl) => (
              <button
                key={lvl}
                className={`pill ${levelFilter === lvl ? "active" : ""}`}
                onClick={() => setLevelFilter(lvl)}
              >
                {lvl === "ALL" ? "All Levels" : lvl}
              </button>
            ))}
          </div>
          <button
            className="btn-primary"
            style={{ minHeight: 38, padding: "0 14px", fontSize: 13 }}
            onClick={() =>
              startQuiz(
                shuffle(dataset.question_bank).slice(0, dataset.learning_plan.suggested_quiz_size),
                `Quick ${dataset.learning_plan.suggested_quiz_size}`
              )
            }
          >
            Quick {dataset.learning_plan.suggested_quiz_size} Quiz →
          </button>
        </div>

        {filteredSections.map((section) => {
          const isExpanded = search.trim() !== "" || expandedSection === section.id;
          const st = getSectionStats(section.id);

          return (
            <div key={section.id} className="card section-card">
              <button
                className="section-header"
                onClick={() => setExpandedSection(isExpanded && !search.trim() ? null : section.id)}
              >
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span className="level-badge">{section.level}</span>
                    <span style={{ fontWeight: 700, fontSize: 16 }}>{section.name}</span>
                  </div>
                  <div style={{ fontSize: 13, color: "var(--text-soft)", marginTop: 3 }}>
                    {section.concepts.length} concepts · {st.totalQuestions} questions
                    {st.acc !== null ? ` · ${st.acc}% accuracy` : ""}
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                  <span className="mastery-badge" style={{ color: st.mastery.color, background: st.mastery.bg }}>
                    {st.mastery.label}
                  </span>
                  <span style={{ color: "var(--text-soft)", fontSize: 12 }}>{isExpanded ? "▲" : "▼"}</span>
                </div>
              </button>

              {isExpanded && (
                <div className="topic-list">
                  {section.concepts.map((concept) => {
                    const isRev = !!progress.reviewedConcepts[concept.topic];
                    const qCount = dataset.question_bank.filter((q) => q.topic === concept.topic).length;
                    return (
                      <button
                        key={concept.id}
                        className="topic-row"
                        onClick={() => setActiveConcept(concept)}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          <span style={{ color: isRev ? "var(--ok)" : "var(--text-soft)", fontSize: 14 }}>
                            {isRev ? "✓" : "○"}
                          </span>
                          <span style={{ fontSize: 15, fontWeight: 500 }}>{concept.topic}</span>
                        </div>
                        <span style={{ fontSize: 12, color: "var(--text-soft)", flexShrink: 0 }}>
                          {qCount > 0 ? `${qCount} Q` : "Read"} →
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <button
            className="brand"
            onClick={() => {
              setTab("learn");
              setActiveConcept(null);
              setQuizSession(null);
            }}
          >
            <span className="brand-mark">CS</span>
            <span>
              <div className="brand-title">CS Pop Quiz</div>
              <div className="brand-sub">Learn & Quiz · {dataset.question_bank.length} Qs</div>
            </span>
          </button>

          <div className="nav-group">
            <button
              className={`nav-tab ${tab === "learn" ? "active" : ""}`}
              onClick={() => {
                setTab("learn");
                setQuizSession(null);
              }}
            >
              Learn
            </button>
            <button
              className={`nav-tab ${tab === "quiz" ? "active" : ""}`}
              onClick={() => setTab("quiz")}
            >
              Quiz
            </button>
            <button
              className="icon-btn"
              title="Sync & History"
              aria-label="Sync and History"
              onClick={() => {
                setDraftUrl(syncConfig.url);
                setDraftPassword("");
                setDraftUserId(syncConfig.userId || "");
                setSyncMessage("");
                setShowSyncModal(true);
              }}
              style={{
                borderColor: syncConfig.url && syncConfig.userId && syncConfig.passHash ? "var(--accent)" : "var(--border)",
                color: syncConfig.url && syncConfig.userId && syncConfig.passHash ? "var(--accent-text)" : "var(--text-muted)",
              }}
            >
              ⇄
            </button>
            <button
              className="icon-btn"
              title="Toggle light/dark theme"
              aria-label="Toggle light/dark theme"
              onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
            >
              {theme === "light" ? "☾" : "☀"}
            </button>
          </div>
        </div>
      </header>

      <main className="container">
        {!quizSession && !activeConcept && (
          <div className="stats-strip">
            <div className="stat-box">
              <div className="stat-value">
                {overallStats.reviewedCount}/{dataset.concepts.length}
              </div>
              <div className="stat-label">Concepts</div>
            </div>
            <div className="stat-box">
              <div className="stat-value">{overallStats.attempts}</div>
              <div className="stat-label">Attempts</div>
            </div>
            <div className="stat-box">
              <div className="stat-value" style={{ color: overallStats.attempts ? "var(--accent-text)" : "var(--text)" }}>
                {overallStats.attempts ? `${overallStats.acc}%` : "—"}
              </div>
              <div className="stat-label">Accuracy</div>
            </div>
          </div>
        )}

        {tab === "learn" ? renderLearnView() : renderQuizView()}

        {!quizSession && !activeConcept && overallStats.attempts > 0 && (
          <div style={{ marginTop: 24, textAlign: "center" }}>
            <button
              onClick={resetProgress}
              style={{
                background: "none",
                border: "none",
                color: "var(--text-soft)",
                fontSize: 12,
                cursor: "pointer",
                textDecoration: "underline",
              }}
            >
              Reset saved progress
            </button>
          </div>
        )}
      </main>

      {showSyncModal && (
        <div className="modal-backdrop" onClick={() => setShowSyncModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <h2 style={{ margin: 0, fontSize: 18 }}>Google Sheets Sync & History</h2>
              <button
                className="icon-btn"
                style={{ minWidth: 32, minHeight: 32 }}
                onClick={() => setShowSyncModal(false)}
              >
                ✕
              </button>
            </div>

            <label className="field-label">Username</label>
            <input
              type="text"
              className="field-input"
              placeholder="Choose or enter a username"
              value={draftUserId}
              onChange={(e) => setDraftUserId(e.target.value)}
            />

            <label className="field-label">Password</label>
            <input
              type="password"
              className="field-input"
              placeholder="Choose or enter your password"
              value={draftPassword}
              onChange={(e) => setDraftPassword(e.target.value)}
            />

            <details style={{ marginBottom: 12 }}>
              <summary style={{ fontSize: 12, color: "var(--text-soft)", cursor: "pointer", userSelect: "none" }}>
                Advanced (custom Sheet URL)
              </summary>
              <div style={{ paddingTop: 10 }}>
                <label className="field-label">Apps Script Web App URL</label>
                <input
                  type="url"
                  className="field-input"
                  placeholder="https://script.google.com/macros/s/.../exec"
                  value={draftUrl}
                  onChange={(e) => setDraftUrl(e.target.value)}
                />
              </div>
            </details>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
              <button
                className="btn-primary"
                style={{ minHeight: 38, padding: "0 14px", fontSize: 13 }}
                disabled={syncStatus === "syncing"}
                onClick={handleSaveSync}
              >
                {syncStatus === "syncing" ? "Syncing..." : "Sign In & Sync"}
              </button>
              {syncConfig.url && syncConfig.userId && syncConfig.passHash && (
                <button
                  className="btn-secondary"
                  style={{ minHeight: 38, padding: "0 14px", fontSize: 13 }}
                  disabled={syncStatus === "syncing"}
                  onClick={() => pushToSheet(progress)}
                >
                  Push Local Now
                </button>
              )}
            </div>

            {syncMessage && (
              <div
                style={{
                  fontSize: 13,
                  padding: "8px 12px",
                  borderRadius: 8,
                  marginBottom: 14,
                  background: syncStatus === "error" ? "var(--err-bg)" : "var(--ok-bg)",
                  color: syncStatus === "error" ? "var(--err)" : "var(--ok)",
                }}
              >
                {syncMessage}
              </div>
            )}

            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 14, marginTop: 6 }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Recent Quiz Sessions</div>
              {(progress.sessions || []).length === 0 ? (
                <div style={{ fontSize: 13, color: "var(--text-soft)" }}>No completed quizzes yet.</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 160, overflowY: "auto" }}>
                  {(progress.sessions || []).slice(0, 10).map((s) => (
                    <div
                      key={s.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        fontSize: 13,
                        padding: "6px 10px",
                        borderRadius: 8,
                        background: "var(--surface-subtle)",
                      }}
                    >
                      <span>{s.title}</span>
                      <span style={{ fontWeight: 600 }}>
                        {s.correct}/{s.total} ({s.pct}%)
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 14, marginTop: 14, display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                className="btn-secondary"
                style={{ minHeight: 34, padding: "0 12px", fontSize: 12 }}
                onClick={handleExportJson}
              >
                Export JSON
              </button>
              <label
                className="btn-secondary"
                style={{ minHeight: 34, padding: "0 12px", fontSize: 12, cursor: "pointer" }}
              >
                Import JSON
                <input type="file" accept="application/json" onChange={handleImportJson} style={{ display: "none" }} />
              </label>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
