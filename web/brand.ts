import { createContext, useContext } from "react";

/** Brand filter chosen in the sidebar ("" = both). Pages only read it; filtering is client-side over data StudioApi already returns. */
export const BrandCtx = createContext<{ value: string; set: (v: string) => void }>({ value: "", set: () => {} });
export const useBrand = () => useContext(BrandCtx);
