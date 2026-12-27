import { useCallback } from "react";
import toast from "react-hot-toast";
import api from "../lib/api";

import { InterviewContext } from "./InterviewContext";

async function startVoice(path, payload) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone unavailable.");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  stream.getTracks().forEach(track => track.stop());
  const requested = Date.now();
  const { data } = await api.post(path, { ...payload, voice: true, relay: true });
  // A reconnect must request a fresh short-lived credential.
  let token = data.voiceToken;
  delete data.voiceToken;
  return { ...data, takeToken() {
    const grant = token;
    token = undefined;
    return Date.now() - requested < 25000 ? grant : undefined;
  } };
}

// All requests go through the shared api instance (baseURL = VITE_API_URL + /api)

export const InterviewProvider = ({ children }) => {
  // ── Analyze / Report ──────────────────────────────────────────────────────

  /**
   * generateReport — sends role + jd + optional resume PDF to Gemini, saves
   * the resulting report, and returns it.
   * @param {{ role?: string, jobDescription: string, selfDescription?: string }} payload
   * @param {File|null} resumeFile — optional PDF
   */
  const generateReport = async (
    payload,
    resumeFile = null,
    signal = undefined,
  ) => {
    const fd = new FormData();
    fd.append("role", payload.role || "");
    fd.append("jobDescription", payload.jobDescription || "");
    fd.append("selfDescription", payload.selfDescription || "");
    if (payload.resumeText) fd.append("resumeText", payload.resumeText);
    if (resumeFile) fd.append("resume", resumeFile);
    const { data } = await api.post("/interview", fd, { signal });
    toast.success("Report generated!");
    return { ...data.report, tokensLeft: data.tokensLeft };
  };

  /**
   * getAllReports — returns a summary list of all reports for the current user.
   * @returns {Promise<Array<{_id, title, role, matchScore, createdAt}>>}
   */
  const getAllReports = useCallback(async () => {
    const { data } = await api.get("/interview/reports");
    return data.reports;
  }, []);

  /**
   * getReportById — returns a single full report.
   * @param {string} reportId
   */
  const getReportById = async (reportId) => {
    const { data } = await api.get(`/interview/report/${reportId}`);
    return data.report;
  };

  /**
   * generatePdf — generates a tailored resume PDF and downloads it directly.
   * @param {string} reportId
   */
  const generatePdf = async (reportId, source) => {
    const fd = new FormData();
    if (typeof source === "string") fd.append("resumeText", source);
    else fd.append("resume", source);
    const response = await api.post(`/interview/resume/pdf/${reportId}`, fd, {
      responseType: "blob",
    });
    const url = URL.createObjectURL(response.data);
    const a = document.createElement("a");
    a.href = url;
    a.download = `resume-${reportId}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Resume downloaded!");
  };

  // ── Live interview — job mode ─────────────────────────────────────────────

  /**
   * uploadResume — parses a PDF on the server and returns extracted text.
   * @param {File} file
   * @returns {Promise<string>} resumeText
   */
  const uploadResume = async (file) => {
    const fd = new FormData();
    fd.append("resume", file);
    const { data } = await api.post("/interview/upload-resume", fd);
    return data.resumeText;
  };

  /**
   * startInterview — creates a job-mode LiveInterview and returns the first question.
   * @param {{ role: string, jobDescription: string, resumeText?: string }} payload
   * @returns {{ interviewId: string, question: string }}
   */
  const startInterview = async (payload) => {
    return startVoice("/interview/start", payload);
  };

  /**
   * startPrepareInterview — creates a standalone topic-focused prepare session.
   * @param {{ subject: string, topic: string, resumeText?: string }} payload
   * @returns {{ interviewId: string, question: string }}
   */
  const startPrepareInterview = async (payload) => {
    return startVoice("/interview/prepare/start", payload);
  };

  /**
   * answerInterview — submits an answer and returns the AI's next question.
   * @param {string} interviewId
   * @param {string} userAnswer
   * @returns {{ question: string }}
   */
  const answerInterview = async (interviewId, userAnswer) => {
    const { data } = await api.post("/interview/answer", {
      interviewId,
      userAnswer,
    });
    return data;
  };

  /**
   * endInterview — ends the interview and returns structured feedback + score.
   * @param {string} interviewId
   * @param {{ skipFeedback?: boolean }} [options]
   * @returns {{ feedback: object, score: number }}
   */
  const endInterview = async (interviewId, options = {}) => {
    const { data } = await api.post("/interview/end", {
      interviewId,
      ...options,
    });
    return data;
  };

  /**
   * submitInterviewFeedback — saves user star rating/comment after interview end.
   * @param {{ interviewId: string, rating: number, comment?: string }} payload
   */
  const submitInterviewFeedback = async ({ interviewId, rating, comment }) => {
    const { data } = await api.post("/interview/feedback", {
      interviewId,
      rating,
      comment,
    });
    return data;
  };

  /**
   * getAllLiveInterviews — returns a summary list of live interviews for the user.
   * @param {string} [mode] — optional "job" | "prepare" filter
   * @returns {Promise<Array>}
   */
  const getAllLiveInterviews = async (mode) => {
    const url = mode ? `/interview/live?mode=${mode}` : "/interview/live";
    const { data } = await api.get(url);
    return data.interviews;
  };

  /**
   * getLiveInterviewById — returns a single live interview with full conversation + feedback.
   * @param {string} interviewId
   * @returns {Promise<object>}
   */
  const getLiveInterviewById = async (interviewId) => {
    const { data } = await api.get(`/interview/live/${interviewId}`);
    return data.interview;
  };

  /**
   * analyzeQuestion — asks the AI to teach the ideal answer for one question.
   * @param {string} interviewId
   * @param {number} questionIndex — 0-based index in conversation array
   * @returns {Promise<{ source: string, detail: object|null, teaching: { why, structure, sampleAnswer, tip } }>}
   */
  const analyzeQuestion = async (interviewId, questionIndex) => {
    const { data } = await api.post("/interview/analyze-question", {
      interviewId,
      questionIndex,
    });
    return data;
  };

  const deleteLiveInterview = async (id) => {
    await api.delete(`/interview/live/${id}`);
  };

  const deleteReport = async (id) => {
    await api.delete(`/interview/report/${id}`);
  };

  // ── Coding interview ────────────────────────────────────────────────────────

  const getCodingLanguages = async () => {
    const { data } = await api.get("/interview/coding/languages");
    return data.languages;
  };

  const startCodingInterview = async (payload) => {
    const { data } = await api.post("/interview/coding/start", payload);
    return data;
  };

  const submitCode = async (payload) => {
    const { data } = await api.post("/interview/coding/submit", payload);
    return data;
  };

  const sendCodingMessage = async (payload) => {
    const { data } = await api.post("/interview/coding/message", payload);
    return data;
  };

  const endCodingInterview = async (interviewId) => {
    const { data } = await api.post("/interview/coding/end", { interviewId });
    return data;
  };

  const getAllCodingInterviews = async (page = 1, limit = 20) => {
    const { data } = await api.get(`/interview/coding?page=${page}&limit=${limit}`);
    return data;
  };

  const getCodingInterviewById = async (interviewId) => {
    const { data } = await api.get(`/interview/coding/${interviewId}`);
    return data;
  };

  const deleteCodingInterview = async (id) => {
    await api.delete(`/interview/coding/${id}`);
  };

  /**
   * fetchJobFromUrl — fetches job details from a LinkedIn job URL.
   * @param {string} url
   * @returns {Promise<{ role: string, company: string, jobDescription: string }>}
   */
  const fetchJobFromUrl = async (url) => {
    const { data } = await api.post(
      "/interview/fetch-job",
      { url },
      { timeout: 15000 },
    );
    return data;
  };

  return (
    <InterviewContext.Provider
      value={{
        generateReport,
        getAllReports,
        getReportById,
        generatePdf,
        uploadResume,
        startInterview,
        startPrepareInterview,
        answerInterview,
        endInterview,
        submitInterviewFeedback,
        getAllLiveInterviews,
        getLiveInterviewById,
        analyzeQuestion,
        deleteLiveInterview,
        deleteReport,
        fetchJobFromUrl,
        getCodingLanguages,
        startCodingInterview,
        submitCode,
        sendCodingMessage,
        endCodingInterview,
        getAllCodingInterviews,
        getCodingInterviewById,
        deleteCodingInterview,
      }}
    >
      {children}
    </InterviewContext.Provider>
  );
};
