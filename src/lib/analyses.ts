import { createContext, useEffect, useState } from "react";
import { listAnalyses } from "@/api";
import type { AnalysisInfo } from "@/types";

export interface AnalysisCatalog {
  analyses: AnalysisInfo[]; // empty until loaded
  error: string | null;
}

const NOT_LOADED: AnalysisCatalog = { analyses: [], error: null };

export const AnalysisCatalogContext = createContext<AnalysisCatalog>(NOT_LOADED);

// The Analyses pane, for the views that open it.
export const AnalysesPaneContext = createContext<{ shown: boolean; show: () => void }>({ shown: false, show: () => {} });

// The catalog is fixed for the life of the app: call once, at the root.
export function useLoadedAnalysisCatalog(): AnalysisCatalog {
  const [catalog, setCatalog] = useState(NOT_LOADED);
  useEffect(() => {
    let stale = false;
    listAnalyses()
      .then((analyses) => !stale && setCatalog({ analyses, error: null }))
      .catch((e) => !stale && setCatalog({ analyses: [], error: String(e) }));
    return () => {
      stale = true;
    };
  }, []);
  return catalog;
}
