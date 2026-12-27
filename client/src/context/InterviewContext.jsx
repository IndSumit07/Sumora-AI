import { createContext, useContext } from "react";

export const InterviewContext = createContext(null);

export const useInterview = () => {
  const ctx = useContext(InterviewContext);
  if (!ctx)
    throw new Error("useInterview must be used within InterviewProvider");
  return ctx;
};
