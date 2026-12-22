import { createContext, useContext } from "react";

// Shared state for AI OS sections: rights, agents, settings and navigation.
export const AiOsContext = createContext(null);

export function useAiOs() {
  const ctx = useContext(AiOsContext);
  if (!ctx) throw new Error("useAiOs must be used inside the AI OS shell");
  return ctx;
}
