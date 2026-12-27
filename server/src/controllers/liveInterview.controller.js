import { closeVoiceRelay } from "../services/voiceRelay.js";
import { voiceGrant } from "./voice.controller.js";
import { charge } from "../services/balance.js";
import { normalizeHistory, historySummary } from "../services/history.js";
/**
 * liveInterview.controller.js
 *
 * Controllers for the AI-powered live interview flow:
 *
 *   POST /api/interview/upload-resume       → extract text from PDF
 *   POST /api/interview/start               → spin up a LangChain session, get Q1
 *   POST /api/interview/prepare/start       → start standalone topic-prep session
 *   POST /api/interview/answer              → submit an answer, get next question
 *   POST /api/interview/end                 → finish & generate structured feedback
 *   GET  /api/interview/live                → list all live interviews for user
 *   GET  /api/interview/live/:id            → get one live interview
 *   POST /api/interview/tts                 → Sarvam AI text-to-speech proxy
 */

import mongoose from "mongoose";
import { resumeSource } from "../services/resume.js";
import Target from "../models/target.model.js";
import LiveInterview from "../models/liveInterview.model.js";
import User from "../models/user.model.js";
import {
  initInterview,
  initPrepareInterview,
  sendAnswer,
  recoverChain,
  cleanupChain,
  generateFeedback,
  analyzeQuestion,
} from "../services/interviewService.js";
import { resolveCompanyInterviewPrompt } from "../configs/companyInterviewPrompts.js";
import { CONFIG, parsePagination } from "../configs/app.config.js";
import {
  cacheGet,
  cacheSet,
  cacheDelPattern,
  CACHE_KEYS,
  CACHE_TTL,
  invalidateUserCache,
} from "../services/redis.service.js";
import crypto from "crypto";

function parseStoredFeedback(feedbackValue) {
  if (!feedbackValue) return null;
  if (typeof feedbackValue === "object") return feedbackValue;
  try {
    return JSON.parse(feedbackValue);
  } catch {
    return null;
  }
}

function isInterviewExpired(interview) {
  if (!interview?.createdAt) return false;
  const startedAt = new Date(interview.createdAt).getTime();
  if (!Number.isFinite(startedAt)) return false;
  return Date.now() - startedAt >= CONFIG.interview.DURATION_MS;
}

async function completeInterview(interview, { skipFeedback = false } = {}) {
  let feedback = null;
  let overallScore = null;

  if (!skipFeedback) {
    const answeredTurns = (interview.conversation || []).filter((turn) =>
      Boolean(turn?.answer?.trim()),
    );

    if (answeredTurns.length === 0) {
      feedback = {
        technicalScore: 0,
        communicationScore: 0,
        strengths: ["No user response captured."],
        weaknesses: [
          "Interview ended without any spoken or typed user answer.",
        ],
        improvements: [
          "Provide at least one voice or text answer to generate meaningful analysis.",
        ],
        questionBreakdown: [],
        insufficientData: true,
        answeredCount: 0,
        requiredCount: CONFIG.interview.MIN_ANSWERS_FOR_ANALYSIS,
      };
    } else if (answeredTurns.length < CONFIG.interview.MIN_ANSWERS_FOR_ANALYSIS) {
      // Not enough answers for a meaningful score analysis
      feedback = {
        technicalScore: 0,
        communicationScore: 0,
        strengths: [],
        weaknesses: [],
        improvements: [
          `Answer at least ${CONFIG.interview.MIN_ANSWERS_FOR_ANALYSIS} questions to unlock your performance score and detailed analysis.`,
        ],
        questionBreakdown: [],
        insufficientData: true,
        answeredCount: answeredTurns.length,
        requiredCount: CONFIG.interview.MIN_ANSWERS_FOR_ANALYSIS,
      };
    } else {
      // Check cache for feedback based on conversation hash
      const conversationHash = crypto
        .createHash("sha256")
        .update(JSON.stringify(interview.conversation))
        .digest("hex")
        .slice(0, 32);
      const feedbackCacheKey = CACHE_KEYS.aiFeedback(interview.user, conversationHash);

      feedback = await cacheGet(feedbackCacheKey);

      if (!feedback) {
        feedback = await generateFeedback(interview.conversation || []);
        await cacheSet(feedbackCacheKey, feedback, CACHE_TTL.AI_FEEDBACK);
      }

      overallScore = Math.round(
        feedback.technicalScore * 6 + feedback.communicationScore * 4,
      );
    }
  }

  interview.feedback = feedback ? JSON.stringify(feedback) : "";
  interview.score = overallScore;
  interview.checkpoint = undefined;
  interview.completedAt = new Date();
  interview.status = "completed";
  await interview.save();

  // A completed grade is durable even if updating the optional checklist fails.
  if (interview.target && interview.targetTask && Number.isFinite(overallScore)) {
    try {
      await Target.updateOne(
        { user: interview.user, _id: interview.target, "tasks._id": interview.targetTask },
        { $set: { "tasks.$.done": true } },
      );
    } catch (error) {
      console.warn("Practice progress update failed", error.name);
    }
  }
  closeVoiceRelay(interview._id);
  cleanupChain(interview._id.toString());
  return { feedback, score: overallScore };
}

