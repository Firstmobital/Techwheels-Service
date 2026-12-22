import { useEffect, useState } from "react";
import { supabase } from "../supabase";

// Whether the signed-in user holds an AI OS right (view, create, edit, delete,
// approve). The database decides (public.ai_os_allowed); this only drives the UI.
export function useAiOsRight(right) {
  const [state, setState] = useState({ checking: true, allowed: false });
  useEffect(() => {
    let live = true;
    supabase.rpc("ai_os_allowed", { p_right: right }).then(({ data, error }) => {
      if (live) setState({ checking: false, allowed: !error && data === true });
    });
    return () => { live = false; };
  }, [right]);
  return state;
}
