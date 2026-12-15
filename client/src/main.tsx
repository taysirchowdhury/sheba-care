import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import FindDoctors from "./FindDoctors";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <FindDoctors />
  </StrictMode>
);