// ── 1. Upload & parse resume ──────────────────────────────────────────────────

/**
 * POST /api/interview/upload-resume
 * Field name: "resume" (PDF, max 3 MB via existing file.middleware.js).
 * Returns the extracted plain text — caller stores it locally.
 */
export async function uploadResumeController(req, res) {
  try {
    if (!req.file) {
      return res.status(400).json({
        message: 'No file uploaded. Send a PDF under the "resume" field.',
      });
    }
    if (req.file.mimetype !== "application/pdf") {
      return res.status(400).json({ message: "Only PDF files are accepted." });
    }

    const resumeText = await resumeSource(req, res);
    if (!resumeText) return;

    return res.status(200).json({ resumeText });
  } catch (error) {
    console.error("Upload resume error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
}

// ── 2. Start interview ────────────────────────────────────────────────────────

/**
 * POST /api/interview/start
 * Body: { role, jobDescription, resumeText }
 *
 * Creates a LiveInterview document, launches the LangChain chain, and returns
 * the first AI question. No session required.
 */
export async function startInterviewController(req, res) {
  try {
    const {
      resumeText = "",
      difficulty = "medium",
    } = req.body;
    const target = req.practiceTarget;
    const { role, jobDescription } = target || req.body;
    const companyProfile = target
      ? { type: "custom", name: target.company || "Target job", title: target.role }
      : req.body.companyProfile || { type: "preset", key: "general" };

    if (!role?.trim())
      return res.status(400).json({ message: "role is required." });
    if (!jobDescription?.trim())
      return res.status(400).json({ message: "jobDescription is required." });
    if (!resumeText?.trim())
      return res.status(400).json({ message: "resumeText is required." });

    const resolvedCompanyProfile =
      resolveCompanyInterviewPrompt(companyProfile);

    const user = await User.findById(req.user.id);
    if (!user || user.tokens < CONFIG.tokens.LIVE_INTERVIEW) {
      return res
        .status(402)
        .json({ message: "Insufficient tokens to start a live interview." });
    }

    // Mongoose assigns the chain ID before the first save.
    const interview = new LiveInterview({
      user: req.user.id,
      mode: "job",
      target: target?._id,
      resumeText: resumeText.trim().slice(0, CONFIG.limits.RESUME_TEXT_MAX),
      role: role.trim().slice(0, CONFIG.limits.ROLE_MAX_LENGTH),
      jobDescription: jobDescription.trim().slice(0, CONFIG.limits.JOB_DESCRIPTION_MAX),
      companyKey: resolvedCompanyProfile.companyKey,
      companyName: resolvedCompanyProfile.companyName,
      companyWebsite: resolvedCompanyProfile.companyWebsite,
      companyPromptTitle: resolvedCompanyProfile.promptTitle,
      companyPromptDescription: resolvedCompanyProfile.promptText,
      difficulty: CONFIG.interview.DIFFICULTIES.includes(difficulty)
        ? difficulty
        : CONFIG.interview.DEFAULT_DIFFICULTY,
      conversation: [],
    });

    // Kick off LangChain and get the first question
    const firstQuestion = await initInterview(
      interview._id,
      interview.resumeText,
      interview.role,
      interview.jobDescription,
      interview.difficulty,
      {
        type: interview.companyKey === "custom" ? "custom" : "preset",
        key: interview.companyKey,
        name: interview.companyName,
        website: interview.companyWebsite,
        title: interview.companyPromptTitle,
        description: interview.companyPromptDescription,
      },
    );

    // Persist the first question to the conversation array
    let voiceToken;
    if (req.body.voice === true) {
      try {
        voiceToken = await voiceGrant(req.body.relay === true ? {
          id: interview._id, expires: Date.now() + CONFIG.interview.DURATION_MS,
        } : null);
      } catch {
        cleanupChain(String(interview._id));
        return res.status(503).json({ message: "Voice unavailable. No tokens charged." });
      }
      res.set("Cache-Control", "no-store");
    }
    interview.conversation.push({ question: firstQuestion, answer: "" });
    await interview.save();

    // Deduct tokens
    if (!await charge(user, CONFIG.tokens.LIVE_INTERVIEW, interview)) {
      closeVoiceRelay(interview._id);
      cleanupChain(String(interview._id));
      return res.status(402).json({ message: "Insufficient tokens." });
    }

    // Invalidate caches
    await cacheDelPattern(`interviews:list:${req.user.id}:*`);
    await invalidateUserCache(req.user.id);

    return res.status(201).json({
      interviewId: interview._id,
      question: firstQuestion,
      voiceToken,
      startedAt: interview.createdAt,
      endsAt: new Date(
        new Date(interview.createdAt).getTime() + CONFIG.interview.DURATION_MS,
      ),
      durationSeconds: CONFIG.interview.DURATION_MS / 1000,
      tokensLeft: user.tokens,
    });
  } catch (error) {
    console.error("Start interview error:", error);
    return res
      .status(500)
      .json({ message: error?.message || "Internal server error" });
  }
}

// ── 2b. Start prepare-mode interview ─────────────────────────────────────────

/**
 * POST /api/interview/prepare/start
 * Body: { subject, topic, resumeText? }
 *
 * Creates a standalone (no session) LiveInterview in prepare mode, launches
 * the topic-locked LangChain chain, and returns the first question.
 */
export async function startPrepareController(req, res) {
  try {
    const { subject, topic, resumeText = "", difficulty = "medium" } = req.body;

    if (!subject?.trim())
      return res.status(400).json({ message: "subject is required." });
    if (!topic?.trim())
      return res.status(400).json({ message: "topic is required." });

    const user = await User.findById(req.user.id);
    if (!user || user.tokens < CONFIG.tokens.PREPARE_INTERVIEW) {
      return res
        .status(402)
        .json({ message: "Insufficient tokens for prepare mode." });
    }

    const interview = new LiveInterview({
      user: req.user.id,
      mode: "prepare",
      target: req.practiceTarget?._id,
      targetTask: req.practiceTask?._id,
      practiceExercise: req.practiceTask?.exercise,
      subject: subject.trim().slice(0, CONFIG.limits.SUBJECT_MAX_LENGTH),
      topic: topic.trim().slice(0, CONFIG.limits.TOPIC_MAX_LENGTH),
      resumeText: resumeText.trim().slice(0, CONFIG.limits.RESUME_TEXT_MAX),
      difficulty: CONFIG.interview.DIFFICULTIES.includes(difficulty)
        ? difficulty
        : CONFIG.interview.DEFAULT_DIFFICULTY,
      conversation: [],
    });

    const firstQuestion = await initPrepareInterview(
      interview._id,
      interview.subject,
      interview.topic,
      interview.resumeText,
      interview.difficulty,
      interview.practiceExercise,
    );

    let voiceToken;
    if (req.body.voice === true) {
      try {
        voiceToken = await voiceGrant(req.body.relay === true ? {
          id: interview._id, expires: Date.now() + CONFIG.interview.DURATION_MS,
        } : null);
      } catch {
        cleanupChain(String(interview._id));
        return res.status(503).json({ message: "Voice unavailable. No tokens charged." });
      }
      res.set("Cache-Control", "no-store");
    }
    interview.conversation.push({ question: firstQuestion, answer: "" });
    await interview.save();

    if (!await charge(user, CONFIG.tokens.PREPARE_INTERVIEW, interview)) {
      closeVoiceRelay(interview._id);
      cleanupChain(String(interview._id));
      return res.status(402).json({ message: "Insufficient tokens." });
    }

    // Invalidate caches
    await cacheDelPattern(`interviews:list:${req.user.id}:*`);
    await invalidateUserCache(req.user.id);

    return res.status(201).json({
      interviewId: interview._id,
      question: firstQuestion,
      voiceToken,
      startedAt: interview.createdAt,
      endsAt: new Date(
        new Date(interview.createdAt).getTime() + CONFIG.interview.DURATION_MS,
      ),
      durationSeconds: CONFIG.interview.DURATION_MS / 1000,
      tokensLeft: user.tokens,
    });
  } catch (error) {
    console.error("Start prepare interview error:", error);
    return res
      .status(500)
      .json({ message: error?.message || "Internal server error" });
  }
}

// ── 3. Submit answer, receive next question ───────────────────────────────────

/**
 * POST /api/interview/answer
 * Body: { interviewId, userAnswer }
 *
 * Saves the user's answer against the last open conversation turn, invokes the
 * LangChain chain, appends the new AI question, and returns it.
 */
export async function answerInterviewController(req, res) {
  try {
    const { interviewId, userAnswer } = req.body;

    if (!interviewId)
      return res.status(400).json({ message: "interviewId is required." });
    if (!mongoose.Types.ObjectId.isValid(interviewId))
      return res.status(400).json({ message: "Invalid interviewId." });
    if (!userAnswer?.trim())
      return res.status(400).json({ message: "userAnswer is required." });

    const interview = await LiveInterview.findOne({
      _id: interviewId,
      user: req.user.id,
    });
    if (!interview)
      return res.status(404).json({ message: "Interview not found." });
    if (interview.status === "completed")
      return res
        .status(400)
        .json({ message: "This interview has already ended." });

    if (isInterviewExpired(interview)) {
      const trimmedAnswer = userAnswer.trim();
      const lastIdx = interview.conversation.length - 1;
      if (
        trimmedAnswer &&
        lastIdx >= 0 &&
        !interview.conversation[lastIdx]?.answer?.trim()
      ) {
        interview.conversation[lastIdx].answer = trimmedAnswer;
      }

      const completed = await completeInterview(interview);

      // Invalidate single interview cache
      await cacheDelPattern(`interviews:list:${req.user.id}:*`);

      return res.status(200).json({
        interviewEnded: true,
        timedOut: true,
        message:
          "Interview time limit reached. The interview was ended automatically.",
        ...completed,
      });
    }

    // Recover chain from DB if the server restarted and map was cleared
    try {
      await recoverChain(interview);
    } catch (_) {
      // Already in memory — ignore
    }

    // Write the answer to the last open turn
    const lastIdx = interview.conversation.length - 1;
    interview.conversation[lastIdx].answer = userAnswer.trim();

    // Get the AI's next question
    const nextQuestion = await sendAnswer(
      interview._id.toString(),
      userAnswer.trim(),
    );

    // Append the new question turn
    interview.conversation.push({ question: nextQuestion, answer: "" });
    await interview.save();

    return res.status(200).json({ question: nextQuestion });
  } catch (error) {
    console.error("Answer interview error:", error);
    return res
      .status(500)
      .json({ message: error?.message || "Internal server error" });
  }
}

// ── 4. End interview & generate feedback ─────────────────────────────────────

/**
 * POST /api/interview/end
 * Body: { interviewId }
 *
 * Generates structured feedback from the full conversation, persists it and
 * marks the interview as completed.
 */
export async function checkpointController(req, res) {
  const { interviewId, revision, turns } = req.body;
  if (!mongoose.isObjectIdOrHexString(interviewId) || !Number.isSafeInteger(revision) ||
      revision < 1 || !Array.isArray(turns) || !turns.length || turns.length > 2000 ||
      !turns.every(t => ["user", "agent"].includes(t?.role) && typeof t.text === "string")) {
    return res.sendStatus(400);
  }
  await LiveInterview.updateOne({
    _id: interviewId, user: req.user.id, status: "active",
    $or: [{ "checkpoint.revision": { $exists: false } }, { "checkpoint.revision": { $lt: revision } }],
  }, { $set: { checkpoint: { revision, turns } } }, { timestamps: false });
  res.sendStatus(204);
}

export async function endInterviewController(req, res) {
  try {
    const { interviewId, skipFeedback = false } = req.body;

    if (!interviewId)
      return res.status(400).json({ message: "interviewId is required." });
    if (!mongoose.Types.ObjectId.isValid(interviewId))
      return res.status(400).json({ message: "Invalid interviewId." });

    const interview = await LiveInterview.findOne({
      _id: interviewId,
      user: req.user.id,
    });
    if (!interview)
      return res.status(404).json({ message: "Interview not found." });
    if (interview.status === "completed") {
      return res.status(200).json({
        feedback: parseStoredFeedback(interview.feedback),
        score: normalizeHistory(interview.toObject()).score,
      });
    }

    const conversationTurns = req.body.conversationTurns?.length
      ? req.body.conversationTurns : interview.checkpoint?.turns;
    // In interactive mode, client may send transcript turns at end.
    // Persist full conversation if it contains agent/user turns.
    if (Array.isArray(conversationTurns) && conversationTurns.length > 0) {
      const hasRoles = conversationTurns.some(t => t.role === 'agent' || t.role === 'user');
      
      if (hasRoles) {
        const parsedConversation = [];
        let currentQuestion = interview.conversation?.[0]?.question || "Interview started";
        let currentAnswer = "";
        let agentSpoke = false;
        
        for (const turn of conversationTurns) {
          if (turn.role === "agent") {
            if (agentSpoke && currentAnswer) {
              parsedConversation.push({ question: currentQuestion, answer: currentAnswer });
              currentQuestion = turn.text;
              currentAnswer = "";
            } else if (agentSpoke && !currentAnswer) {
              currentQuestion += " " + turn.text;
            } else if (!agentSpoke) {
              if (currentAnswer) {
                parsedConversation.push({ question: currentQuestion, answer: currentAnswer });
                currentAnswer = "";
              }
              currentQuestion = turn.text;
            }
            agentSpoke = true;
          } else if (turn.role === "user") {
            if (currentAnswer) {
              currentAnswer += " " + turn.text;
            } else {
              currentAnswer = turn.text;
            }
          }
        }
        if (currentQuestion || currentAnswer) {
          parsedConversation.push({ question: currentQuestion, answer: currentAnswer });
        }
        
        if (parsedConversation.length > 0) {
          interview.conversation = parsedConversation;
        }
      } else {
        // Fallback for older clients sending only user answers
        const userAnswers = extractUserOnlyAnswers(conversationTurns);
        const normalizedConversation = applyUserAnswersToConversation(
          interview.conversation || [],
          userAnswers,
        );
        if (normalizedConversation.length > 0) {
          interview.conversation = normalizedConversation;
        }
      }
    }

    const completed = await completeInterview(interview, { skipFeedback });

    // Invalidate caches
    await cacheDelPattern(`interviews:list:${req.user.id}:*`);

    return res.status(200).json(completed);
  } catch (error) {
    console.error("End interview error:", error);
    return res
      .status(500)
      .json({ message: error?.message || "Internal server error" });
  }
}

// ── 4b. Save user feedback after interview completion ────────────────────────

/**
 * POST /api/interview/feedback
 * Body: { interviewId, rating, comment? }
 *
 * Allows users to submit a star rating and optional comment after ending
 * a job or prepare interview.
 */
export async function submitInterviewFeedbackController(req, res) {
  try {
    const { interviewId, rating, comment = "" } = req.body;

    if (!interviewId)
      return res.status(400).json({ message: "interviewId is required." });
    if (!mongoose.Types.ObjectId.isValid(interviewId))
      return res.status(400).json({ message: "Invalid interviewId." });

    const parsedRating = Number(rating);
    if (
      !Number.isInteger(parsedRating) ||
      parsedRating < 1 ||
      parsedRating > 5
    ) {
      return res
        .status(400)
        .json({ message: "rating must be an integer between 1 and 5." });
    }

    const safeComment = (comment || "").toString().trim();
    if (safeComment.length > CONFIG.limits.FEEDBACK_COMMENT_MAX_LENGTH) {
      return res
        .status(400)
        .json({ message: `comment must be at most ${CONFIG.limits.FEEDBACK_COMMENT_MAX_LENGTH} characters.` });
    }

    const interview = await LiveInterview.findOne({
      _id: interviewId,
      user: req.user.id,
    });
    if (!interview)
      return res.status(404).json({ message: "Interview not found." });

    if (interview.status !== "completed") {
      return res.status(400).json({
        message: "You can submit feedback only after interview completion.",
      });
    }

    interview.userFeedback = {
      rating: parsedRating,
      comment: safeComment,
      submittedAt: new Date(),
    };

    await interview.save();

    // Invalidate single interview cache

    return res.status(200).json({
      message: "Feedback submitted successfully.",
      userFeedback: interview.userFeedback,
    });
  } catch (error) {
    console.error("Submit interview feedback error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
}

// ── 5. Get one live interview ─────────────────────────────────────────────────

/**
 * GET /api/interview/live/:interviewId
 */
export async function getLiveInterviewController(req, res) {
  try {
    const { interviewId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(interviewId))
      return res.status(400).json({ message: "Invalid interviewId." });

    const interview = await LiveInterview.findOne({
      _id: interviewId, user: req.user.id,
    }).lean();
    if (!interview) return res.status(404).json({ message: "Interview not found." });
    const result = { interview: normalizeHistory(interview) };
    return res.status(200).json(result);
  } catch (error) {
    console.error("Get live interview error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
}

// ── 6. List all live interviews for user ────────────────────────────────────

/**
 * GET /api/interview/live
 * Optional query: ?mode=job|prepare&page=1&limit=20
 *
 * Returns paginated summary rows for all live interviews belonging to the current user.
 */
export async function getAllLiveInterviewsController(req, res) {
  try {
    const query = { user: req.user.id };
    if (req.query.mode && !["job", "prepare"].includes(req.query.mode)) {
      return res.status(400).json({ message: "Invalid mode." });
    }
    if (req.query.mode) query.mode = req.query.mode;

    const { page, limit, skip } = parsePagination(req.query);
    const cacheKey = CACHE_KEYS.interviewsList(
      req.user.id,
      req.query.mode,
      page,
      limit,
    );

    let result = await cacheGet(cacheKey);

    if (!result) {
      const [interviews, total] = await Promise.all([
        LiveInterview.find(query, {
          _id: 1,
          mode: 1,
          role: 1,
          subject: 1,
          topic: 1,
          score: 1,
          feedback: 1,
          status: 1,
          difficulty: 1,
          companyKey: 1,
          companyName: 1,
          createdAt: 1,
        })
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit),
        LiveInterview.countDocuments(query),
      ]);

      result = {
        interviews: interviews.map(historySummary),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      };

      await cacheSet(cacheKey, result, CACHE_TTL.INTERVIEWS_LIST);
    }

    return res.status(200).json(result);
  } catch (error) {
    console.error("Get all live interviews error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
}

// ── 7. Delete a live interview ────────────────────────────────────────────────

/**
 * DELETE /api/interview/live/:interviewId
 * Deletes the document and cleans up its in-memory chain.
 */
export async function deleteLiveInterviewController(req, res) {
  try {
    const { interviewId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(interviewId))
      return res.status(400).json({ message: "Invalid interviewId." });

    const interview = await LiveInterview.findOneAndDelete({
      _id: interviewId,
      user: req.user.id,
    });
    if (!interview)
      return res.status(404).json({ message: "Interview not found." });

    closeVoiceRelay(interviewId);
    cleanupChain(interviewId);

    // Invalidate caches
    await cacheDelPattern(`interviews:list:${req.user.id}:*`);

    return res.status(200).json({ message: "Interview deleted." });
  } catch (error) {
    console.error("Delete live interview error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
}

// ── 8. Analyze a single question (teaching walkthrough) ───────────────────────

/**
 * POST /api/interview/analyze-question
 * Body: { interviewId, questionIndex }
 *
 * For a completed interview, fetches the question + candidate answer at the
 * given index and asks the AI to teach the ideal answer.
 * Returns { teaching: { why, structure, sampleAnswer, tip } }
 */
// ── Helper: strip HTML tags and decode entities ───────────────────────────────

function stripHtml(str) {
  if (!str) return "";
  return str
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<li>/gi, "\n• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractUserOnlyAnswers(turns = []) {
  if (!Array.isArray(turns)) return [];

  return turns
    .filter(
      (entry) => (entry?.role || "").toString().trim().toLowerCase() === "user",
    )
    .map((entry) => (entry?.text || "").toString().trim())
    .filter(Boolean);
}

function applyUserAnswersToConversation(
  baseConversation = [],
  userAnswers = [],
) {
  const normalizedBase = Array.isArray(baseConversation)
    ? baseConversation.map((turn) => ({
        question: (turn?.question || "").toString(),
        answer: "",
      }))
    : [];

  if (!userAnswers.length) return normalizedBase;

  let answerIndex = 0;

  for (
    let conversationIndex = 0;
    conversationIndex < normalizedBase.length &&
    answerIndex < userAnswers.length;
    conversationIndex += 1
  ) {
    normalizedBase[conversationIndex].answer = userAnswers[answerIndex];
    answerIndex += 1;
  }

  while (answerIndex < userAnswers.length) {
    if (normalizedBase.length > 0) {
      const lastTurnIndex = normalizedBase.length - 1;
      const existing = normalizedBase[lastTurnIndex].answer || "";
      normalizedBase[lastTurnIndex].answer = [
        existing,
        userAnswers[answerIndex],
      ]
        .filter(Boolean)
        .join("\n")
        .trim();
    } else {
      normalizedBase.push({
        question: "",
        answer: userAnswers[answerIndex],
      });
    }
    answerIndex += 1;
  }

  return normalizedBase;
}

function isPlaceholderQuestion(question = "") {
  const normalized = question.toString().trim().toLowerCase();
  return !normalized || normalized === "interviewer prompt";
}

function resolveQuestionForIndex(conversation = [], index = 0) {
  const list = Array.isArray(conversation) ? conversation : [];
  const current = (list[index]?.question || "").toString().trim();
  if (!isPlaceholderQuestion(current)) return current;

  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = (list[i]?.question || "").toString().trim();
    if (!isPlaceholderQuestion(candidate)) return candidate;
  }

  for (let i = index + 1; i < list.length; i += 1) {
    const candidate = (list[i]?.question || "").toString().trim();
    if (!isPlaceholderQuestion(candidate)) return candidate;
  }

  return current || "Question unavailable";
}

function normalizeQuestionBreakdownItem(item = {}, fallbackTurn = {}) {
  const candidateQuestion = (item?.question || "").toString().trim();
  const fallbackQuestion = (fallbackTurn?.question || "").toString().trim();

  return {
    question: isPlaceholderQuestion(candidateQuestion)
      ? fallbackQuestion
      : candidateQuestion,
    answer: (item?.answer || fallbackTurn?.answer || "").toString(),
    relevanceScore: Math.min(
      10,
      Math.max(0, Number(item?.relevanceScore) || 0),
    ),
    technicalDepthScore: Math.min(
      10,
      Math.max(0, Number(item?.technicalDepthScore) || 0),
    ),
    communicationScore: Math.min(
      10,
      Math.max(0, Number(item?.communicationScore) || 0),
    ),
    strengths: Array.isArray(item?.strengths) ? item.strengths : [],
    gaps: Array.isArray(item?.gaps) ? item.gaps : [],
    idealAnswer: (item?.idealAnswer || "").toString(),
    tip: (item?.tip || "").toString(),
  };
}

// ── 9. Fetch job details from a LinkedIn URL ──────────────────────────────────

/**
 * POST /api/interview/fetch-job
 * Body: { url: string }
 * Returns: { role, company, jobDescription }
 *
 * Uses LinkedIn's public guest-jobs API (no login required):
 *   https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/{jobId}
 */
export async function fetchJobController(req, res) {
  const { url } = req.body;

  if (!url || typeof url !== "string") {
    return res.status(400).json({ message: "url is required." });
  }

  const trimmed = url.trim();

  if (!/linkedin\.com\/(jobs?|job-apply)\//i.test(trimmed)) {
    return res
      .status(400)
      .json({ message: "Please provide a valid LinkedIn job URL." });
  }

  // Extract job ID — handles two URL formats:
  //   /jobs/view/4096789876  or  /jobs/view/title-4096789876/   (direct post)
  //   ?currentJobId=4358923910                                  (collections/search pages)
  let jobId = null;
  try {
    const { pathname, searchParams } = new URL(trimmed);
    // 1. Query param — collections, search, recommended pages
    jobId = searchParams.get("currentJobId") || null;
    // 2. Path segment fallback — /jobs/view/{id} pages
    if (!jobId) {
      const segments = pathname.split("/").filter(Boolean);
      for (let i = segments.length - 1; i >= 0; i--) {
        const m = segments[i].match(/(\d{7,})$/);
        if (m) {
          jobId = m[1];
          break;
        }
      }
    }
  } catch {
    return res.status(400).json({ message: "Invalid URL format." });
  }

  if (!jobId) {
    return res.status(400).json({
      message:
        "Could not find a job ID in this URL. Please paste the direct job posting link.",
    });
  }

  const guestUrl = `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${jobId}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.external.LINKEDIN_GUEST_JOB_TIMEOUT_MS);

  try {
    const response = await fetch(guestUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.5",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (response.status === 404) {
      return res.status(404).json({
        message: "Job posting not found. It may have been removed or expired.",
      });
    }
    if (!response.ok) {
      return res.status(422).json({
        message: "Could not fetch this job posting. Please fill in manually.",
      });
    }

    const html = await response.text();

    let role = "";
    let company = "";
    let jobDescription = "";

    // 1. Try JSON-LD (most structured)
    const jsonLdMatch = html.match(
      /<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/i,
    );
    if (jsonLdMatch) {
      try {
        const data = JSON.parse(jsonLdMatch[1].trim());
        if (data.title) role = stripHtml(data.title);
        if (data.hiringOrganization?.name)
          company = stripHtml(data.hiringOrganization.name);
        if (data.description) jobDescription = stripHtml(data.description);
      } catch {
        // fall through to regex
      }
    }

    // 2. Regex fallbacks against the HTML fragment LinkedIn returns
    if (!role) {
      const m = html.match(
        /class="[^"]*(?:top-card-layout__title|topcard__title)[^"]*"[^>]*>\s*([\s\S]*?)\s*<\//i,
      );
      if (m) role = stripHtml(m[1]);
    }
    if (!company) {
      const m = html.match(
        /class="[^"]*topcard__org-name(?:-link)?[^"]*"[^>]*>\s*([\s\S]*?)\s*<\//i,
      );
      if (m) company = stripHtml(m[1]);
    }
    if (!jobDescription) {
      const m = html.match(
        /class="[^"]*(?:show-more-less-html__markup|description__text--rich)[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
      );
      if (m) jobDescription = stripHtml(m[1]);
    }

    if (!role && !jobDescription) {
      return res.status(422).json({
        message:
          "Could not extract job details from this posting. It may be private or expired.",
      });
    }

    return res.status(200).json({ role, company, jobDescription });
  } catch (err) {
    clearTimeout(timer);
    if (err.name === "AbortError") {
      return res
        .status(504)
        .json({ message: "Request timed out. Please try again." });
    }
    console.error("fetchJob error:", err.message);
    return res.status(500).json({ message: "Failed to fetch job details." });
  }
}

export async function analyzeQuestionController(req, res) {
  try {
    const { interviewId, questionIndex } = req.body;

    if (!interviewId)
      return res.status(400).json({ message: "interviewId is required." });
    if (!mongoose.Types.ObjectId.isValid(interviewId))
      return res.status(400).json({ message: "Invalid interviewId." });
    if (typeof questionIndex !== "number" || questionIndex < 0)
      return res
        .status(400)
        .json({ message: "questionIndex must be a non-negative number." });

    const interview = await LiveInterview.findOne({
      _id: interviewId,
      user: req.user.id,
    });
    if (!interview)
      return res.status(404).json({ message: "Interview not found." });

    const turn = interview.conversation?.[questionIndex];
    if (!turn)
      return res.status(400).json({ message: "Question index out of range." });

    const resolvedQuestion = resolveQuestionForIndex(
      interview.conversation || [],
      questionIndex,
    );
    const resolvedTurn = {
      ...turn,
      question: resolvedQuestion,
    };

    const context = {
      mode: interview.mode,
      role: interview.role,
      jobDescription: interview.jobDescription,
      subject: interview.subject,
      topic: interview.topic,
    };

    const parsedFeedback = parseStoredFeedback(interview.feedback);
    const storedBreakdown = Array.isArray(parsedFeedback?.questionBreakdown)
      ? parsedFeedback.questionBreakdown
      : [];
    const storedDetail = storedBreakdown[questionIndex];

    if (storedDetail) {
      const detail = normalizeQuestionBreakdownItem(storedDetail, resolvedTurn);
      const teaching = {
        why:
          detail.relevanceScore >= 7
            ? "Your answer stayed mostly aligned with what the interviewer asked."
            : "Your answer only partially addressed what the interviewer asked.",
        structure:
          detail.strengths?.length > 0
            ? detail.strengths
            : [
                "Answer the core question directly before adding extra context.",
              ],
        sampleAnswer: detail.idealAnswer || "",
        tip:
          detail.tip ||
          "Use a clearer structure and include one concrete example.",
      };

      return res.status(200).json({
        source: "stored",
        question: detail.question,
        detail,
        teaching,
      });
    }

    const teaching = await analyzeQuestion(
      resolvedQuestion,
      resolvedTurn.answer || "",
      context,
    );

    return res
      .status(200)
      .json({
        source: "generated",
        question: resolvedQuestion,
        detail: null,
        teaching,
      });
  } catch (error) {
    console.error("Analyze question error:", error);
    return res
      .status(500)
      .json({ message: error?.message || "Internal server error" });
  }
}

// ── 10. Voice Agent Response (for Deepgram Voice Agent) ───────────────────────

/**
 * POST /api/interview/voice-agent-response
 * Body: { userMessage: string, context: { interviewId, role, jobDescription, subject, topic, ... } }
 *
 * Called by Deepgram Voice Agent via function calling.
 * Returns the next AI response for the live voice conversation.
 */
export async function voiceAgentResponseController(req, res) {
  try {
    const { userMessage, context = {} } = req.body;

    if (!userMessage?.trim())
      return res.status(400).json({ message: "userMessage is required." });

    const { interviewId } = context;

    if (!interviewId)
      return res
        .status(400)
        .json({ message: "interviewId is required in context." });
    if (!mongoose.Types.ObjectId.isValid(interviewId))
      return res.status(400).json({ message: "Invalid interviewId." });

    // Find the interview
    const interview = await LiveInterview.findOne({
      _id: interviewId,
      user: req.user.id,
    });
    if (!interview)
      return res.status(404).json({ message: "Interview not found." });

    if (interview.status === "completed")
      return res
        .status(400)
        .json({ message: "This interview has already ended." });

    // Recover chain from DB if needed
    try {
      await recoverChain(interview);
    } catch (_) {
      // Already in memory
    }

    // Handle initial greeting
    if (userMessage === "[START]") {
      const firstQuestion = interview.conversation?.[0]?.question?.trim();
      if (firstQuestion) {
        return res.status(200).json({ response: firstQuestion });
      }

      const fallbackQuestion = await sendAnswer(
        interview._id.toString(),
        "Hello, I'm ready to begin.",
      );
      interview.conversation.push({ question: fallbackQuestion, answer: "" });
      await interview.save();

      return res.status(200).json({ response: fallbackQuestion });
    }

    const trimmedMessage = userMessage.trim();
    const lastIdx = interview.conversation.length - 1;

    if (lastIdx >= 0 && !interview.conversation[lastIdx]?.answer?.trim()) {
      interview.conversation[lastIdx].answer = trimmedMessage;
    } else {
      const fallbackQuestion =
        lastIdx >= 0
          ? (interview.conversation[lastIdx]?.question || "").toString().trim()
          : "";

      interview.conversation.push({
        question: fallbackQuestion,
        answer: trimmedMessage,
      });
    }

    // Get AI response
    const nextQuestion = await sendAnswer(
      interview._id.toString(),
      trimmedMessage,
    );

    interview.conversation.push({ question: nextQuestion, answer: "" });
    await interview.save();

    return res.status(200).json({ response: nextQuestion });
  } catch (error) {
    console.error("Voice agent response error:", error);
    return res
      .status(500)
      .json({ message: error?.message || "Internal server error" });
  }
}
